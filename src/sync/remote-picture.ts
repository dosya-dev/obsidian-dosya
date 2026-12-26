// The remote side of one run: a delta poll applied onto the last full picture in state,
// or a full snapshot (first sync, a truncated delta, or the last full one is 24 h old).
import type { SnapshotFile, SnapshotFolder } from "../api/types";
import { baseName, parentOf, type SyncApi } from "./exec-context";
import { mapToRecord, recordToMap } from "./records";
import { buildRemoteIndex } from "./remote-index";
import type { StateStore, SyncState } from "./state";
import type { RemoteEntry, VaultPath } from "./types";

/** On dosya only; never part of vault sync. */
export const OFFLOAD_FOLDER = "_attachments-offloaded";
export const FULL_SNAPSHOT_EVERY_S = 24 * 3600;

export interface RemotePicture {
	/** Indexed entries, before the vault excluder. */
	entries: Map<VaultPath, RemoteEntry>;
	skipped: { path: string; reason: "invalid-name" | "duplicate"; fileId?: string }[];
	folderIds: Map<VaultPath, string>;
	full: boolean;
	/** Plan without remote-deleted inference: the listing is partial or has withheld subtrees. */
	incomplete: boolean;
	serverTime: number;
	serverTimeFromClient: boolean;
}

/** Rebuild the snapshot rows behind the cached picture and apply a delta. Null when a cached entry cannot be placed. */
function mergeDelta(
	st: SyncState,
	delta: { files: SnapshotFile[]; folders: SnapshotFolder[]; deleted?: { files: string[]; folders: string[] }; withheldFolderIds: string[] },
) {
	const cached = recordToMap(st.remoteFolders);
	const oldIds = buildRemoteIndex(st.rootFolderId, [...cached.values()], [], [OFFLOAD_FOLDER]).folderIds;
	const files = new Map<string, SnapshotFile>();
	for (const r of recordToMap(st.remoteCache).values()) {
		const folderId = oldIds.get(parentOf(r.path));
		if (folderId === undefined) return null;
		files.set(r.fileId, {
			id: r.fileId,
			name: baseName(r.path),
			folder_id: folderId,
			size_bytes: r.size,
			current_version: r.version,
			updated_at: r.updatedAt,
			content_hash: r.hash,
			hash_pending: r.hash === null,
		});
	}
	// Without folders_delta the delta carries the root's full folder list: it replaces the
	// cached rows, so a folder moved out of the vault leaves the picture (and its files with
	// it). Withheld (locked) subtrees are left out of that list but are not gone: keep their
	// cached rows.
	const withheld = new Set(delta.withheldFolderIds);
	const inWithheld = (id: string): boolean => {
		const seen = new Set<string>();
		for (let cur = cached.get(id); cur && !seen.has(cur.id); cur = cur.parent_id === null ? undefined : cached.get(cur.parent_id)) {
			if (withheld.has(cur.id)) return true;
			seen.add(cur.id);
		}
		return false;
	};
	const folders = new Map<string, SnapshotFolder>();
	for (const [id, f] of cached) if (inWithheld(id)) folders.set(id, f);
	for (const f of delta.folders) folders.set(f.id, f);
	for (const id of delta.deleted?.folders ?? []) folders.delete(id);
	for (const f of Object.values(st.remoteSkipped ?? {})) files.set(f.id, f);
	for (const f of delta.files) files.set(f.id, f);
	for (const id of delta.deleted?.files ?? []) files.delete(id);
	return { folders: [...folders.values()], files: [...files.values()] };
}

export async function loadRemote(api: SyncApi, state: StateStore, nowSec: number): Promise<RemotePicture> {
	const st = state.current();
	if (!st) throw new Error("No sync state loaded");
	const { workspaceId, rootFolderId } = st;
	let full = st.watermark === null || st.lastFullAt === null || nowSec - st.lastFullAt > FULL_SNAPSHOT_EVERY_S;
	let rows: { folders: SnapshotFolder[]; files: SnapshotFile[] } | null = null;
	let snap = null;
	if (!full) {
		snap = await api.snapshot(workspaceId, rootFolderId, { since: st.watermark! });
		rows = snap.truncated ? null : mergeDelta(st, snap);
		full = rows === null;
	}
	if (full) {
		snap = await api.snapshot(workspaceId, rootFolderId, {});
		rows = { folders: snap.folders, files: snap.files };
	}
	const index = buildRemoteIndex(rootFolderId, rows!.folders, rows!.files, [OFFLOAD_FOLDER]);
	state.update((s) => {
		s.remoteCache = mapToRecord(index.entries);
		s.remoteFolders = mapToRecord(new Map(rows!.folders.map((f) => [f.id, f])));
		const skippedIds = new Set(index.skipped.flatMap((x) => (x.fileId ? [x.fileId] : [])));
		s.remoteSkipped = mapToRecord(new Map(rows!.files.filter((f) => skippedIds.has(f.id)).map((f) => [f.id, f])));
		if (full) s.lastFullAt = nowSec;
	});
	return {
		entries: index.entries,
		skipped: index.skipped,
		folderIds: index.folderIds,
		full,
		incomplete: snap!.truncated || snap!.withheldFolderIds.length > 0,
		serverTime: snap!.serverTime,
		serverTimeFromClient: snap!.serverTimeFromClient === true,
	};
}
