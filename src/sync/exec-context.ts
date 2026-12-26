import type { DosyaApi } from "../api/dosya-api";
import { ApiError } from "../api/errors";
import type { LocalVault } from "./local";
import { delRec, getRec, setRec } from "./records";
import type { RemoteFolders } from "./remote-folders";
import type { StateStore } from "./state";
import type { Action, BaseEntry, LocalEntry, RemoteEntry, VaultPath } from "./types";

/** The parts of the API client the sync engine uses (DosyaApi satisfies it). */
export type SyncApi = Pick<
	DosyaApi,
	"snapshot" | "createFolder" | "renameFile" | "moveFile" | "fileInfo" | "deleteFile" | "deleteFolder" | "upload" | "download"
>;

export type LogEvent = { at: number; kind: Action["kind"] | "error"; path: VaultPath; detail?: string };

/** Everything one run's actions read and write. */
export interface ExecContext {
	api: SyncApi;
	vault: LocalVault;
	state: StateStore;
	workspaceId: string;
	device: string;
	now: () => Date;
	log: (e: LogEvent) => void;
	progress: (done: number, total: number) => void;
	/** This run's local scan. */
	local: Map<VaultPath, LocalEntry>;
	/** The remote picture the plan was made from, kept current as actions change dosya. */
	remote: Map<VaultPath, RemoteEntry>;
	/** Remote paths not in `remote` (excluded, unstorable, duplicate): they still occupy their folder. */
	hiddenRemote: Set<VaultPath>;
	folders: RemoteFolders;
	conflicts: VaultPath[];
	errors: { path: VaultPath; message: string }[];
	/**
	 * Saves the editor of a note open at this path (no-op when none), so typing not yet on disk
	 * is seen before the engine writes over the file. Errors are ignored.
	 */
	saveOpen?: (p: VaultPath) => Promise<void>;
	/** When set (phones), transfers of files larger than this run one at a time, beside the small ones. */
	soloTransferBytes?: number;
	/** Called once a rename has been applied (the base moved), so its queued hint can go now. */
	onRenamed?: (from: VaultPath, to: VaultPath) => void;
	/** True once the run should stop: no new action starts and no more state is saved. */
	isCancelled?: () => boolean;
}

export const parentOf = (p: VaultPath): VaultPath => {
	const i = p.lastIndexOf("/");
	return i < 0 ? "" : p.slice(0, i);
};

export const baseName = (p: VaultPath): string => p.slice(p.lastIndexOf("/") + 1);

/** Every non-root ancestor folder of `p`, deepest first. */
export function ancestors(p: VaultPath): VaultPath[] {
	const out: VaultPath[] = [];
	for (let d = parentOf(p); d !== ""; d = parentOf(d)) out.push(d);
	return out;
}

export const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The file's bytes, or null when it cannot be read (normally: it does not exist). */
export async function tryRead(vault: LocalVault, p: VaultPath): Promise<ArrayBuffer | null> {
	try {
		return await vault.read(p);
	} catch {
		return null;
	}
}

/** Flush an open editor's unsaved typing for `p` to disk (see ExecContext.saveOpen). */
export async function saveOpen(ctx: ExecContext, p: VaultPath): Promise<void> {
	try {
		await ctx.saveOpen?.(p);
	} catch {
		// The hash check that follows still guards the file.
	}
}

/** True when bytes with this hash and size are the base version. */
export function matchesBase(hash: string, size: number, b: BaseEntry): boolean {
	return b.hash !== null ? hash === b.hash : size === b.size;
}

export function getBase(ctx: ExecContext, p: VaultPath): BaseEntry | undefined {
	const s = ctx.state.current();
	return s ? getRec(s.base, p) : undefined;
}

export function putBase(ctx: ExecContext, b: BaseEntry): void {
	ctx.state.update((s) => setRec(s.base, b.path, b));
}

export function dropBase(ctx: ExecContext, p: VaultPath): void {
	ctx.state.update((s) => delRec(s.base, p));
}

/** Move the base entry `from` → `to`, replacing any stale entry at `to`. */
export function moveBase(ctx: ExecContext, from: VaultPath, to: VaultPath): void {
	ctx.state.update((s) => {
		const b = getRec(s.base, from);
		if (!b) return;
		delRec(s.base, from);
		setRec(s.base, to, { ...b, path: to });
	});
}

export function putRemote(ctx: ExecContext, r: RemoteEntry): void {
	ctx.remote.set(r.path, r);
	ctx.state.update((s) => setRec(s.remoteCache, r.path, r));
}

export function dropRemote(ctx: ExecContext, p: VaultPath): void {
	ctx.remote.delete(p);
	ctx.state.update((s) => delRec(s.remoteCache, p));
}

export function remoteById(ctx: ExecContext, fileId: string): RemoteEntry | undefined {
	for (const r of ctx.remote.values()) if (r.fileId === fileId) return r;
	return undefined;
}

export function log(ctx: ExecContext, kind: LogEvent["kind"], path: VaultPath, detail?: string): void {
	const e: LogEvent = { at: ctx.now().getTime(), kind, path };
	if (detail !== undefined) e.detail = detail;
	ctx.log(e);
}

/**
 * The live file named `name` directly in folder `folderId`, from a fresh listing of that
 * folder (null when none, or when it cannot be listed).
 */
export async function findRemoteByName(ctx: ExecContext, folderId: string, name: string): Promise<{ fileId: string; version: number } | null> {
	try {
		const snap = await ctx.api.snapshot(ctx.workspaceId, folderId, {});
		const want = name.normalize("NFC");
		const f = snap.files.find((x) => x.folder_id === folderId && x.name.normalize("NFC") === want);
		return f ? { fileId: f.id, version: f.current_version } : null;
	} catch {
		return null;
	}
}

/** True for the 409 an upload gets when its expected version (0 on a create) does not match. */
export const isConflict409 = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409;

/** The remote picture is missing something: make the next run take a full snapshot. */
export function forceFullSnapshot(ctx: ExecContext): void {
	ctx.state.update((s) => void (s.lastFullAt = null));
}
