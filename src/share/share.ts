import type { DosyaApi } from "../api/dosya-api";
import { ApiError } from "../api/errors";
import type { Me, ShareLinkInfo } from "../api/types";
import { baseName, parentOf } from "../sync/exec-context";
import { normalizePath } from "../sync/paths";
import { sha256Hex } from "../sync/local";
import { getRec, setRec } from "../sync/records";
import type { SyncState } from "../sync/state";
import { t } from "../i18n";
import { sharedFromFolderName, REMOTE_PARENT_FOLDER } from "../i18n/en";

export type ExpiryOption = { days: number | null; label: string; disabled: boolean; note?: string };

/** Never, 1, 7 and 30 days; the ones past the plan's longest lifetime are disabled. */
export function expiryOptions(limits: Me["share_limits"] | undefined): ExpiryOption[] {
	const max = limits?.max_expiry_days ?? null;
	const note = max === null ? undefined : t("shareFreeExpiryNote", { count: max });
	return ([null, 1, 7, 30] as const).map((days) => {
		const disabled = max !== null && (days === null || days > max);
		const o: ExpiryOption = { days, label: days === null ? t("shareExpiryNever") : t("shareExpiryDays", { count: days }), disabled };
		if (disabled && note) o.note = note;
		return o;
	});
}

/** The API's `expires_in_days` for a choice: 0 means never. */
export const expiryDays = (days: number | null): number => days ?? 0;

/** The option shown first: 7 days when allowed, else the first one that is. */
export function defaultExpiry(options: ExpiryOption[]): number | null {
	return (options.find((o) => o.days === 7 && !o.disabled) ?? options.find((o) => !o.disabled) ?? options[0]).days;
}

/** The choice made so far when it is still open under the new options, else the default one. */
export function keepExpiry(options: ExpiryOption[], days: number | null): number | null {
	return options.some((o) => o.days === days && !o.disabled) ? days : defaultExpiry(options);
}

/** The server needs at least 8 visible characters. Only an empty field means no password: spaces were meant as one. */
export function passwordProblem(pw: string): string | null {
	if (pw === "") return null;
	const visible = pw.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
	return Array.from(visible).length < 8 ? t("sharePasswordShort") : null;
}

/** The password as typed (the server applies its own trim); an empty field means no password. */
export function passwordOption(pw: string): { password?: string } {
	return pw === "" ? {} : { password: pw };
}

/** The server's message; the active-link cap also says where to revoke. */
export function shareErrorMessage(e: unknown): string {
	if (e instanceof ApiError) return e.code === "share_free_link_limit" ? `${e.message} ${t("shareRevokeHint")}` : e.message;
	return e instanceof Error ? e.message : String(e);
}

export interface EnsureDeps {
	api: Pick<DosyaApi, "createFolder" | "upload">;
	workspaceId: string;
	/** The sync state when sync is set up for this workspace and vault folder, else null. */
	state: SyncState | null;
	rootFolderId: string | null;
	vaultName: string;
	/** The bytes with the mtime taken BEFORE they were read (0 when unknown), so a later edit is never hidden. */
	read: (path: string) => Promise<{ data: ArrayBuffer; mtime: number }>;
}

/** Vault folder path -> dosya folder id through the synced folder tree, or null. */
export function folderIdByPath(state: SyncState, rootId: string, dir: string): string | null {
	const kids = new Map<string, Map<string, string>>();
	for (const f of Object.values(state.remoteFolders)) {
		if (f.parent_id === null) continue;
		let m = kids.get(f.parent_id);
		if (!m) kids.set(f.parent_id, (m = new Map()));
		m.set(f.name.normalize("NFC"), f.id);
	}
	let id = rootId;
	for (const seg of normalizePath(dir).split("/").filter(Boolean)) {
		const next = kids.get(id)?.get(seg);
		if (!next) return null;
		id = next;
	}
	return id;
}

/** Ids of the vault folder and every synced folder under it. */
export function subtreeIds(state: SyncState, rootId: string): Set<string> {
	const out = new Set([rootId]);
	const all = Object.values(state.remoteFolders);
	for (let grew = true; grew; ) {
		grew = false;
		for (const f of all) if (f.parent_id !== null && out.has(f.parent_id) && !out.has(f.id)) { out.add(f.id); grew = true; }
	}
	return out;
}

const withSuffix = (name: string, n: number): string => {
	if (n === 1) return name;
	const dot = name.lastIndexOf(".");
	return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
};

const is409 = (e: unknown): boolean => e instanceof ApiError && e.status === 409;

export type Ensured = {
	kind: "file";
	id: string;
	/** Set when ensureRemote uploaded the note into the vault folder tree: the caller records it as synced. */
	uploaded?: { version: number; size: number; hash: string; mtime: number };
};

/** Records an uploaded note as synced, so the next sync links it rather than conflicting while dosya's hash is pending. */
export function recordUploaded(state: SyncState, path: string, u: { fileId: string; version: number; size: number; hash: string; localMtime: number }): void {
	setRec(state.base, normalizePath(path), { path: normalizePath(path), fileId: u.fileId, version: u.version, hash: u.hash, size: u.size, localMtime: u.localMtime });
}

/**
 * The dosya file id for a note: the synced one, or an upload (create-only). An upload into the
 * vault folder tree is reported in `uploaded` for the caller to record (recordUploaded); the
 * "Shared from" fallback is never recorded, since sync does not cover that folder.
 */
export async function ensureRemote(path: string, d: EnsureDeps): Promise<Ensured> {
	const p = normalizePath(path);
	const synced = d.state ? getRec(d.state.base, p) : undefined;
	if (synced) return { kind: "file", id: synced.fileId };
	const { data: body, mtime } = await d.read(path);
	const name = baseName(p);

	if (d.state && d.rootFolderId) {
		// Under the vault folder, where the next sync finds it by path, size and hash.
		let id = d.rootFolderId;
		let walked = "";
		for (const seg of parentOf(p).split("/").filter(Boolean)) {
			walked = walked ? `${walked}/${seg}` : seg;
			id = folderIdByPath(d.state, d.rootFolderId, walked) ?? (await d.api.createFolder(d.workspaceId, seg, id));
		}
		try {
			const r = await d.api.upload({ workspaceId: d.workspaceId, folderId: id, fileName: name, body, expectedVersion: 0 });
			return { kind: "file", id: r.fileId, uploaded: { version: r.version, size: body.byteLength, hash: await sha256Hex(body), mtime } };
		} catch (e) {
			if (is409(e)) throw new Error(t("shareSyncFirstFile"));
			throw e;
		}
	}

	const parent = await d.api.createFolder(d.workspaceId, REMOTE_PARENT_FOLDER, null);
	const folder = await d.api.createFolder(d.workspaceId, sharedFromFolderName(d.vaultName.trim() || "Vault"), parent);
	for (let n = 1; n <= 10; n++) {
		try {
			const r = await d.api.upload({ workspaceId: d.workspaceId, folderId: folder, fileName: withSuffix(name, n), body, expectedVersion: 0 });
			return { kind: "file", id: r.fileId };
		} catch (e) {
			if (!is409(e)) throw e;
		}
	}
	throw new Error(t("shareNameTaken"));
}

const live = (l: ShareLinkInfo): boolean => l.status === "active" || l.status === "expiring";
const newest = (a: ShareLinkInfo, b: ShareLinkInfo): number => (b.sharedAt ?? 0) - (a.sharedAt ?? 0);

/** Active links to a synced file or to the vault folder's subtree, newest first. */
export function linksForVault(links: ShareLinkInfo[], state: SyncState, rootId: string): ShareLinkInfo[] {
	const fileIds = new Set(Object.values(state.base).map((b) => b.fileId));
	const folderIds = subtreeIds(state, rootId);
	return links
		.filter((l) => live(l) && l.targetId !== null && (l.isFolder ? folderIds : fileIds).has(l.targetId))
		.sort(newest);
}

export function findLinkForTarget(links: ShareLinkInfo[], kind: "file" | "folder", id: string): ShareLinkInfo | undefined {
	return links.filter((l) => live(l) && l.isFolder === (kind === "folder") && l.targetId === id).sort(newest)[0];
}

/** Runs `fn` until it succeeds, then returns that result every time: a retried share never uploads the note twice. */
export function resolveOnce<T>(fn: () => Promise<T>): () => Promise<T> {
	let done: { v: T } | null = null;
	return async () => (done ??= { v: await fn() }).v;
}

export interface ResolveSharedDeps {
	/** Holds sync runs (waits for the one in flight); `resume` lets them go again. */
	pause: () => Promise<void>;
	resume: () => void;
	/** The live sync state, read only once sync is paused. */
	state: () => SyncState | null;
	ensure: (state: SyncState | null) => Promise<Ensured>;
	/** Records the uploaded note as synced (see recordUploaded). */
	record: (u: { fileId: string; version: number; size: number; hash: string; localMtime: number }) => void;
	flush: () => Promise<void>;
}

/**
 * The dosya file for a note being shared. The whole step (read the state, stat, read, upload,
 * record) runs with sync paused: a run in between would see the note unbased, upload it a
 * second time or make a conflict copy of identical content.
 */
export async function resolveSharedFile(path: string, d: ResolveSharedDeps): Promise<{ kind: "file"; id: string }> {
	await d.pause();
	try {
		const state = d.state();
		const r = await d.ensure(state);
		if (r.uploaded && state) {
			// A failure here is harmless (the next sync links by hash) and must not make a retry upload again.
			try {
				const { mtime, ...u } = r.uploaded;
				d.record({ fileId: r.id, ...u, localMtime: mtime });
				await d.flush().catch(() => {});
			} catch { /* not recorded */ }
		}
		return { kind: "file", id: r.id };
	} finally {
		d.resume();
	}
}
