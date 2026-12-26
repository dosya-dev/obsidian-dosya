import { normalizePath } from "obsidian";
import { removeHints } from "../sync/rename-hints";
import type { StateStore } from "../sync/state";
import type { VaultPath } from "../sync/types";

export type Rename = { from: VaultPath; to: VaultPath };

const vaultPath = (p: string): VaultPath => normalizePath(p).normalize("NFC");

/** Past this many unapplied renames the oldest go (the planner's hash match still finds them). */
export const MAX_PENDING_RENAMES = 1000;

/**
 * Renames seen in the vault since the last "ok" run. They live in the sync state
 * (`pendingRenames`), so an app killed mid-sync (mobile) still applies them as moves on the
 * next run; before any state exists they wait in memory. A run takes a snapshot. The engine
 * drops a rename as soon as it is applied (and hints that can no longer apply); what is left
 * of the snapshot is dropped only after a run finished "ok".
 */
export class RenameQueue {
	private memory: Rename[] = [];

	constructor(private readonly store?: StateStore) {}

	/** The list renames go to now: the state's when there is one (memory moved into it first). */
	private list(): Rename[] {
		const st = this.store?.current();
		if (!st) return this.memory;
		if (this.memory.length > 0) {
			const moved = this.memory;
			this.memory = [];
			this.store!.update((s) => {
				for (const r of moved) if (!s.pendingRenames.some((x) => x.from === r.from && x.to === r.to)) s.pendingRenames.push(r);
			});
		}
		return st.pendingRenames;
	}

	private change(fn: (items: Rename[]) => void): void {
		const items = this.list();
		if (this.store?.current()) this.store.update(() => fn(items));
		else fn(items);
	}

	add(oldPath: string, newPath: string): void {
		const r = { from: vaultPath(oldPath), to: vaultPath(newPath) };
		if (!r.from || !r.to || r.from === r.to) return;
		// Obsidian can report a folder's children itself as well as our expansion of the folder.
		if (this.list().some((x) => x.from === r.from && x.to === r.to)) return;
		this.change((items) => {
			items.push(r);
			if (items.length > MAX_PENDING_RENAMES) items.splice(0, items.length - MAX_PENDING_RENAMES);
		});
	}

	/** A folder rename: one entry per file under it, mapped back to its old path. */
	addFolder(oldPath: string, newPath: string, filePathsNow: string[]): void {
		const to = vaultPath(newPath);
		const from = vaultPath(oldPath);
		for (const f of filePathsNow) {
			const p = vaultPath(f);
			if (p.startsWith(`${to}/`)) this.add(from + p.slice(to.length), p);
		}
	}

	snapshot(): Rename[] {
		return this.list().map((r) => ({ ...r }));
	}

	/**
	 * Drop the entries a finished "ok" run was handed, by value: never by position, since the
	 * cap may have trimmed the head while the run was going.
	 */
	commit(consumed: readonly Rename[]): void {
		if (consumed.length > 0) this.change((items) => removeHints(items, consumed));
	}

	get size(): number {
		return this.list().length;
	}
}
