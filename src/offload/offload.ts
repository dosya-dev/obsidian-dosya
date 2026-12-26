// Offloading: moving big attachments out of the vault onto dosya, and bringing them back.
//
// Safety rules (a lost file or a broken note is the failure that matters here):
// - the copy on dosya is confirmed (a move or upload that answered) before any note changes;
// - the local file goes to the trash (never deleted) only after every referencing note was
//   rewritten; if any note could not be, the file stays and the caller hears which were done;
// - sync is paused throughout, so a run never sees half the change.
import type { DosyaApi } from "../api/dosya-api";
import { ApiError } from "../api/errors";
import type { Me } from "../api/types";
import { folderIdByPath } from "../share/share";
import { baseName, parentOf } from "../sync/exec-context";
import { sha256Hex } from "../sync/local";
import { normalizePath } from "../sync/paths";
import { delRec, getRec, setRec } from "../sync/records";
import { OFFLOAD_FOLDER } from "../sync/remote-picture";
import type { SyncState } from "../sync/state";
import type { BaseEntry } from "../sync/types";
import { t } from "../i18n";
import { formatPrivateLink, formatPublicEmbed, PUBLIC_EMBEDS_READY, publicDownloadUrl, restoreOffloadLinks, rewriteEmbeds, stillReferences } from "./links";

export type OffloadMode = "private" | "public";

/** Free when the server caps share lifetimes; without share limits, by the plan id. */
export function isFreePlan(me: Me): boolean {
	if (me.share_limits) return me.share_limits.max_expiry_days != null;
	return me.planId === "free";
}

/** Public only when the server's embed form is live, the setting is on and the plan is paid. */
export function chooseMode(offloadPublic: boolean, me: Me | null, ready: boolean = PUBLIC_EMBEDS_READY): OffloadMode {
	if (!ready || !offloadPublic || !me) return "private";
	return isFreePlan(me) ? "private" : "public";
}

/** Saves every open editor on `notePath`, so its unsaved typing is on disk before we rewrite the note. */
export async function saveOpenNote(views: { file?: { path: string } | null; save(): Promise<void> }[], notePath: string | null): Promise<void> {
	for (const v of views) if (v.file && (notePath === null || v.file.path === notePath)) await v.save();
}

export interface OffloadDeps {
	api: Pick<DosyaApi, "createFolder" | "upload" | "moveFile" | "deleteFile" | "createShare" | "revokeShare" | "download" | "fileInfo">;
	workspaceId: string;
	/** The vault folder on dosya; `_attachments-offloaded` sits inside it. */
	rootFolderId: string;
	appBase: string;
	apiBase: string;
	/** The sync state when it belongs to this workspace and vault folder, else null. */
	getState(): SyncState | null;
	updateState(fn: (s: SyncState) => void): void;
	flush(): Promise<void>;
	pause(): Promise<void>;
	resume(): void;
	/** The bytes, with the mtime taken before the read. */
	read(path: string): Promise<{ data: ArrayBuffer; mtime: number }>;
	/** Notes that link to `path` (metadataCache.resolvedLinks). */
	referencingNotes(path: string): string[];
	/** Obsidian's resolution of a link path in `notePath`. */
	resolve?(linkpath: string, notePath: string): string | null;
	/** True when a canvas has a file node for `path` (resolvedLinks does not cover canvases). */
	canvasUses(path: string): Promise<boolean>;
	/** Saves the note if it is open in an editor (before we rewrite it). */
	saveIfOpen(notePath: string): Promise<void>;
	/** Saves every open editor, so embeds typed moments ago are on disk for the final scan. */
	saveAllOpen(): Promise<void>;
	/** Every markdown note in the vault. */
	allNotes(): string[];
	/** A note's text: from disk when `fresh`, else Obsidian's cache. */
	readNote(notePath: string, fresh: boolean): Promise<string>;
	/** vault.process: an atomic read-modify-write of a note. */
	processNote(notePath: string, fn: (md: string) => string): Promise<void>;
	/** To the trash, never a permanent delete. */
	trash(path: string): Promise<void>;
	write(path: string, data: ArrayBuffer): Promise<{ size: number; mtime: number }>;
	/** app.fileManager.getAvailablePathForAttachment. */
	availablePath(name: string, notePath: string): Promise<string>;
	/** The embed for a vault file as seen from `notePath`, `![[name]]`. */
	embedFor(path: string, notePath: string): string;
}

/** Some notes may already point at dosya; `rewritten` says which. */
export class OffloadError extends Error {
	constructor(message: string, readonly rewritten: string[]) {
		super(message);
		this.name = "OffloadError";
	}
}

const withSuffix = (name: string, n: number): string => {
	if (n === 1) return name;
	const dot = name.lastIndexOf(".");
	return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
};

const is409 = (e: unknown): boolean => e instanceof ApiError && e.status === 409;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Runs `attempt` with `name`, then `name (2)`... while dosya answers 409; returns the name that worked. */
async function withFreeName(name: string, attempt: (candidate: string, n: number) => Promise<void>): Promise<string> {
	for (let n = 1; n <= 10; n++) {
		const candidate = withSuffix(name, n);
		try {
			await attempt(candidate, n);
			return candidate;
		} catch (e) {
			if (!is409(e)) throw e;
		}
	}
	throw new Error(t("offloadNameTaken"));
}

async function matchesBase(data: ArrayBuffer, mtime: number, base: BaseEntry): Promise<boolean> {
	if (base.hash) return (await sha256Hex(data)) === base.hash;
	return data.byteLength === base.size && mtime === base.localMtime;
}

/** The note text for the file; `shareId` is the public link made for it, if any. */
async function linkFor(mode: OffloadMode, name: string, fileId: string, d: OffloadDeps): Promise<{ text: string; shareId?: string }> {
	if (mode === "private") return { text: formatPrivateLink(name, fileId, d.appBase) };
	const share = await d.api.createShare("file", fileId, { expiresInDays: 0 });
	try {
		return { text: formatPublicEmbed(name, publicDownloadUrl(share.url, d.apiBase)), shareId: share.id };
	} catch (e) {
		await d.api.revokeShare(share.id).catch(() => {});
		throw e;
	}
}

const offloadFolder = (d: OffloadDeps): Promise<string> => d.api.createFolder(d.workspaceId, OFFLOAD_FOLDER, d.rootFolderId);

/**
 * Moves one attachment to `<vault folder>/_attachments-offloaded/` on dosya and points every
 * note that embeds it there. A synced file is moved (same file id, nothing uploaded again); an
 * unsynced one is uploaded create-only.
 */
export async function offloadFile(path: string, mode: OffloadMode, d: OffloadDeps): Promise<{ fileId: string; notes: string[] }> {
	const p = normalizePath(path);
	const name = baseName(p);
	const notes = d.referencingNotes(p);
	if (notes.length === 0) throw new Error(t("offloadNotReferenced"));
	if (await d.canvasUses(p)) throw new Error(t("offloadInCanvas"));
	await d.pause();
	try {
		const state = d.getState();
		const base = state ? getRec(state.base, p) : undefined;
		// On dosya under this path but not linked yet: sync first, or the next sync brings it back.
		if (!base && state && getRec(state.remoteCache, p)) throw new Error(t("offloadSyncFirst"));
		const { data, mtime } = await d.read(p);
		if (base && !(await matchesBase(data, mtime, base))) throw new Error(t("offloadSyncFirst"));

		const off = await offloadFolder(d);
		let fileId: string;
		let undo: () => Promise<void>;
		if (base) {
			fileId = base.fileId;
			await withFreeName(name, (candidate, n) => d.api.moveFile(fileId, off, n === 1 ? undefined : candidate));
			const home = state ? folderIdByPath(state, d.rootFolderId, parentOf(p)) : null;
			// Back where it was, same id: a private link already written into a note still opens it.
			undo = async () => {
				if (!home) throw new Error("unknown folder");
				await d.api.moveFile(fileId, home, name);
			};
		} else {
			let id = "";
			await withFreeName(name, async (candidate) => {
				id = (await d.api.upload({ workspaceId: d.workspaceId, folderId: off, fileName: candidate, body: data, expectedVersion: 0 })).fileId;
			});
			fileId = id;
			undo = () => d.api.deleteFile(fileId);
		}

		// The copy on dosya is confirmed; now the notes.
		const rewritten: string[] = [];
		let shareId: string | undefined;
		try {
			const link = await linkFor(mode, name, fileId, d);
			shareId = link.shareId;
			const replacement = link.text;
			for (const note of notes) {
				// Unsaved typing goes to disk first, so the rewrite neither loses it nor is saved over.
				await d.saveIfOpen(note);
				let changed = false;
				const resolve = d.resolve ? (lp: string) => d.resolve!(lp, note) : undefined;
				await d.processNote(note, (md) => {
					const out = rewriteEmbeds(md, p, replacement, resolve);
					changed = out !== md;
					return out;
				});
				if (!changed) throw new Error(t("offloadLinkNotFound", { note }));
				rewritten.push(note);
			}
			// Before the trash: nothing in the vault may still point at the file. The rewritten notes
			// are read back from disk (did the rewrite stick?); every other note from the cache.
			await d.saveAllOpen();
			const left: string[] = [];
			const fresh = new Set(rewritten);
			for (const note of new Set([...rewritten, ...d.allNotes()])) {
				if (stillReferences(await d.readNote(note, fresh.has(note)), p, replacement, d.appBase)) left.push(note);
			}
			if (left.length > 0) throw new Error(t("offloadStillReferenced", { notes: left.join(", ") }));
		} catch (e) {
			let restored = false;
			if (rewritten.length === 0 && shareId) await d.api.revokeShare(shareId).catch(() => {});
			// Nothing rewritten: undo the upload or move. Some notes rewritten: a synced file's private
			// copy still goes back (the links name its id), so its base stays and no second copy is
			// uploaded; an uploaded copy or a public one stays for the notes that use it.
			if (rewritten.length === 0 || (base && mode === "private")) {
				try {
					await undo();
					restored = true;
				} catch { /* the copy stays on dosya */ }
			}
			if (base && !restored) {
				// dosya's copy left the vault folder: without its base the next sync uploads the kept
				// file again instead of trashing it as deleted on dosya.
				d.updateState((s) => { delRec(s.base, p); delRec(s.remoteCache, p); });
				await d.flush().catch(() => {});
			}
			throw new OffloadError(message(e), rewritten);
		}

		if (base) {
			d.updateState((s) => { delRec(s.base, p); delRec(s.remoteCache, p); });
			await d.flush().catch(() => {});
		}
		try {
			await d.trash(p);
		} catch (e) {
			throw new OffloadError(message(e), rewritten);
		}
		return { fileId, notes: rewritten };
	} finally {
		d.resume();
	}
}

/** A dropped or pasted file: straight to the offload folder, no vault copy. */
export async function uploadOffloaded(name: string, data: ArrayBuffer, mode: OffloadMode, d: OffloadDeps): Promise<{ fileId: string; markdown: string }> {
	const off = await offloadFolder(d);
	let fileId = "";
	await withFreeName(name, async (candidate) => {
		fileId = (await d.api.upload({ workspaceId: d.workspaceId, folderId: off, fileName: candidate, body: data, expectedVersion: 0 })).fileId;
	});
	try {
		return { fileId, markdown: (await linkFor(mode, name, fileId, d)).text };
	} catch (e) {
		await d.api.deleteFile(fileId).catch(() => {});
		throw e;
	}
}

/**
 * Moves the file from the offload folder back into the vault folder (same file id, no copy
 * left on dosya), downloads it to the vault's attachment folder, records it as synced and puts
 * `![[name]]` back in the note.
 */
export async function bringBack(fileId: string, notePath: string, d: OffloadDeps): Promise<{ path: string }> {
	await d.pause();
	try {
		const info = await d.api.fileInfo(fileId);
		const state = d.getState();
		if (info.folderId !== (await offloadFolder(d))) {
			// Already back (another device brought it back and it synced here): only fix the link.
			const synced = state ? Object.values(state.base).find((b) => b.fileId === fileId) : undefined;
			if (!synced) throw new Error(t("bringBackNotOffloaded"));
			const embed = d.embedFor(synced.path, notePath);
			await d.processNote(notePath, (md) => restoreOffloadLinks(md, fileId, embed, d.appBase).text);
			return { path: synced.path };
		}
		const local = normalizePath(await d.availablePath(info.name, notePath));
		let folder = d.rootFolderId;
		let walked = "";
		for (const seg of parentOf(local).split("/").filter(Boolean)) {
			walked = walked ? `${walked}/${seg}` : seg;
			folder = (state ? folderIdByPath(state, d.rootFolderId, walked) : null) ?? (await d.api.createFolder(d.workspaceId, seg, folder));
		}
		await d.api.moveFile(fileId, folder, baseName(local));
		// From here dosya has it at `local` in the vault folder: if the download fails, the next sync fetches it.
		const data = await d.api.download(fileId);
		const st = await d.write(local, data);
		const hash = await sha256Hex(data);
		if (state) {
			d.updateState((s) => {
				setRec(s.base, local, { path: local, fileId, version: info.version, hash, size: data.byteLength, localMtime: st.mtime });
				setRec(s.remoteCache, local, { path: local, fileId, version: info.version, size: data.byteLength, hash: info.hash ?? hash, updatedAt: Math.floor(Date.now() / 1000) });
			});
			await d.flush().catch(() => {});
		}
		const embed = d.embedFor(local, notePath);
		await d.processNote(notePath, (md) => restoreOffloadLinks(md, fileId, embed, d.appBase).text);
		return { path: local };
	} finally {
		d.resume();
	}
}

/** Non-note files over `minBytes` that at least one note links to, biggest first. */
export function offloadCandidates(files: { path: string; size: number }[], resolvedLinks: Record<string, Record<string, number>>, minBytes: number): { path: string; size: number }[] {
	const linked = new Set<string>();
	for (const targets of Object.values(resolvedLinks)) {
		for (const [t, count] of Object.entries(targets)) if (count > 0) linked.add(t);
	}
	return files
		.filter((f) => f.size > minBytes && !/\.(md|canvas)$/i.test(f.path) && !f.path.startsWith(`${OFFLOAD_FOLDER}/`) && linked.has(f.path))
		.sort((a, b) => b.size - a.size);
}

/** One at a time; a failure is recorded and the batch goes on. */
export async function runBatch(paths: string[], fn: (path: string) => Promise<void>, progress: (done: number, total: number) => void): Promise<{ done: string[]; failed: { path: string; message: string }[] }> {
	const done: string[] = [];
	const failed: { path: string; message: string }[] = [];
	for (const [i, path] of paths.entries()) {
		try {
			await fn(path);
			done.push(path);
		} catch (e) {
			failed.push({ path, message: message(e) });
		}
		progress(i + 1, paths.length);
	}
	return { done, failed };
}
