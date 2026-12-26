// Pending vault renames (SyncState.pendingRenames) are hints, oldest first. Pure helpers.
import type { VaultPath } from "./types";

export type RenameHint = { from: VaultPath; to: VaultPath };

/**
 * The hints that can still apply: one is dropped when its `from` has no base, is not in the
 * vault, and no kept earlier hint leads to it (it was applied already, or is obsolete). A
 * hint whose `from` still has a base is always kept, and so are the later links of its chain.
 */
export function liveRenames(
	hints: readonly RenameHint[],
	hasBase: (p: VaultPath) => boolean,
	hasLocal: (p: VaultPath) => boolean,
): RenameHint[] {
	const reached = new Set<VaultPath>();
	const out: RenameHint[] = [];
	for (const h of hints) {
		if (!hasBase(h.from) && !hasLocal(h.from) && !reached.has(h.from)) continue;
		out.push(h);
		reached.add(h.to);
	}
	return out;
}

/**
 * The hints an applied rename `from → to` used up: the links, in order, that lead from `from`
 * to `to`. None when no chain of hints joins them (a rename found by hash, say).
 */
export function appliedEntries(hints: readonly RenameHint[], from: VaultPath, to: VaultPath): RenameHint[] {
	const used: RenameHint[] = [];
	let cur = from;
	for (const h of hints) {
		if (cur === to) break;
		if (h.from !== cur) continue;
		used.push(h);
		cur = h.to;
	}
	return cur === to && used.length > 0 ? used : [];
}

/** Removes one entry equal to each of `gone` from `list`, in place. */
export function removeHints(list: RenameHint[], gone: readonly RenameHint[]): void {
	for (const g of gone) {
		const i = list.findIndex((x) => x.from === g.from && x.to === g.to);
		if (i >= 0) list.splice(i, 1);
	}
}
