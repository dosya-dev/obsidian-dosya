// Commands, menus and the shared-links view for sharing notes and folders as dosya links.
import { Menu, Notice, TFile, TFolder, type App, type Editor, type MarkdownFileInfo, type TAbstractFile } from "obsidian";
import type { Me } from "../api/types";
import { ensureRemote, findLinkForTarget, folderIdByPath, linksForVault, recordUploaded, resolveSharedFile, shareErrorMessage } from "../share/share";
import { getRec } from "../sync/records";
import type { SyncState } from "../sync/state";
import { ask } from "../ui/confirm-modal";
import { ShareModal } from "../ui/share-modal";
import { SHARED_VIEW, SharedLinksView } from "../ui/shared-links-view";
import { t as tr } from "../i18n";
import type DosyaPlugin from "../main";

type Target = { kind: "file"; path: string } | { kind: "folder"; path: string };

/** The sync state, only while it belongs to the chosen workspace and vault folder. */
export function liveState(p: DosyaPlugin): SyncState | null {
	const s = p.state.current();
	const c = p.settings;
	return s && c.workspaceId && c.rootFolderId && s.workspaceId === c.workspaceId && s.rootFolderId === c.rootFolderId ? s : null;
}

/** Stats before reading; a size that moved between the two means an edit landed, so read once more, then give up on the mtime (0 makes the next scan hash the file). */
export async function readWithStat(app: App, path: string): Promise<{ data: ArrayBuffer; mtime: number }> {
	for (let i = 0; i < 2; i++) {
		const st = await app.vault.adapter.stat(path);
		const data = await app.vault.adapter.readBinary(path);
		if (st && st.size === data.byteLength) return { data, mtime: st.mtime };
	}
	return { data: await app.vault.adapter.readBinary(path), mtime: 0 };
}

export function registerShare(p: DosyaPlugin): void {
	const app = p.app;
	let me: Me | null = null;
	const ws = (): string => p.settings.workspaceId ?? "";
	const root = (): string => p.settings.rootFolderId ?? "";

	const ready = (): boolean => {
		if (!p.settings.apiKey || !ws()) {
			new Notice(tr("noticeNotSetUp"));
			return false;
		}
		return true;
	};

	const readWithMtime = (path: string) => readWithStat(app, path);

	const resolve = async (t: Target): Promise<{ kind: "file" | "folder"; id: string }> => {
		const state = liveState(p);
		if (t.kind === "folder") {
			const id = state ? folderIdByPath(state, root(), t.path) : null;
			if (!id) throw new Error(tr("shareSyncFirstFolder"));
			return { kind: "folder", id };
		}
		return resolveSharedFile(t.path, {
			pause: () => p.controller.pause(),
			resume: () => p.controller.resume(),
			state: () => liveState(p),
			ensure: (st) => ensureRemote(t.path, {
				api: p.api(), workspaceId: ws(), state: st, rootFolderId: st ? root() : null,
				vaultName: app.vault.getName(), read: readWithMtime,
			}),
			record: (u) => p.state.update((s) => recordUploaded(s, t.path, u)),
			flush: () => p.state.flush(),
		});
	};

	const openShare = (t: Target): void => {
		if (!ready()) return;
		if (t.kind === "folder" && t.path === "") {
			new Notice(tr("shareVaultRoot"));
			return;
		}
		if (t.kind === "folder" && !(liveState(p) && folderIdByPath(liveState(p)!, root(), t.path))) {
			new Notice(tr("shareSyncFirstFolder"));
			return;
		}
		new ShareModal(app, tr("shareTitle"), {
			resolveTarget: () => resolve(t),
			limits: async () => {
				me ??= p.account?.me ?? (await p.api().me());
				return me.share_limits;
			},
			create: (target, opts) => p.api().createShare(target.kind, target.id, opts),
		}).open();
	};

	const copyLink = async (t: Target): Promise<void> => {
		if (!ready()) return;
		try {
			const state = liveState(p);
			let id: string | undefined;
			if (t.kind === "file") id = state ? getRec(state.base, t.path)?.fileId : undefined;
			else id = state ? folderIdByPath(state, root(), t.path) ?? undefined : undefined;
			const found = id ? findLinkForTarget(await p.api().listShares(ws()), t.kind, id) : undefined;
			if (found) {
				try {
					await navigator.clipboard.writeText(found.url);
					new Notice(tr("shareLinkFound"));
				} catch {
					new Notice(tr("shareCreatedNoCopy", { url: found.url }), 15_000);
				}
			} else if (await ask(app, { body: tr("shareNoLink"), ok: tr("shareNoLinkOk") })) openShare(t);
		} catch (e) {
			new Notice(tr("shareFailed", { msg: shareErrorMessage(e) }), 10_000);
		}
	};

	const active = (): Target | null => {
		const f = app.workspace.getActiveFile();
		return f ? { kind: "file", path: f.path } : null;
	};
	const activeFolder = (): Target | null => {
		const f = app.workspace.getActiveFile();
		return f?.parent && !f.parent.isRoot() ? { kind: "folder", path: f.parent.path } : null;
	};

	p.addCommand({ id: "share-note", name: tr("cmdShareNote"), callback: () => { const t = active(); if (t) openShare(t); else new Notice(tr("shareNeedsNote")); } });
	p.addCommand({ id: "share-folder", name: tr("cmdShareFolder"), callback: () => { const t = activeFolder(); if (t) openShare(t); else new Notice(tr("shareNeedsFolder")); } });
	p.addCommand({ id: "copy-link", name: tr("cmdCopyLink"), callback: () => { const t = active(); if (t) void copyLink(t); else new Notice(tr("shareNeedsNote")); } });
	p.addCommand({ id: "open-shared-links", name: tr("cmdOpenShared"), callback: () => void openShared() });

	const items = (menu: Menu, t: Target): void => {
		menu.addItem((i) => i.setTitle(tr("menuShare")).setIcon("link").onClick(() => openShare(t)));
		menu.addItem((i) => i.setTitle(tr("menuCopyLink")).setIcon("copy").onClick(() => void copyLink(t)));
	};
	p.registerEvent(app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
		if (file instanceof TFile) items(menu, { kind: "file", path: file.path });
		else if (file instanceof TFolder && !file.isRoot()) items(menu, { kind: "folder", path: file.path });
	}));
	p.registerEvent(app.workspace.on("editor-menu", (menu: Menu, _e: Editor, view: MarkdownFileInfo) => {
		if (view.file) items(menu, { kind: "file", path: view.file.path });
	}));

	// Shared links: lists only on open or refresh, never on plugin load.
	p.registerView(SHARED_VIEW, (leaf) => new SharedLinksView(leaf, {
		list: async () => {
			const state = liveState(p);
			if (!state) return [];
			return linksForVault(await p.api().listShares(ws()), state, root());
		},
		revoke: (id) => p.api().revokeShare(id),
	}));
	const openShared = async (): Promise<void> => {
		const existing = app.workspace.getLeavesOfType(SHARED_VIEW)[0];
		const leaf = existing ?? app.workspace.getRightLeaf(false);
		if (!leaf) return;
		if (!existing) await leaf.setViewState({ type: SHARED_VIEW, active: true });
		app.workspace.revealLeaf(leaf);
	};
}
