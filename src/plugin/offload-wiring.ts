// Attachment offloading in the app: drop and paste, the batch and bring-back commands, the file
// menu item, and rendering of offloaded links. Nothing here touches the network on load.
import { MarkdownView, Notice, TFile, type Editor, type MarkdownFileInfo, type Menu, type TAbstractFile } from "obsidian";
import type { Me } from "../api/types";
import { APP_BASE, canvasReferences, findOffloadLinks, PUBLIC_EMBEDS_READY } from "../offload/links";
import { bringBack, chooseMode, offloadCandidates, saveOpenNote, offloadFile, OffloadError, runBatch, uploadOffloaded, type OffloadDeps, type OffloadMode } from "../offload/offload";
import { offloadEditorExtension, offloadPostProcessor } from "../offload/render";
import { UrlCache } from "../offload/url-cache";
import { getRec } from "../sync/records";
import { OffloadPreviewModal } from "../ui/offload-preview-modal";
import { t } from "../i18n";
import type DosyaPlugin from "../main";
import { liveState, readWithStat } from "./share-wiring";

/** Asked for with a life longer than the 10-minute cache, so a cached URL never expires on screen. */
const URL_TTL_S = 15 * 60;
const MB = 1024 * 1024;

export function registerOffload(p: DosyaPlugin): void {
	const app = p.app;
	let me: Me | null = null;

	const openViews = (): MarkdownView[] =>
		app.workspace.getLeavesOfType("markdown").map((l) => l.view).filter((v): v is MarkdownView => v instanceof MarkdownView);

	const ready = (): boolean => !!(p.settings.apiKey && p.settings.workspaceId && p.settings.rootFolderId);

	const deps = (): OffloadDeps => {
		const api = p.api();
		return {
			api,
			workspaceId: p.settings.workspaceId!,
			rootFolderId: p.settings.rootFolderId!,
			appBase: APP_BASE,
			apiBase: p.settings.baseUrl,
			getState: () => liveState(p),
			updateState: (fn) => p.state.update(fn),
			flush: () => p.state.flush(),
			pause: () => p.controller.pause(),
			resume: () => p.controller.resume(),
			read: (path) => readWithStat(app, path),
			referencingNotes: (path) => Object.entries(app.metadataCache.resolvedLinks)
				.filter(([, targets]) => (getRec(targets, path) ?? 0) > 0)
				.map(([source]) => source),
			resolve: (linkpath, notePath) => app.metadataCache.getFirstLinkpathDest(linkpath, notePath)?.path ?? null,
			canvasUses: async (path) => {
				for (const f of app.vault.getFiles()) {
					if (f.extension === "canvas" && canvasReferences(await app.vault.cachedRead(f), path)) return true;
				}
				return false;
			},
			saveIfOpen: (notePath) => saveOpenNote(openViews(), notePath),
			saveAllOpen: () => saveOpenNote(openViews(), null),
			allNotes: () => app.vault.getMarkdownFiles().map((f) => f.path),
			readNote: async (notePath, fresh) => {
				const f = app.vault.getFileByPath(notePath);
				if (!f) return "";
				return fresh ? app.vault.read(f) : app.vault.cachedRead(f);
			},
			processNote: async (notePath, fn) => {
				const f = app.vault.getFileByPath(notePath);
				if (!f) throw new Error(t("offloadLinkNotFound", { note: notePath }));
				await app.vault.process(f, fn);
			},
			// The engine's vault: to the trash per the "Deleted files" setting, never a permanent delete.
			trash: (path) => p.vault.trash(path),
			write: (path, data) => p.vault.write(path, data),
			availablePath: (name, notePath) => app.fileManager.getAvailablePathForAttachment(name, notePath),
			embedFor: (path, notePath) => {
				const f = app.vault.getFileByPath(path);
				if (f) return `![[${app.metadataCache.fileToLinktext(f, notePath, false)}]]`;
				// Not indexed yet: the bare name unless another file has it.
				const name = path.slice(path.lastIndexOf("/") + 1);
				return `![[${app.vault.getFiles().some((x) => x.name === name && x.path !== path) ? path : name}]]`;
			},
		};
	};

	/** Public only once the server's embed form is live, with the setting on and a paid plan; GET /api/me only then. */
	const mode = async (): Promise<OffloadMode> => {
		if (!PUBLIC_EMBEDS_READY || !p.settings.offloadPublic) return "private";
		try {
			me ??= p.account?.me ?? (await p.api().me());
		} catch {
			return "private";
		}
		return chooseMode(p.settings.offloadPublic, me);
	};

	const logFailure = (path: string, e: unknown) => p.log.add({ at: Date.now(), kind: "error", path, detail: e instanceof Error ? e.message : String(e) });

	const offloadOne = async (file: TFile): Promise<void> => {
		if (!ready()) return void new Notice(t("offloadNeedsSetup"));
		try {
			const r = await offloadFile(file.path, await mode(), deps());
			new Notice(t("offloadDone", { name: file.name, count: r.notes.length }));
		} catch (e) {
			logFailure(file.path, e);
			if (e instanceof OffloadError && e.rewritten.length > 0) new Notice(t("offloadPartial", { name: file.name, notes: e.rewritten.join(", ") }), 15_000);
			else new Notice(t("offloadFailed", { name: file.name, msg: e instanceof Error ? e.message : String(e) }), 10_000);
		}
	};

	const openBatch = (): void => {
		if (!ready()) return void new Notice(t("offloadNeedsSetup"));
		const mb = p.settings.offloadThresholdMb;
		const files = app.vault.getFiles().map((f) => ({ path: f.path, size: f.stat.size }));
		const items = offloadCandidates(files, app.metadataCache.resolvedLinks, mb * MB);
		new OffloadPreviewModal(app, {
			items,
			thresholdMb: mb,
			run: async (progress) => {
				const m = await mode();
				const r = await runBatch(items.map((i) => i.path), async (path) => {
					try {
						await offloadFile(path, m, deps());
					} catch (e) {
						logFailure(path, e);
						if (e instanceof OffloadError && e.rewritten.length > 0) new Notice(t("offloadPartial", { name: path, notes: e.rewritten.join(", ") }), 15_000);
						throw e;
					}
				}, progress);
				new Notice(r.failed.length === 0 ? t("offloadBatchDone", { count: r.done.length }) : t("offloadBatchDonePartial", { count: r.done.length, failed: r.failed.length }), 10_000);
			},
		}).open();
	};

	const bringBackAtCursor = async (editor: Editor, notePath: string): Promise<void> => {
		if (!ready()) return void new Notice(t("offloadNeedsSetup"));
		const cur = editor.getCursor();
		const hit = findOffloadLinks(editor.getLine(cur.line), APP_BASE).find((m) => cur.ch >= m.from && cur.ch <= m.to);
		if (!hit) return void new Notice(t("bringBackNeedsLink"));
		try {
			const r = await bringBack(hit.fileId, notePath, deps());
			new Notice(t("bringBackDone", { path: r.path }));
		} catch (e) {
			logFailure(notePath, e);
			new Notice(t("bringBackFailed", { msg: e instanceof Error ? e.message : String(e) }), 10_000);
		}
	};

	p.addCommand({ id: "offload-attachments", name: t("cmdOffloadBatch"), callback: openBatch });
	p.addCommand({
		id: "bring-back-attachment",
		name: t("cmdBringBack"),
		editorCallback: (editor: Editor, ctx: MarkdownView | MarkdownFileInfo) => {
			if (ctx.file) void bringBackAtCursor(editor, ctx.file.path);
		},
	});
	p.registerEvent(app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
		if (file instanceof TFile && file.extension !== "md" && file.extension !== "canvas") {
			menu.addItem((i) => i.setTitle(t("menuOffload")).setIcon("cloud-upload").onClick(() => void offloadOne(file)));
		}
	}));

	// Drop and paste: only files over the size, only when the setting is on and the vault folder is chosen.
	const placeholder = (name: string): string => `[${t("offloadUploading", { name }).replace(/[\\[\]]/g, "\\$&")}](#dosya-upload-${Math.random().toString(36).slice(2, 10)})`;

	const putInPlace = async (editor: Editor, notePath: string, ph: string, text: string): Promise<void> => {
		const at = editor.getValue().indexOf(ph);
		if (at >= 0) {
			editor.replaceRange(text, editor.offsetToPos(at), editor.offsetToPos(at + ph.length));
			return;
		}
		// The note was switched or closed meanwhile: fix it on disk.
		const f = app.vault.getFileByPath(notePath);
		if (f) await app.vault.process(f, (md) => md.replace(ph, () => text));
	};

	const keepLocally = async (file: File, data: ArrayBuffer, notePath: string): Promise<string> => {
		const path = await app.fileManager.getAvailablePathForAttachment(file.name, notePath);
		const created = await app.vault.createBinary(path, data);
		return `!${app.fileManager.generateMarkdownLink(created, notePath)}`;
	};

	const handleFiles = async (files: File[], editor: Editor, notePath: string): Promise<void> => {
		const limit = p.settings.offloadThresholdMb * MB;
		const holders = files.map((f) => placeholder(f.name));
		editor.replaceSelection(holders.join("\n"));
		let m: OffloadMode | null = null;
		for (const [i, file] of files.entries()) {
			let text: string;
			try {
				const data = await file.arrayBuffer();
				if (file.size > limit) {
					try {
						m ??= await mode();
						text = (await uploadOffloaded(file.name, data, m, deps())).markdown;
					} catch (e) {
						logFailure(file.name, e);
						new Notice(t("offloadDropFailed", { name: file.name, msg: e instanceof Error ? e.message : String(e) }), 10_000);
						text = await keepLocally(file, data, notePath);
					}
				} else {
					text = await keepLocally(file, data, notePath);
				}
			} catch (e) {
				logFailure(file.name, e);
				new Notice(t("offloadFailed", { name: file.name, msg: e instanceof Error ? e.message : String(e) }), 10_000);
				text = "";
			}
			await putInPlace(editor, notePath, holders[i], text);
		}
	};

	const onFiles = (evt: Event, list: FileList | null | undefined, editor: Editor, info: MarkdownView | MarkdownFileInfo): void => {
		if (evt.defaultPrevented || !p.settings.offloadEnabled || !list || list.length === 0) return;
		const files = Array.from(list);
		const limit = p.settings.offloadThresholdMb * MB;
		const notePath = info.file?.path;
		if (!notePath || !ready() || !files.some((f) => f.size > limit)) return;
		evt.preventDefault();
		void handleFiles(files, editor, notePath);
	};
	p.registerEvent(app.workspace.on("editor-drop", (evt: DragEvent, editor: Editor, info: MarkdownView | MarkdownFileInfo) => onFiles(evt, evt.dataTransfer?.files, editor, info)));
	p.registerEvent(app.workspace.on("editor-paste", (evt: ClipboardEvent, editor: Editor, info: MarkdownView | MarkdownFileInfo) => onFiles(evt, evt.clipboardData?.files, editor, info)));

	// Rendering: download URLs are asked for only when a link is drawn.
	const urls = new UrlCache((fileId) => p.api().downloadUrl(fileId, URL_TTL_S));
	const render = { urls, appBase: () => APP_BASE };
	p.registerMarkdownPostProcessor(offloadPostProcessor(render));
	p.registerEditorExtension(offloadEditorExtension(render));
	p.register(() => urls.clear());
}
