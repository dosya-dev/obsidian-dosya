// The three-way sync planner (spec 5.2). Pure: no I/O, no `obsidian` import.
// Every rule below errs on the side of keeping data: an unknown hash is never
// "same content", an edit beats a delete, and a missing remote listing is never a delete.
import type { Action, BaseEntry, LocalEntry, PlanInput, PlanResult, RemoteEntry, VaultPath } from "./types";

const KIND_ORDER: Action["kind"][] = [
	"renameRemote",
	"renameLocal",
	"upload",
	"download",
	"conflict",
	"linkBase",
	"dropBase",
	"deleteRemote",
	"trashLocal",
	"skip",
];

/** True when a sync deleting `deleteCount` of `baseCount` synced files must ask first. */
export function deleteThreshold(baseCount: number, deleteCount: number): boolean {
	return deleteCount > 20 || deleteCount > baseCount * 0.1;
}

function localChanged(l: LocalEntry, b: BaseEntry | undefined): boolean {
	if (!b) return true;
	if (l.size !== b.size) return true;
	return l.mtime !== b.localMtime && l.hash !== b.hash;
}

/** Same content only when both hashes are known and equal. */
function sameContent(l: LocalEntry, r: RemoteEntry): boolean {
	return l.hash !== undefined && r.hash !== null && l.hash === r.hash;
}

function bothChanged(path: VaultPath, l: LocalEntry, r: RemoteEntry): Action {
	return sameContent(l, r)
		? { kind: "linkBase", path, fileId: r.fileId, version: r.version, hash: r.hash, size: r.size }
		: { kind: "conflict", path, fileId: r.fileId, remoteVersion: r.version };
}

const sortPath = (a: Action): string => ("path" in a ? a.path : a.from);

export function plan(input: PlanInput): PlanResult {
	const { local, base, firstSync, remoteTruncated } = input;
	const out: Action[] = [];
	const lower = (p: VaultPath) => p.toLowerCase();

	// Paths fully decided by an earlier pass; later passes skip them.
	const done = new Set<VaultPath>();

	// 1. Case clash: of remote paths equal under toLowerCase(), keep the one in the
	// base (else the lexically first) and skip the rest. A skip is the only action
	// for a skipped path: it is never read as a remote delete or an unchecked upload.
	const remote = new Map<VaultPath, RemoteEntry>();
	const skipped = new Set<VaultPath>();
	const byLower = new Map<string, VaultPath[]>();
	for (const p of input.remote.keys()) byLower.set(lower(p), [...(byLower.get(lower(p)) ?? []), p]);
	for (const group of byLower.values()) {
		group.sort();
		// Keep the based variant; else the one spelled like an existing local file (so
		// a download never lands on a local case-variant); else the lexically first,
		// which pass 3b pairs with any local case-variant.
		const keep = group.find((p) => base.has(p)) ?? group.find((p) => local.has(p)) ?? group[0];
		for (const p of group) {
			if (p === keep) remote.set(p, input.remote.get(p)!);
			else {
				out.push({ kind: "skip", path: p, reason: "case-clash" });
				skipped.add(p);
				done.add(p);
			}
		}
	}
	// 1b. Held paths (see PlanInput.held): only a local edit of a based file goes up, checked
	// against the base version; nothing else ever happens to them in this run.
	for (const p of input.held ?? []) {
		if (done.has(p)) continue;
		const b = base.get(p);
		const l = local.get(p);
		if (b && l && localChanged(l, b)) out.push({ kind: "upload", path: p, fileId: b.fileId, expectedVersion: b.version });
		done.add(p);
	}
	// Built from the unfiltered listing so a renamed file is found even at a skipped path.
	const remoteById = new Map<string, RemoteEntry>();
	for (const r of input.remote.values()) remoteById.set(r.fileId, r);

	// 2. Local renames. Collapse chains (A→B, B→C ⇒ A→C), drop no-op chains (A→B→A).
	const chains: { from: VaultPath; to: VaultPath }[] = [];
	const links = new Map<{ from: VaultPath; to: VaultPath }, VaultPath[]>();
	for (const { from, to } of input.localRenames) {
		const c = chains.find((x) => x.to === from);
		if (c) {
			c.to = to;
			links.get(c)!.push(to);
		} else {
			const n = { from, to };
			chains.push(n);
			links.set(n, [from, to]);
		}
	}
	// A stale head (A→B already applied, so the base is at B) must not swallow the later
	// B→C: start such a chain at its first path that has a base.
	for (const c of chains) {
		if (base.has(c.from)) continue;
		const at = links.get(c)!.slice(1, -1).find((p) => base.has(p));
		if (at !== undefined) c.from = at;
	}
	// A case-only rename made outside Obsidian: a based path is gone locally and an
	// unbased local path differs from it only by case. Treat it as a rename.
	const baseByLower = new Map<string, VaultPath>();
	for (const p of base.keys()) baseByLower.set(lower(p), p);
	for (const p of local.keys()) {
		const from = baseByLower.get(lower(p));
		if (base.has(p) || !from || from === p || local.has(from)) continue;
		if (chains.some((c) => c.from === from || c.to === p)) continue;
		chains.push({ from, to: p });
	}
	// A rename whose event never reached us (made outside Obsidian, or the app was killed
	// before the queue was saved): a based path is gone locally and exactly one unbased local
	// file has its size and hash, with nothing on dosya at the new path. Treat it as a rename,
	// so the file keeps its id, history and share links. Ambiguous matches stay delete + upload.
	const sig = (size: number, hash: string) => `${size}:${hash}`;
	const gone = new Map<string, VaultPath[]>();
	for (const b of base.values()) {
		if (b.hash === null || local.has(b.path) || done.has(b.path) || chains.some((c) => c.from === b.path)) continue;
		const k = sig(b.size, b.hash);
		gone.set(k, [...(gone.get(k) ?? []), b.path]);
	}
	if (gone.size > 0) {
		const fresh = new Map<string, VaultPath[]>();
		for (const l of local.values()) {
			if (l.hash === undefined || base.has(l.path) || done.has(l.path) || input.remote.has(l.path)) continue;
			if (chains.some((c) => c.to === l.path)) continue;
			const k = sig(l.size, l.hash);
			fresh.set(k, [...(fresh.get(k) ?? []), l.path]);
		}
		for (const [k, froms] of gone) {
			const tos = fresh.get(k);
			if (froms.length === 1 && tos?.length === 1) chains.push({ from: froms[0], to: tos[0] });
		}
	}
	const live = chains.filter((c) => c.from !== c.to);
	const starts = new Set(live.map((c) => c.from));
	const ends = new Set(live.map((c) => c.to));
	for (const c of live) {
		if (!starts.has(c.to) && !ends.has(c.from)) continue;
		// Renames that depend on each other (a swap A↔B, a shift B→C + A→B): renaming
		// in order is not safe, so upload each occupied path against its own base
		// (a 409 turns a real conflict into a conflict later). No deletes for occupied paths.
		for (const p of [c.from, c.to]) {
			if (done.has(p) || !local.has(p)) continue;
			const b = base.get(p);
			const r = remote.get(p);
			// An unbased path already holding a remote file is never an unchecked create.
			if (!b && r) out.push(bothChanged(p, local.get(p)!, r));
			else out.push({ kind: "upload", path: p, fileId: b?.fileId ?? null, expectedVersion: b?.version ?? null });
			done.add(p);
		}
	}
	for (const { from, to } of live) {
		if (starts.has(to) || ends.has(from)) continue;
		const b = base.get(from);
		const lt = local.get(to);
		if (!b || !lt || local.has(from) || done.has(from) || done.has(to)) {
			// A rename touching a case-clash skip: leave both paths alone.
			if (skipped.has(from) || skipped.has(to)) done.add(from).add(to);
			continue;
		}
		const atTo = input.remote.get(to);
		if (atTo && atTo.fileId !== b.fileId) {
			// Never rename over a different remote file: keep both at the target.
			// `from` is left to the per-path pass.
			out.push({ kind: "conflict", path: to, fileId: atTo.fileId, remoteVersion: atTo.version });
			done.add(to);
			continue;
		}
		const r = remoteById.get(b.fileId);
		if (!r && !remoteTruncated) {
			// Remote deleted it meanwhile: the local file wins as a new upload.
			out.push({ kind: "upload", path: to, fileId: null, expectedVersion: null });
			out.push({ kind: "dropBase", path: from });
			done.add(from).add(to);
			continue;
		}
		out.push({ kind: "renameRemote", from, to, fileId: b.fileId });
		const lChanged = localChanged(lt, b);
		const rChanged = r !== undefined && r.version !== b.version;
		if (lChanged && !rChanged) out.push({ kind: "upload", path: to, fileId: b.fileId, expectedVersion: b.version });
		else if (!lChanged && rChanged) out.push({ kind: "download", path: to, fileId: r.fileId, version: r.version });
		else if (lChanged && rChanged) out.push(bothChanged(to, lt, r));
		done.add(from).add(to);
		if (r) done.add(r.path);
	}

	// 3. Remote renames: the base's file id now lives at another remote path, the local
	// file is unchanged at the old path and nothing occupies the new one.
	for (const b of base.values()) {
		if (done.has(b.path)) continue;
		const r = remoteById.get(b.fileId);
		if (!r || r.path === b.path || done.has(r.path)) continue;
		const l = local.get(b.path);
		if (!l || localChanged(l, b)) continue;
		if (remote.has(b.path) || local.has(r.path) || base.has(r.path)) continue;
		out.push({ kind: "renameLocal", from: b.path, to: r.path });
		if (r.version !== b.version) out.push({ kind: "download", path: r.path, fileId: r.fileId, version: r.version });
		done.add(b.path).add(r.path);
	}

	// 3b. Unbased local and remote paths that differ only by case are one file on a
	// case-insensitive disk: pair them at the local path (link or conflict), never
	// upload one and download the other.
	const unbasedRemoteByLower = new Map<string, RemoteEntry>();
	for (const r of remote.values()) {
		if (!done.has(r.path) && !base.has(r.path) && !local.has(r.path)) unbasedRemoteByLower.set(lower(r.path), r);
	}
	for (const l of local.values()) {
		if (done.has(l.path) || base.has(l.path) || remote.has(l.path)) continue;
		const r = unbasedRemoteByLower.get(lower(l.path));
		if (!r || done.has(r.path)) continue;
		out.push(bothChanged(l.path, l, r));
		done.add(l.path).add(r.path);
	}

	// 4. Per-path three-way decision.
	const paths = new Set<VaultPath>([...local.keys(), ...remote.keys(), ...base.keys()]);
	for (const path of paths) {
		if (done.has(path)) continue;
		const l = local.get(path);
		const r = remote.get(path);
		const b = base.get(path);

		if (!b) {
			if (l && r) out.push(bothChanged(path, l, r));
			else if (l) out.push({ kind: "upload", path, fileId: null, expectedVersion: null });
			else if (r) out.push({ kind: "download", path, fileId: r.fileId, version: r.version });
			continue;
		}

		// A base path absent from a truncated listing is unknown, not deleted. A local
		// edit still uploads against the base version (a 409 becomes a conflict later);
		// a local delete waits for a full listing.
		if (!r && remoteTruncated) {
			if (l && localChanged(l, b)) out.push({ kind: "upload", path, fileId: b.fileId, expectedVersion: b.version });
			continue;
		}

		if (!l && !r) {
			out.push({ kind: "dropBase", path });
			continue;
		}
		if (!l && r) {
			const rChanged = r.fileId !== b.fileId || r.version !== b.version;
			if (rChanged || firstSync) out.push({ kind: "download", path, fileId: r.fileId, version: r.version });
			else out.push({ kind: "deleteRemote", path, fileId: b.fileId });
			continue;
		}
		const lChanged = localChanged(l!, b);
		if (!r) {
			if (lChanged || firstSync) out.push({ kind: "upload", path, fileId: null, expectedVersion: null });
			else out.push({ kind: "trashLocal", path });
			continue;
		}
		// A different file id at the same path means the remote file was replaced: count it
		// as changed (stricter than version-only), since the base version belongs to another file.
		const rChanged = r.fileId !== b.fileId || r.version !== b.version;
		if (lChanged && rChanged) out.push(bothChanged(path, l!, r));
		else if (lChanged) out.push({ kind: "upload", path, fileId: b.fileId, expectedVersion: b.version });
		else if (rChanged) out.push({ kind: "download", path, fileId: r.fileId, version: r.version });
	}

	out.sort((a, b) => {
		const k = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
		if (k !== 0) return k;
		const pa = sortPath(a);
		const pb = sortPath(b);
		return pa < pb ? -1 : pa > pb ? 1 : 0;
	});

	const deleteCount = out.filter((a) => a.kind === "deleteRemote" || a.kind === "trashLocal").length;
	return { actions: out, deleteCount, needsDeleteConfirmation: deleteThreshold(base.size, deleteCount) };
}
