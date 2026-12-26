import { MarkdownView, Notice, Platform, Plugin, TFile, TFolder, requestUrl, type TAbstractFile } from "obsidian";
import { DosyaApi } from "./api/dosya-api";
import { markNetworkErrors } from "./api/network-error";
import type { Me, WorkspaceInfo } from "./api/types";
import { ObsidianVault } from "./obsidian/obsidian-vault";
import { keyProblem } from "./plugin/key-check";
import { publishActiveRun, waitForPreviousRun } from "./plugin/lifecycle";
import { RenameQueue } from "./plugin/renames";
import { SelfWrites } from "./plugin/self-writes";
import { makeStateIo } from "./plugin/state-io";
import { ConflictList, SyncLog } from "./plugin/sync-log";
import { registerOffload } from "./plugin/offload-wiring";
import { registerShare } from "./plugin/share-wiring";
import { runOnce } from "./plugin/sync-runner";
import { RESUME_EVERY_MS, RunNotices, Throttle, type RunNotice } from "./plugin/throttle";
import { loadSettings, type DosyaSettings } from "./settings";
import { SyncController, type SyncTrigger } from "./sync/controller";
import { findDesktopOverlap, readDesktopPairRoots, type Overlap } from "./sync/desktop-overlap";
import type { LocalVault } from "./sync/local";
import { StateStore } from "./sync/state";
import { ConflictsView, CONFLICTS_VIEW } from "./ui/conflicts-view";
import { confirmDeletes } from "./ui/delete-confirm-modal";
import { LogView, LOG_VIEW } from "./ui/log-view";
import { DosyaSettingTab } from "./ui/settings-tab";
import { StatusBar } from "./ui/status-bar";
import { t } from "./i18n";

export type Account = { me: Me; workspaces: WorkspaceInfo[] };

export default class DosyaPlugin extends Plugin {
	settings!: DosyaSettings;
	state!: StateStore;
	controller!: SyncController;
	readonly log = new SyncLog();
	readonly conflicts = new ConflictList();
	renames!: RenameQueue;
	/** A desktop app sync pair sharing files with this vault: sync stays off while set. */
	blocked: Overlap | null = null;
	/** The checked key's account, or the reason it failed. */
	account: Account | null = null;
	accountProblem: string | null = null;
	private statusBar: StatusBar | null = null;
	private intervalHandle: number | null = null;
	private superseded: () => boolean = () => false;
	private readonly selfWrites = new SelfWrites();
	private readonly runNotices = new RunNotices();
	/** Switching apps on a phone fires "visible" often: a resume sync at most once a minute. */
	private readonly resumeGate = new Throttle(RESUME_EVERY_MS);
	/** A manual sync was asked for since the last run started: its conflicts and errors always show. */
	private manualAsked = false;
	/** The vault as the engine sees it: its own changes are marked so their events are not read as edits. */
	vault!: LocalVault;

	async onload(): Promise<void> {
		this.settings = loadSettings(await this.loadData());
		const pluginDir = `${this.app.vault.configDir}/plugins/dosya`;
		const io = makeStateIo(this.app.vault.adapter, pluginDir);
		// Once a newer instance owns the state file, this one never writes it again.
		this.state = new StateStore({ read: () => io.read(), write: async (x) => { if (!this.superseded()) await io.write(x); } });
		// A previous instance (plugin reload) may still be saving its last run's bases: read the
		// state file only after that (at most 10 s).
		await waitForPreviousRun();
		await this.state.load().catch(() => null);
		this.renames = new RenameQueue(this.state);
		this.vault = this.selfWrites.wrap(new ObsidianVault(this.app));

		this.controller = new SyncController(
			() => this.runSync(),
			{ setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (h) => window.clearTimeout(h as number) },
			{ debounceMs: () => this.settings.debounceSec * 1000 },
		);
		this.register(() => {
			if (this.intervalHandle !== null) window.clearInterval(this.intervalHandle);
		});

		this.registerView(LOG_VIEW, (leaf) => new LogView(leaf, this.log));
		this.registerView(CONFLICTS_VIEW, (leaf) => new ConflictsView(leaf, this.conflicts));

		this.statusBar = new StatusBar(this.addStatusBarItem(), this.controller, () => ({
			visible: this.settings.showStatusBar,
			configured: this.isConfigured(),
			blocked: this.blocked !== null,
		}), () => void this.openView(LOG_VIEW));
		this.register(this.controller.onChange(() => this.onControllerChange()));

		this.addRibbonIcon("refresh-cw", t("ribbonSync"), () => this.request("manual"));
		this.addCommand({ id: "sync-now", name: t("cmdSyncNow"), callback: () => this.request("manual") });
		this.addCommand({ id: "open-log", name: t("cmdOpenLog"), callback: () => void this.openView(LOG_VIEW) });
		this.addCommand({ id: "open-conflicts", name: t("cmdOpenConflicts"), callback: () => void this.openView(CONFLICTS_VIEW) });
		registerShare(this);
		registerOffload(this);
		this.addSettingTab(new DosyaSettingTab(this.app, this));

		this.app.workspace.onLayoutReady(() => void this.onLayoutReady());
	}

	private async onLayoutReady(): Promise<void> {
		await this.checkDesktopOverlap();
		// Registered after the layout is ready, so the vault's initial load is not read as edits.
		// Changes the engine made itself are not edits (SelfWrites).
		const edited = (file: TAbstractFile) => {
			if (!this.selfWrites.isSelf(file.path)) this.request("edit");
		};
		this.registerEvent(this.app.vault.on("create", edited));
		this.registerEvent(this.app.vault.on("modify", edited));
		this.registerEvent(this.app.vault.on("delete", edited));
		this.registerEvent(this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
			// Only the exact pair the engine renamed is its own; any other rename is the user's.
			if (this.selfWrites.isSelfRename(oldPath, file.path)) return;
			if (file instanceof TFile) this.renames.add(oldPath, file.path);
			else if (file instanceof TFolder) this.renames.addFolder(oldPath, file.path, this.filesUnder(file));
			this.request("edit");
		}));
		this.registerDomEvent(document, "visibilitychange", () => {
			if (document.visibilityState === "visible" && this.resumeGate.take(Date.now())) this.request("resume");
		});
		this.armInterval();
		this.request("startup");
	}

	isConfigured(): boolean {
		const s = this.settings;
		return !!(s.apiKey && s.workspaceId && s.rootFolderId);
	}

	/** Every trigger goes through here: nothing syncs when blocked or not set up, and only manual runs when auto-sync is off. */
	request(trigger: SyncTrigger): void {
		if (this.blocked) {
			if (trigger === "manual") new Notice(this.blockedMessage()!, 10_000);
			return;
		}
		if (!this.isConfigured()) {
			if (trigger === "manual") new Notice(t("noticeNotSetUp"));
			return;
		}
		if (!this.settings.autoSync && trigger !== "manual") return;
		if (trigger === "manual") this.manualAsked = true;
		this.controller.request(trigger);
	}

	api(): DosyaApi {
		return new DosyaApi({ baseUrl: this.settings.baseUrl, apiKey: this.settings.apiKey, requestUrl: markNetworkErrors(requestUrl) });
	}

	/** Checks the saved key with GET /api/me and lists its workspaces. */
	async refreshAccount(): Promise<boolean> {
		if (!this.settings.apiKey) {
			this.account = null;
			this.accountProblem = null;
			return false;
		}
		try {
			const api = this.api();
			const [me, workspaces] = await Promise.all([api.me(), api.workspaces()]);
			this.account = { me, workspaces };
			this.accountProblem = null;
			return true;
		} catch (e) {
			this.account = null;
			this.accountProblem = keyProblem(e);
			return false;
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.armInterval();
		this.statusBar?.render();
	}

	blockedMessage(): string | null {
		if (!this.blocked) return null;
		return this.blocked.kind === "inside" ? t("desktopOverlapInside", { root: this.blocked.root }) : t("desktopOverlap", { root: this.blocked.root });
	}

	/**
	 * A different workspace or vault folder: the next run compares everything again. Waits for a
	 * run in flight first, so it cannot record old-folder files into the new state, and holds new
	 * runs until the reset is saved.
	 */
	async setVaultFolder(workspaceId: string, folder: { id: string; path: string }): Promise<void> {
		await this.controller.pause();
		try {
			this.settings.workspaceId = workspaceId;
			this.settings.rootFolderId = folder.id;
			this.settings.rootFolderPath = folder.path;
			this.state.reset({ workspaceId, rootFolderId: folder.id });
			await this.state.flush().catch(() => {});
			await this.saveSettings();
		} finally {
			this.controller.resume();
		}
	}

	/**
	 * Stops the run in flight after its current transfers. The run saves the bases it recorded
	 * (its own final flush); then this instance saves anything still pending and never writes
	 * again. Obsidian does not await this, so the whole settle-and-save is handed to the next
	 * instance, which reads the state file only after it (lifecycle.ts).
	 */
	onunload(): void {
		if (!this.controller) return;
		this.controller.cancel();
		const done = this.controller
			.idle()
			.then(() => this.state.flush())
			.catch(() => {})
			.finally(() => this.state.close());
		const handle = publishActiveRun(done);
		this.superseded = handle.superseded;
	}

	private async runSync() {
		const manual = this.manualAsked;
		this.manualAsked = false;
		const out = await runOnce({
			settings: this.settings,
			configDir: this.app.vault.configDir,
			state: this.state,
			vault: this.vault,
			renames: this.renames,
			api: () => this.api(),
			confirmDeletes: (count) => confirmDeletes(this.app, count),
			log: (e) => this.log.add(e),
			progress: (done, total) => this.controller.reportProgress(done, total),
			onConflicts: (paths) => this.conflicts.add(paths),
			isCancelled: () => this.controller.isCancelled(),
			isMobile: Platform.isMobile,
			saveOpen: (path) => this.saveOpenNote(path),
		});
		// Mobile has no status bar: say so when a run kept both versions somewhere or hit errors.
		if (!this.controller.isCancelled()) for (const n of this.runNotices.after(out, manual, Date.now())) this.showRunNotice(n);
		return out;
	}

	/** Saves every editor showing this note, so typing not yet on disk is never written over. */
	private async saveOpenNote(path: string): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const v = leaf.view;
			if (v instanceof MarkdownView && v.file && v.file.path.normalize("NFC") === path) await v.save();
		}
	}

	private showRunNotice(n: RunNotice): void {
		const notice = new Notice(t(n.kind === "conflicts" ? "noticeRunConflicts" : "noticeRunErrors", { count: n.count }), 10_000);
		const el = (notice as { containerEl?: HTMLElement }).containerEl ?? notice.noticeEl;
		el?.addEventListener("click", () => void this.openView(n.kind === "conflicts" ? CONFLICTS_VIEW : LOG_VIEW));
	}

	private onControllerChange(): void {
		this.statusBar?.render();
	}

	private armInterval(): void {
		if (this.intervalHandle !== null) window.clearInterval(this.intervalHandle);
		this.intervalHandle = window.setInterval(() => this.request("interval"), this.settings.intervalMin * 60_000);
	}

	private async checkDesktopOverlap(): Promise<void> {
		const adapter = this.app.vault.adapter as { getBasePath?: () => string };
		if (typeof adapter.getBasePath !== "function") return;
		this.blocked = findDesktopOverlap(adapter.getBasePath(), await readDesktopPairRoots());
		if (this.blocked) new Notice(this.blockedMessage()!, 15_000);
		this.statusBar?.render();
	}

	private filesUnder(folder: TFolder): string[] {
		const out: string[] = [];
		const walk = (f: TAbstractFile) => {
			if (f instanceof TFile) out.push(f.path);
			else if (f instanceof TFolder) f.children.forEach(walk);
		};
		walk(folder);
		return out;
	}

	private async openView(type: string): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(type)[0];
		const leaf = existing ?? this.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		if (!existing) await leaf.setViewState({ type, active: true });
		this.app.workspace.revealLeaf(leaf);
	}
}
