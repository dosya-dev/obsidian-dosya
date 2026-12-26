import { isStorableName } from "./paths";
import type { BaseEntry, LocalEntry, RemoteEntry, VaultPath } from "./types";

export interface LocalVault {
	/** Every file; `skipDir` true for a folder means the walk does not go into it. */
	list(opts?: { skipDir?: (dir: VaultPath) => boolean }): Promise<{ path: VaultPath; size: number; mtime: number }[]>;
	read(p: VaultPath): Promise<ArrayBuffer>;
	write(p: VaultPath, data: ArrayBuffer): Promise<{ size: number; mtime: number }>;
	rename(from: VaultPath, to: VaultPath): Promise<void>;
	trash(p: VaultPath): Promise<void>;
	mkdirp(dir: VaultPath): Promise<void>;
	/** Remove an empty folder; rejects when it holds anything. */
	rmdir(dir: VaultPath): Promise<void>;
}

/** Lowercase hex SHA-256, the same format as the server's `content_hash`. */
export async function sha256Hex(data: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", data);
	let out = "";
	for (const b of new Uint8Array(digest)) out += b.toString(16).padStart(2, "0");
	return out;
}

/** Root-level folders the walk never descends into (the excluder drops them anyway). */
export const PRUNED_ROOT_DIRS: ReadonlySet<string> = new Set([".git", ".trash"]);

/** True when the two paths differ only in letter case. */
export function isCaseOnlyRename(from: VaultPath, to: VaultPath): boolean {
	return from !== to && from.toLowerCase() === to.toLowerCase();
}

/** Temporary sibling name used to do a case-only rename in two steps. */
export function caseRenameTempPath(from: VaultPath): VaultPath {
	const rand = Math.random().toString(36).slice(2, 10);
	return `${from}.dosya-tmp-${rand}`;
}

/** Runs `doRename` once, or twice via a temporary name for a case-only rename. */
export async function renameWithCaseSafety(
	from: VaultPath,
	to: VaultPath,
	doRename: (from: VaultPath, to: VaultPath) => Promise<void>,
): Promise<void> {
	if (!isCaseOnlyRename(from, to)) {
		await doRename(from, to);
		return;
	}
	const tmp = caseRenameTempPath(from);
	await doRename(from, tmp);
	try {
		await doRename(tmp, to);
	} catch (err) {
		try {
			await doRename(tmp, from);
		} catch {
			// best effort: the original error is the one worth reporting
		}
		throw err;
	}
}

/**
 * Lists the vault and hashes the entries that need it:
 * - a base exists, size is unchanged and mtime changed (Task 2's rule);
 * - a base exists, the size differs from it, and the remote entry at the same path has a known
 *   hash and the local size: after a run stopped before its bases were saved (an app kill, a
 *   cancelled run), the file may already hold the remote bytes, and only a hash can link it
 *   instead of making a conflict copy of identical content;
 * - no base, but the remote has an entry at the same path (or the same path
 *   under toLowerCase()) with a known hash and equal size, so a first sync
 *   of an existing vault can tell identical files from real conflicts.
 * - no base, but its size matches a based file gone from the vault (a move without an event).
 * A path with a name dosya cannot store (any segment; see isStorableName) is left out and
 * reported through `onUnstorable`: it is never uploaded, and never read as deleted.
 * Files are read one at a time.
 */
export async function scanLocal(
	vault: LocalVault,
	base: Map<VaultPath, BaseEntry>,
	isExcluded: (p: VaultPath) => boolean,
	remote?: Map<VaultPath, RemoteEntry>,
	opts: { onUnstorable?: (p: VaultPath) => void; skipDir?: (dir: VaultPath) => boolean } = {},
): Promise<Map<VaultPath, LocalEntry>> {
	const out = new Map<VaultPath, LocalEntry>();
	let remoteLower: Map<string, RemoteEntry> | undefined;
	if (remote) {
		remoteLower = new Map();
		for (const r of remote.values()) {
			const k = r.path.toLowerCase();
			if (!remoteLower.has(k)) remoteLower.set(k, r);
		}
	}
	const listed: { entry: LocalEntry; needHash: boolean }[] = [];
	for (const f of await vault.list(opts.skipDir ? { skipDir: opts.skipDir } : undefined)) {
		if (isExcluded(f.path)) continue;
		if (!f.path.split("/").every(isStorableName)) {
			opts.onUnstorable?.(f.path);
			continue;
		}
		const entry: LocalEntry = { path: f.path, size: f.size, mtime: f.mtime };
		const b = base.get(f.path);
		let needHash = false;
		if (b) {
			if (b.size === f.size) needHash = b.localMtime !== f.mtime;
			else {
				const r = remote?.get(f.path);
				needHash = !!r && r.hash !== null && r.size === f.size;
			}
		} else if (remote) {
			const r = remote.get(f.path) ?? remoteLower?.get(f.path.toLowerCase());
			needHash = !!r && r.hash !== null && r.size === f.size;
		}
		listed.push({ entry, needHash });
	}
	// Sizes of based files gone from the vault: an unbased file of that size may be the same
	// file moved without an event, which only a hash can tell (the planner's rename match).
	const present = new Set(listed.map((x) => x.entry.path));
	const goneSizes = new Set<number>();
	for (const b of base.values()) if (b.hash !== null && !present.has(b.path)) goneSizes.add(b.size);
	for (const { entry, needHash } of listed) {
		const moved = !base.has(entry.path) && goneSizes.has(entry.size);
		if (needHash || moved) entry.hash = await sha256Hex(await vault.read(entry.path));
		out.set(entry.path, entry);
	}
	return out;
}
