import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type DosyaPlugin from "../main";
import { PUBLIC_EMBEDS_READY } from "../offload/links";
import { isFreePlan } from "../offload/offload";
import { ensureDefaultFolder } from "../plugin/vault-folder";
import { clampDebounce, clampInterval, DEBOUNCE_SEC, INTERVAL_MIN } from "../settings";
import { ask } from "./confirm-modal";
import { formatBytes } from "./format";
import { pickFolder, type PickedFolder } from "./folder-picker-modal";
import { LINKS } from "./links";
import { t as tr } from "../i18n";

function link(el: HTMLElement, text: string, href: string): void {
	el.createEl("a", { text, href, attr: { target: "_blank", rel: "noopener" } });
}

export class DosyaSettingTab extends PluginSettingTab {
	private checking = false;
	private busy = false;
	private saveTimer: number | null = null;

	constructor(app: App, private readonly plugin: DosyaPlugin) {
		super(app, plugin);
	}

	display(): void {
		const el = this.containerEl;
		el.empty();
		const blocked = this.plugin.blockedMessage();
		if (blocked) el.createDiv({ cls: "dosya-warning", text: blocked });
		this.accountSection(el);
		if (this.plugin.account) this.vaultFolderSection(el);
		this.syncSection(el);
		this.attachmentsSection(el);
		// A saved key not checked yet in this session: check it once, then draw again.
		if (this.plugin.settings.apiKey && !this.plugin.account && !this.plugin.accountProblem && !this.checking) void this.checkKey();
	}

	/** Typing in a number field saves (and re-arms the interval) once, after a pause. */
	private saveSoon(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.plugin.saveSettings();
		}, 800);
	}

	hide(): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			void this.plugin.saveSettings();
		}
		// Offline last time: check again the next time the tab opens.
		if (this.plugin.accountProblem === tr("keyOffline")) this.plugin.accountProblem = null;
	}

	private rerender(): void {
		// Only redraw while the tab is on screen.
		if (this.containerEl.isConnected) this.display();
	}

	private async checkKey(): Promise<void> {
		this.checking = true;
		this.rerender();
		const ok = await this.plugin.refreshAccount();
		this.checking = false;
		if (ok) await this.dropUnknownWorkspace();
		this.rerender();
	}

	/** A key for another account cannot reach the saved workspace: forget it. */
	private async dropUnknownWorkspace(): Promise<void> {
		const s = this.plugin.settings;
		const ws = this.plugin.account?.workspaces ?? [];
		if (s.workspaceId && !ws.some((w) => w.id === s.workspaceId)) {
			s.workspaceId = null;
			s.rootFolderId = null;
			s.rootFolderPath = "";
			await this.plugin.saveSettings();
		}
	}

	private accountSection(el: HTMLElement): void {
		const p = this.plugin;
		new Setting(el).setName(tr("headAccount")).setHeading();
		const key = new Setting(el).setName(tr("apiKeyName"));
		key.descEl.appendText(`${tr("apiKeyDesc")} `);
		link(key.descEl, tr("createKey"), LINKS.createKey);
		key.addText((t) => {
			t.inputEl.type = "password";
			t.setPlaceholder(tr("apiKeyPlaceholder")).setValue(p.settings.apiKey);
			// "change" fires on Enter or leaving the field: check the key once, not on every keystroke.
			t.inputEl.addEventListener("change", () => void this.onKeyEntered(t.getValue().trim()));
		});
		if (this.checking) el.createEl("p", { text: tr("checkingKey"), cls: "dosya-muted" });
		else if (p.accountProblem) el.createEl("p", { text: p.accountProblem, cls: "dosya-error" });

		if (!p.settings.apiKey) {
			const sign = new Setting(el).setName(tr("noAccount"));
			link(sign.controlEl, tr("signUp"), LINKS.signUp);
			return;
		}
		const acct = p.account;
		if (!acct) return;
		new Setting(el).setName(tr("accountEmail")).setDesc(acct.me.user.email ?? "");
		const plan = new Setting(el).setName(tr("accountPlan")).setDesc(acct.me.plan ?? "");
		link(plan.controlEl, tr("upgrade"), LINKS.upgrade);
		const ws = acct.workspaces.find((w) => w.id === p.settings.workspaceId);
		// GET /api/me has no storage figures; the chosen workspace's list row does.
		if (ws?.storage) new Setting(el).setName(tr("accountStorage")).setDesc(tr("storageOf", { used: formatBytes(ws.storage.used), total: formatBytes(ws.storage.total) }));
	}

	private async onKeyEntered(value: string): Promise<void> {
		const p = this.plugin;
		const previous = p.settings.apiKey;
		if (value === previous && p.account) return;
		p.settings.apiKey = value;
		if (!value) {
			p.account = null;
			p.accountProblem = null;
			await p.saveSettings();
			this.rerender();
			return;
		}
		this.checking = true;
		this.rerender();
		const ok = await p.refreshAccount();
		this.checking = false;
		if (ok || p.accountProblem === tr("keyOffline")) {
			// Offline: keep the key and check it again later; a refused key is never saved.
			await p.saveSettings();
			if (ok) await this.dropUnknownWorkspace();
		} else {
			p.settings.apiKey = previous;
		}
		this.rerender();
	}

	private vaultFolderSection(el: HTMLElement): void {
		const p = this.plugin;
		const acct = p.account!;
		new Setting(el).setName(tr("headVaultFolder")).setHeading();
		new Setting(el)
			.setName(tr("workspaceName"))
			.setDesc(tr("workspaceDesc"))
			.addDropdown((d) => {
				d.addOption("", tr("workspaceChoose"));
				for (const w of acct.workspaces) d.addOption(w.id, w.name);
				d.setValue(p.settings.workspaceId ?? "");
				d.onChange((id) => void this.onWorkspaceChosen(id, () => d.setValue(p.settings.workspaceId ?? "")));
			});
		if (!p.settings.workspaceId) return;
		new Setting(el)
			.setName(tr("folderName"))
			.setDesc(this.busy ? tr("folderCreating") : p.settings.rootFolderPath || tr("folderNone"))
			.addButton((b) => b.setButtonText(tr("folderChange")).setDisabled(this.busy).onClick(() => void this.onChangeFolder()));
	}

	/** Asks first when a vault folder is already set; a first choice needs no question. */
	private async confirmChange(): Promise<boolean> {
		if (!this.plugin.settings.rootFolderId) return true;
		return ask(this.app, { body: tr("changeFolderConfirm"), ok: tr("changeFolderOk") });
	}

	private async onWorkspaceChosen(id: string, revert: () => void): Promise<void> {
		const p = this.plugin;
		if (!id || id === p.settings.workspaceId) return revert();
		if (!(await this.confirmChange())) return revert();
		// Settings change only once the new folder exists, and then through setVaultFolder (which
		// waits for a run in flight); a failure leaves the old workspace and folder as they were.
		this.busy = true;
		this.rerender();
		try {
			const folder = await ensureDefaultFolder(p.api(), id, this.app.vault.getName());
			await p.setVaultFolder(id, folder);
		} catch (e) {
			new Notice(tr("folderCreateFailed", { msg: e instanceof Error ? e.message : String(e) }));
		} finally {
			this.busy = false;
			this.rerender();
		}
	}

	private async onChangeFolder(): Promise<void> {
		const p = this.plugin;
		const ws = p.settings.workspaceId;
		if (!ws) return;
		const api = p.api();
		const picked: PickedFolder | null = await pickFolder(this.app, (parent) => api.childFolders(ws, parent));
		if (!picked || picked.id === p.settings.rootFolderId) return;
		if (!(await this.confirmChange())) return;
		await p.setVaultFolder(ws, picked);
		this.rerender();
	}

	private syncSection(el: HTMLElement): void {
		const p = this.plugin;
		const s = p.settings;
		const save = () => void p.saveSettings();
		new Setting(el).setName(tr("headSync")).setHeading();
		new Setting(el).setName(tr("autoSyncName")).setDesc(tr("autoSyncDesc")).addToggle((t) => t.setValue(s.autoSync).onChange((v) => { s.autoSync = v; save(); }));
		new Setting(el).setName(tr("intervalName")).setDesc(tr("intervalDesc")).addText((t) => {
			t.inputEl.type = "number";
			t.inputEl.min = String(INTERVAL_MIN.min);
			t.inputEl.max = String(INTERVAL_MIN.max);
			t.setValue(String(s.intervalMin)).onChange((v) => {
				if (v.trim() === "") return;
				s.intervalMin = clampInterval(v);
				this.saveSoon();
			});
			// Show the clamped value once the user leaves the field.
			t.inputEl.addEventListener("blur", () => t.setValue(String(s.intervalMin)));
		});
		new Setting(el).setName(tr("debounceName")).setDesc(tr("debounceDesc")).addText((t) => {
			t.inputEl.type = "number";
			t.inputEl.min = String(DEBOUNCE_SEC.min);
			t.inputEl.max = String(DEBOUNCE_SEC.max);
			t.setValue(String(s.debounceSec)).onChange((v) => {
				if (v.trim() === "") return;
				s.debounceSec = clampDebounce(v);
				this.saveSoon();
			});
			t.inputEl.addEventListener("blur", () => t.setValue(String(s.debounceSec)));
		});
		new Setting(el).setName(tr("deviceName")).setDesc(tr("deviceDesc")).addText((t) => t.setValue(s.device).onChange((v) => {
			if (v.trim()) { s.device = v.trim(); save(); }
		}));
		new Setting(el).setName(tr("syncConfigName")).setDesc(tr("syncConfigDesc")).addToggle((t) => t.setValue(s.syncConfigDir).onChange((v) => { s.syncConfigDir = v; save(); }));
		new Setting(el).setName(tr("excludeName")).setDesc(tr("excludeDesc")).addTextArea((t) => t.setValue(s.excludePatterns.join("\n")).onChange((v) => {
			s.excludePatterns = v.split("\n").map((x) => x.trim()).filter(Boolean);
			save();
		}));
		new Setting(el).setName(tr("statusBarName")).setDesc(tr("statusBarDesc")).addToggle((t) => t.setValue(s.showStatusBar).onChange((v) => { s.showStatusBar = v; save(); }));
		new Setting(el).addButton((b) => b.setButtonText(tr("syncNowButton")).setCta().setDisabled(!p.isConfigured() || !!p.blocked).onClick(() => p.request("manual")));
	}

	private attachmentsSection(el: HTMLElement): void {
		const p = this.plugin;
		const s = p.settings;
		new Setting(el).setName(tr("headAttachments")).setHeading();
		new Setting(el)
			.setName(tr("offloadEnabledName"))
			.setDesc(`${tr("offloadEnabledDesc")} ${tr("offloadFolderDesc", { prefix: s.rootFolderPath ? `${s.rootFolderPath}/` : "" })}`)
			.addToggle((t) => t.setValue(s.offloadEnabled).onChange((v) => { s.offloadEnabled = v; void p.saveSettings(); }));
		new Setting(el).setName(tr("offloadThresholdName")).setDesc(tr("offloadThresholdDesc")).addText((t) => {
			t.inputEl.type = "number";
			t.inputEl.min = "1";
			t.setValue(String(s.offloadThresholdMb)).onChange((v) => {
				const n = Math.round(Number(v));
				if (v.trim() === "" || !Number.isFinite(n)) return;
				s.offloadThresholdMb = Math.min(10_000, Math.max(1, n));
				this.saveSoon();
			});
			t.inputEl.addEventListener("blur", () => t.setValue(String(s.offloadThresholdMb)));
		});
		// Hidden until the server's inline embed form ships (PUBLIC_EMBEDS_READY).
		if (!PUBLIC_EMBEDS_READY) return;
		// Public links on Free would break: 5 active links at most, and each lasts 7 days.
		const free = p.account ? isFreePlan(p.account.me) : false;
		const pub = new Setting(el).setName(tr("offloadPublicName")).setDesc(tr("offloadPublicDesc"));
		if (free) pub.descEl.createDiv({ text: tr("offloadPaidOnly"), cls: "dosya-muted" });
		pub.addToggle((t) => t.setValue(s.offloadPublic && !free).setDisabled(free).onChange((v) => { s.offloadPublic = v; void p.saveSettings(); }));
	}
}
