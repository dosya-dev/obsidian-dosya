// The conflict procedure. The local bytes are written to a conflict copy before anything
// at the original path is touched, and the copy is never removed afterwards.
import { baseName, forceFullSnapshot, isConflict409, log, parentOf, putBase, putRemote, saveOpen, tryRead, type ExecContext } from "./exec-context";
import { sha256Hex } from "./local";
import { conflictName } from "./paths";
import type { VaultPath } from "./types";

export interface ConflictTarget {
	path: VaultPath;
	fileId: string;
	remoteVersion: number;
}

/** `Note (conflict Mac 2026-12-20 14-03).md`, or `... 14-03 2).md` and up when that name is taken. */
async function freeConflictPath(ctx: ExecContext, path: VaultPath): Promise<VaultPath> {
	const first = conflictName(path, ctx.device, ctx.now());
	const close = first.lastIndexOf(")");
	const lowerRemote = new Set([...ctx.remote.keys(), ...ctx.hiddenRemote].map((p) => p.toLowerCase()));
	for (let n = 1; ; n++) {
		const cand = n === 1 ? first : `${first.slice(0, close)} ${n}${first.slice(close)}`;
		if (ctx.local.has(cand) || lowerRemote.has(cand.toLowerCase())) continue;
		if ((await tryRead(ctx.vault, cand)) !== null) continue;
		return cand;
	}
}

/**
 * 1. read the local bytes (unless the caller already has them);
 * 2. write them to a free conflict name;
 * 3. download the remote version into `path` (only if `path` still holds the bytes from 1);
 * 4. upload the conflict copy as a new file;
 * 5. record both in the base.
 * A failure after 2 leaves the copy in place and throws (the caller records the error).
 */
export async function resolveConflict(ctx: ExecContext, c: ConflictTarget, localBytes?: ArrayBuffer, localHash?: string): Promise<void> {
	const bytes = localBytes ?? (await ctx.vault.read(c.path));
	const hash = localHash ?? (await sha256Hex(bytes));
	const copy = await freeConflictPath(ctx, c.path);
	const wCopy = await ctx.vault.write(copy, bytes);
	ctx.conflicts.push(c.path);
	try {
		const remoteBytes = await ctx.api.download(c.fileId);
		await saveOpen(ctx, c.path);
		const current = await tryRead(ctx.vault, c.path);
		if (current !== null && (await sha256Hex(current)) !== hash) {
			throw new Error("the note changed again while we resolved the conflict; we left it as it is");
		}
		const w = await ctx.vault.write(c.path, remoteBytes);
		putBase(ctx, { path: c.path, fileId: c.fileId, version: c.remoteVersion, hash: await sha256Hex(remoteBytes), size: w.size, localMtime: w.mtime });

		const folderId = await ctx.folders.ensure(parentOf(copy));
		let up: { fileId: string; version: number };
		try {
			// Create only (expectedVersion 0): never adopt a same-name file on dosya as a version.
			up = await ctx.api.upload({ workspaceId: ctx.workspaceId, folderId, fileName: baseName(copy), body: bytes, expectedVersion: 0 });
		} catch (e) {
			if (isConflict409(e)) {
				forceFullSnapshot(ctx);
				throw new Error(`a file named ${baseName(copy)} is already on dosya; we will compare them on the next sync`);
			}
			throw e;
		}
		putBase(ctx, { path: copy, fileId: up.fileId, version: up.version, hash, size: wCopy.size, localMtime: wCopy.mtime });
		putRemote(ctx, { path: copy, fileId: up.fileId, version: up.version, size: bytes.byteLength, hash, updatedAt: Math.floor(ctx.now().getTime() / 1000) });
		log(ctx, "conflict", c.path, `your version is kept as ${copy}`);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		throw new Error(`${msg} (your version is safe in ${copy})`);
	}
}
