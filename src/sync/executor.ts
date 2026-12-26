// Runs a plan's actions against the vault and dosya. Order (spec 5.2 / Task 7):
// 1. create missing remote folders, shallowest first; 2. renames, one at a time;
// 3. uploads, downloads and conflicts, 4 at a time; 4. linkBase / dropBase / skip;
// 5. deletes; 6. folders left empty by this run's deletes and renames.
// Every action records its result in the base as soon as it completes. A failing action
// goes into ctx.errors and the run goes on; only a throw from outside an action (a caller
// callback) aborts it.
import { ApiError } from "../api/errors";
import { resolveConflict } from "./conflict";
import {
	baseName,
	dropBase,
	dropRemote,
	errMessage,
	findRemoteByName,
	forceFullSnapshot,
	isConflict409,
	getBase,
	log,
	matchesBase,
	moveBase,
	parentOf,
	putBase,
	putRemote,
	remoteById,
	saveOpen,
	tryRead,
	type ExecContext,
} from "./exec-context";
import { removeEmptyFolders } from "./folder-cleanup";
import { isCaseOnlyRename, sha256Hex } from "./local";
import { runPool } from "./pool";
import type { Action, VaultPath } from "./types";

export const TRANSFER_LIMIT = 4;
const FLUSH_EVERY = 25;

type Of<K extends Action["kind"]> = Extract<Action, { kind: K }>;

const actionPath = (a: Action): VaultPath => ("path" in a ? a.path : a.to);
const nowSec = (ctx: ExecContext) => Math.floor(ctx.now().getTime() / 1000);

export async function execute(actions: Action[], ctx: ExecContext): Promise<void> {
	const by = <K extends Action["kind"]>(...kinds: K[]) => actions.filter((a): a is Of<K> => (kinds as string[]).includes(a.kind));
	let completed = 0;
	const cancelled = (): boolean => ctx.isCancelled?.() ?? false;
	const step = async (): Promise<void> => {
		completed++;
		if (completed % FLUSH_EVERY === 0 && !cancelled()) {
			try {
				await ctx.state.flush();
			} catch (e) {
				log(ctx, "error", "", `could not save sync state: ${errMessage(e)}`);
			}
		}
	};
	const guarded = async (a: Action, fn: () => Promise<void>): Promise<void> => {
		try {
			await fn();
		} catch (e) {
			const path = actionPath(a);
			ctx.errors.push({ path, message: errMessage(e) });
			log(ctx, "error", path, errMessage(e));
		}
	};

	// 1. Remote folders, shallowest first, before anything runs in parallel.
	const dirs = new Set<VaultPath>();
	for (const a of by("upload", "conflict")) dirs.add(parentOf(a.path));
	for (const a of by("renameRemote")) dirs.add(parentOf(a.to));
	dirs.delete("");
	for (const d of [...dirs].sort((x, y) => x.split("/").length - y.split("/").length || (x < y ? -1 : 1))) {
		if (cancelled()) return;
		try {
			await ctx.folders.ensure(d);
		} catch (e) {
			// The actions inside it try again and report their own errors.
			log(ctx, "error", d, `could not create the folder on dosya: ${errMessage(e)}`);
		}
	}

	// 2. Renames, sequentially. Remember where files moved from: step 6 removes those folders
	// when they are left empty (phase 1 moves a renamed folder's files one by one).
	const movedFromHere: VaultPath[] = [];
	const movedFromDosya: VaultPath[] = [];
	for (const a of by("renameRemote", "renameLocal")) {
		if (cancelled()) return;
		await guarded(a, async () => {
			if (a.kind === "renameRemote") {
				await renameRemote(ctx, a);
				movedFromHere.push(a.from);
			} else {
				await renameLocal(ctx, a);
				movedFromDosya.push(a.from);
			}
			ctx.onRenamed?.(a.from, a.to);
		});
		await step();
	}

	// 3. Transfers. Paths equal under toLowerCase() are one file on most disks: never at once.
	const transfers = by("upload", "download", "conflict");
	let done = 0;
	await runPool(transfers, TRANSFER_LIMIT, (a) => a.path.toLowerCase(), async (a) => {
		await guarded(a, () => (a.kind === "upload" ? upload(ctx, a) : a.kind === "download" ? download(ctx, a) : resolveConflict(ctx, a)));
		done++;
		ctx.progress(done, transfers.length);
		await step();
	}, cancelled, { solo: (a) => ctx.soloTransferBytes !== undefined && transferSize(ctx, a) > ctx.soloTransferBytes });
	if (cancelled()) return;

	// 4. State-only actions and skips.
	for (const a of by("linkBase", "dropBase", "skip")) {
		if (cancelled()) return;
		if (a.kind === "linkBase") {
			putBase(ctx, { path: a.path, fileId: a.fileId, version: a.version, hash: a.hash, size: a.size, localMtime: ctx.local.get(a.path)?.mtime ?? 0 });
			log(ctx, "linkBase", a.path);
		} else if (a.kind === "dropBase") {
			dropBase(ctx, a.path);
			log(ctx, "dropBase", a.path);
		} else {
			log(ctx, "skip", a.path, a.reason);
		}
		await step();
	}

	// 5. Deletes (trash only, on both sides).
	const trashed: VaultPath[] = [];
	const deletedRemote: VaultPath[] = [];
	await runPool(by("trashLocal", "deleteRemote"), TRANSFER_LIMIT, (a) => a.path.toLowerCase(), async (a) => {
		await guarded(a, async () => {
			if (a.kind === "trashLocal") {
				if (await trashLocal(ctx, a)) trashed.push(a.path);
			} else {
				await deleteRemote(ctx, a);
				deletedRemote.push(a.path);
			}
		});
		await step();
	}, cancelled);
	if (cancelled()) return;

	// 6. Empty folders: left by this run's deletes, or by files renamed out of them.
	await removeEmptyFolders(ctx, trashed, deletedRemote, { renamedHere: movedFromHere, renamedLocally: movedFromDosya });
}

/** The larger of the local and remote sizes a transfer moves. */
function transferSize(ctx: ExecContext, a: Of<"upload" | "download" | "conflict">): number {
	return Math.max(ctx.local.get(a.path)?.size ?? 0, ctx.remote.get(a.path)?.size ?? 0);
}

async function upload(ctx: ExecContext, a: Of<"upload">): Promise<void> {
	const bytes = await ctx.vault.read(a.path);
	const hash = await sha256Hex(bytes);
	const localMtime = ctx.local.get(a.path)?.mtime ?? 0;
	const r = ctx.remote.get(a.path);
	if (r && r.hash !== null && r.hash === hash) {
		// Already on dosya (a run killed after uploading, before saving): link, do not re-upload.
		putBase(ctx, { path: a.path, fileId: r.fileId, version: r.version, hash, size: bytes.byteLength, localMtime });
		log(ctx, "linkBase", a.path, "already on dosya");
		return;
	}
	if (a.fileId === null && r) {
		// A create would land on an existing remote file: keep both instead.
		await resolveConflict(ctx, { path: a.path, fileId: r.fileId, remoteVersion: r.version }, bytes, hash);
		return;
	}
	// A replace checks the version we last synced. A create sends expectedVersion 0: the server
	// would otherwise adopt a same-name file it has as a new version, unchecked; with 0 it
	// answers 409 version_conflict instead (every live file is at version 1 or more).
	let fileId: string | undefined;
	let expectedVersion = 0;
	if (a.fileId !== null) {
		const v = a.expectedVersion ?? getBase(ctx, a.path)?.version;
		// Never replace a file without a version to check against.
		if (v === undefined) throw new Error("no synced version to check against; we did not upload");
		fileId = a.fileId;
		expectedVersion = v;
	}
	const folderId = await ctx.folders.ensure(parentOf(a.path));
	let res: { fileId: string; version: number };
	try {
		res = await ctx.api.upload({ workspaceId: ctx.workspaceId, folderId, fileName: baseName(a.path), body: bytes, fileId, expectedVersion });
	} catch (e) {
		if (!isConflict409(e)) throw e;
		if (fileId === undefined) {
			// A file of this name appeared on dosya that our picture lacks.
			forceFullSnapshot(ctx);
			const found = await findRemoteByName(ctx, folderId, baseName(a.path));
			if (!found) throw new Error("a file with this name is already on dosya; we left yours as it is and will compare them on the next sync");
			await resolveConflict(ctx, { path: a.path, fileId: found.fileId, remoteVersion: e.currentVersion ?? found.version }, bytes, hash);
			return;
		}
		const remoteVersion = e.currentVersion ?? r?.version ?? expectedVersion;
		await resolveConflict(ctx, { path: a.path, fileId, remoteVersion }, bytes, hash);
		return;
	}
	putBase(ctx, { path: a.path, fileId: res.fileId, version: res.version, hash, size: bytes.byteLength, localMtime });
	putRemote(ctx, { path: a.path, fileId: res.fileId, version: res.version, size: bytes.byteLength, hash, updatedAt: nowSec(ctx) });
	log(ctx, "upload", a.path);
}

async function download(ctx: ExecContext, a: Of<"download">): Promise<void> {
	// Last-line guard: never write over local bytes that are not the base version.
	const existing = await tryRead(ctx.vault, a.path);
	if (existing !== null) {
		const hash = await sha256Hex(existing);
		const b = getBase(ctx, a.path);
		if (!b || !matchesBase(hash, existing.byteLength, b)) {
			const r = ctx.remote.get(a.path);
			if (r && r.fileId === a.fileId && r.hash === hash) {
				putBase(ctx, { path: a.path, fileId: a.fileId, version: r.version, hash, size: existing.byteLength, localMtime: ctx.local.get(a.path)?.mtime ?? 0 });
				log(ctx, "linkBase", a.path, "same content on both sides");
				return;
			}
			await resolveConflict(ctx, { path: a.path, fileId: a.fileId, remoteVersion: a.version }, existing, hash);
			return;
		}
	}
	const checked = existing === null ? null : await sha256Hex(existing);
	const bytes = await ctx.api.download(a.fileId);
	// The download took time: look again right before writing. A file that appeared or
	// changed meanwhile is a local edit, so keep both. An open editor is saved first, so
	// typing not yet on disk counts as that edit.
	await saveOpen(ctx, a.path);
	const now = await tryRead(ctx.vault, a.path);
	if (now !== null) {
		const nowHash = await sha256Hex(now);
		if (nowHash !== checked) {
			await resolveConflict(ctx, { path: a.path, fileId: a.fileId, remoteVersion: a.version }, now, nowHash);
			return;
		}
	}
	const w = await ctx.vault.write(a.path, bytes);
	const got = await sha256Hex(bytes);
	putBase(ctx, { path: a.path, fileId: a.fileId, version: await downloadedVersion(ctx, a, got), hash: got, size: w.size, localMtime: w.mtime });
	log(ctx, "download", a.path);
}

/**
 * The version of the bytes a download got. The planned one when they hash as planned; else the
 * file changed after the plan, so ask dosya, and trust its version only when its hash is the
 * bytes'. Otherwise keep the planned (older) version: the next run downloads again, which is
 * safe, where a too-new version would hide a remote change.
 */
async function downloadedVersion(ctx: ExecContext, a: Of<"download">, hash: string): Promise<number> {
	const planned = ctx.remote.get(a.path);
	if (planned && planned.fileId === a.fileId && planned.hash === hash) return a.version;
	try {
		const info = await ctx.api.fileInfo(a.fileId);
		if (info.hash === hash && info.version >= a.version) return info.version;
	} catch {
		// Keep the planned version.
	}
	return a.version;
}

async function renameRemote(ctx: ExecContext, a: Of<"renameRemote">): Promise<void> {
	const r = remoteById(ctx, a.fileId);
	const cur = r?.path ?? a.from;
	if (cur !== a.to) {
		const toParent = await ctx.folders.ensure(parentOf(a.to));
		const curParent = ctx.folders.ids.get(parentOf(cur));
		const moved = curParent !== toParent;
		const midPath = `${parentOf(a.to) ? `${parentOf(a.to)}/` : ""}${baseName(cur)}`;
		if (moved) {
			await ctx.api.moveFile(a.fileId, toParent);
			if (r) movedRemote(ctx, r.path, midPath);
		}
		if (baseName(cur) !== baseName(a.to)) {
			try {
				await ctx.api.renameFile(a.fileId, baseName(a.to));
			} catch (e) {
				// Do not leave the file half renamed: put it back where it was.
				if (moved && curParent !== undefined) {
					try {
						await ctx.api.moveFile(a.fileId, curParent);
						if (r) movedRemote(ctx, midPath, cur);
					} catch {
						// The next run's file-id based rename detection reconciles it.
					}
				}
				throw e;
			}
		}
		const now = remoteById(ctx, a.fileId);
		if (now) movedRemote(ctx, now.path, a.to);
	}
	moveBase(ctx, a.from, a.to);
	log(ctx, "renameRemote", a.to, `from ${a.from}`);
}

function movedRemote(ctx: ExecContext, from: VaultPath, to: VaultPath): void {
	const r = ctx.remote.get(from);
	if (!r || from === to) return;
	dropRemote(ctx, from);
	putRemote(ctx, { ...r, path: to });
}

async function renameLocal(ctx: ExecContext, a: Of<"renameLocal">): Promise<void> {
	// A case-only rename reads back the same file on a case-insensitive disk; anything else
	// already at the target is a different file we must not replace.
	if (!isCaseOnlyRename(a.from, a.to) && (await tryRead(ctx.vault, a.to)) !== null) {
		throw new Error(`a file already exists at ${a.to}; we left both as they are`);
	}
	await ctx.vault.rename(a.from, a.to);
	moveBase(ctx, a.from, a.to);
	const l = ctx.local.get(a.from);
	if (l) {
		ctx.local.delete(a.from);
		ctx.local.set(a.to, { ...l, path: a.to });
	}
	log(ctx, "renameLocal", a.to, `from ${a.from}`);
}

/** False when the file was already gone. */
async function trashLocal(ctx: ExecContext, a: Of<"trashLocal">): Promise<boolean> {
	await saveOpen(ctx, a.path);
	const bytes = await tryRead(ctx.vault, a.path);
	if (bytes === null) {
		dropBase(ctx, a.path);
		return false;
	}
	const b = getBase(ctx, a.path);
	if (b && !matchesBase(await sha256Hex(bytes), bytes.byteLength, b)) {
		// Edited since the plan was made: an edit beats a delete. The next sync uploads it.
		throw new Error("deleted on dosya but edited here since; we kept it");
	}
	await ctx.vault.trash(a.path);
	dropBase(ctx, a.path);
	log(ctx, "trashLocal", a.path);
	return true;
}

async function deleteRemote(ctx: ExecContext, a: Of<"deleteRemote">): Promise<void> {
	// The plan can be minutes old (the delete question stays open as long as the user likes):
	// look at the file again. An edit made elsewhere meanwhile beats this delete, so bring it back.
	const b = getBase(ctx, a.path);
	let info: Awaited<ReturnType<ExecContext["api"]["fileInfo"]>> | null = null;
	try {
		info = await ctx.api.fileInfo(a.fileId);
	} catch (e) {
		if (!(e instanceof ApiError) || e.status !== 404) throw e;
	}
	if (info && b && (info.version !== b.version || (b.hash !== null && info.hash !== null && info.hash !== b.hash))) {
		log(ctx, "skip", a.path, "changed on dosya since the plan, so we downloaded it instead of deleting it");
		await download(ctx, { kind: "download", path: a.path, fileId: a.fileId, version: info.version });
		return;
	}
	try {
		if (info) await ctx.api.deleteFile(a.fileId);
	} catch (e) {
		// Already gone is the outcome we wanted.
		if (!(e instanceof ApiError) || e.status !== 404) throw e;
	}
	dropBase(ctx, a.path);
	const r = remoteById(ctx, a.fileId);
	if (r) dropRemote(ctx, r.path);
	log(ctx, "deleteRemote", a.path);
}
