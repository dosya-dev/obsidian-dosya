import type { SnapshotFile, SnapshotFolder } from "../api/types";
import { isStorableName } from "./paths";
import type { RemoteEntry, VaultPath } from "./types";

export interface RemoteIndex {
	entries: Map<VaultPath, RemoteEntry>;
	skipped: { path: string; reason: "invalid-name" | "duplicate"; fileId?: string }[];
	folderIds: Map<VaultPath, string>;
}

interface Node {
	path: string;
	bad: boolean;
	dup: boolean;
	excluded: boolean;
}

/**
 * Turn a snapshot of the root's subtree into vault-relative entries.
 * Only folders reachable from the root are used, so orphans and parent cycles are ignored.
 * Files under excluded top-level folders are ignored; names a device cannot store (own or any
 * ancestor's) go to `skipped` as "invalid-name". When two rows resolve to one path the smallest id
 * wins and the rest (a losing folder takes its whole subtree) go to `skipped` as "duplicate".
 */
export function buildRemoteIndex(
	rootFolderId: string,
	folders: SnapshotFolder[],
	files: SnapshotFile[],
	excludeTopLevel: string[],
): RemoteIndex {
	const excludedNames = new Set(excludeTopLevel.map((n) => n.normalize("NFC")));
	const children = new Map<string, SnapshotFolder[]>();
	for (const f of folders) {
		if (f.parent_id === null) continue;
		const list = children.get(f.parent_id);
		if (list) list.push(f);
		else children.set(f.parent_id, [f]);
	}

	const nodes = new Map<string, Node>([[rootFolderId, { path: "", bad: false, dup: false, excluded: false }]]);
	const queue = [rootFolderId];
	while (queue.length > 0) {
		const parentId = queue.shift()!;
		const parent = nodes.get(parentId)!;
		const kids = (children.get(parentId) ?? []).slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
		const seenNames = new Set<string>();
		for (const kid of kids) {
			if (nodes.has(kid.id)) continue;
			const name = kid.name.normalize("NFC");
			const dupName = seenNames.has(name);
			seenNames.add(name);
			nodes.set(kid.id, {
				path: parent.path === "" ? name : `${parent.path}/${name}`,
				bad: parent.bad || !isStorableName(name),
				dup: parent.dup || dupName,
				excluded: parent.excluded || (parentId === rootFolderId && excludedNames.has(name)),
			});
			queue.push(kid.id);
		}
	}

	const entries = new Map<VaultPath, RemoteEntry>();
	const skipped: RemoteIndex["skipped"] = [];
	const folderIds = new Map<VaultPath, string>();
	for (const [id, n] of nodes) {
		if (n.excluded) continue;
		if (n.path === "" || !(n.bad || n.dup)) folderIds.set(n.path, id);
	}

	const sorted = files.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	for (const file of sorted) {
		const parent = file.folder_id === null ? undefined : nodes.get(file.folder_id);
		if (!parent || parent.excluded) continue;
		const name = file.name.normalize("NFC");
		const path = parent.path === "" ? name : `${parent.path}/${name}`;
		if (parent.bad || !isStorableName(name)) {
			skipped.push({ path, reason: "invalid-name", fileId: file.id });
			continue;
		}
		if (parent.dup || entries.has(path)) {
			skipped.push({ path, reason: "duplicate", fileId: file.id });
			continue;
		}
		entries.set(path, {
			path,
			fileId: file.id,
			version: file.current_version,
			size: file.size_bytes,
			hash: file.hash_pending || !file.content_hash ? null : file.content_hash,
			updatedAt: file.updated_at,
		});
	}
	return { entries, skipped, folderIds };
}
