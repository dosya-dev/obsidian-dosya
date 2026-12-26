// Step 6: folders left empty by this run's deletes, or by files this run renamed out of them. A folder is removed only when it is
// empty on both sides: no local file under it (fresh listing, excluded files included), no
// remote file under it (picture + excluded/unstorable entries) and a fresh listing of that
// folder on dosya comes back empty. Local folders are removed non-recursively, and only
// where this run trashed a file (so we know the folder exists). When in doubt, it stays.
import { ancestors, errMessage, log, type ExecContext } from "./exec-context";
import { recordToMap } from "./records";
import type { VaultPath } from "./types";

const depth = (p: VaultPath) => p.split("/").length;

async function remoteFolderIsEmpty(ctx: ExecContext, id: string, removed: Set<string>): Promise<boolean> {
	const snap = await ctx.api.snapshot(ctx.workspaceId, id);
	if (snap.truncated || snap.withheldFolderIds.length > 0 || snap.files.length > 0) return false;
	return !snap.folders.some((f) => f.id !== id && !removed.has(f.id));
}

export async function removeEmptyFolders(
	ctx: ExecContext,
	trashedLocal: VaultPath[],
	deletedRemote: VaultPath[],
	renames: { renamedHere?: VaultPath[]; renamedLocally?: VaultPath[] } = {},
): Promise<void> {
	const here = renames.renamedHere ?? [];
	const locally = renames.renamedLocally ?? [];
	if (trashedLocal.length === 0 && deletedRemote.length === 0 && here.length === 0 && locally.length === 0) return;
	// Folders we know exist locally: a trashed file's, or one this run renamed a file out of.
	const localKnown = new Set([...trashedLocal, ...locally].flatMap(ancestors));
	// A folder the user renamed here is usually gone already; if it is still there and empty, it goes too.
	const localMaybe = new Set(here.flatMap(ancestors));
	const candidates = [...new Set([...localKnown, ...localMaybe, ...deletedRemote.flatMap(ancestors)])].sort((a, b) => depth(b) - depth(a));
	if (candidates.length === 0) return;

	let localFiles: string[];
	try {
		localFiles = (await ctx.vault.list()).map((f) => f.path.toLowerCase());
	} catch (e) {
		log(ctx, "error", "", `left empty folders in place: ${errMessage(e)}`);
		return;
	}
	const remotePaths = [...ctx.remote.keys(), ...ctx.hiddenRemote].map((p) => p.toLowerCase());
	const rawFolders = [...recordToMap(ctx.state.current()?.remoteFolders ?? {}).values()];
	const removed = new Set<string>();

	for (const d of candidates) {
		const prefix = `${d.toLowerCase()}/`;
		if (localFiles.some((p) => p.startsWith(prefix)) || remotePaths.some((p) => p.startsWith(prefix))) continue;
		try {
			const id = ctx.folders.ids.get(d);
			if (id !== undefined) {
				if (rawFolders.some((f) => f.parent_id === id && !removed.has(f.id))) continue;
				if (!(await remoteFolderIsEmpty(ctx, id, removed))) continue;
				// if_empty: the server refuses when something landed in it meanwhile; then it stays.
				if (!(await ctx.api.deleteFolder(id))) continue;
				removed.add(id);
				ctx.folders.forget(d, id);
				log(ctx, "deleteRemote", d, "empty folder");
			}
			if (localKnown.has(d)) {
				await ctx.vault.rmdir(d);
				log(ctx, "trashLocal", d, "empty folder");
			} else if (localMaybe.has(d)) {
				try {
					await ctx.vault.rmdir(d);
					log(ctx, "trashLocal", d, "empty folder");
				} catch {
					// Not there (renamed away) or not empty: nothing to do.
				}
			}
		} catch (e) {
			log(ctx, "error", d, `left the empty folder in place: ${errMessage(e)}`);
		}
	}
}
