import { normalizePath } from "obsidian";
import { isCaseOnlyRename, type LocalVault } from "../sync/local";
import type { VaultPath } from "../sync/types";

/** How long after the engine touched a path its vault events are taken as the engine's own. */
export const SELF_WRITE_TTL_MS = 10_000;

const key = (p: string) => normalizePath(p).normalize("NFC");
const pairKey = (from: string, to: string) => `${key(from)}\u0000${key(to)}`;

/**
 * What the sync engine itself just changed in the vault. Obsidian reports those as vault events
 * like any edit; without this every download would schedule another sync, and a rename the
 * engine made would come back as a local rename.
 *
 * Edits (create/modify/delete) are matched by path. Renames are matched only by the exact
 * (from, to) pair the engine renamed: a user's rename is never dropped because the engine wrote
 * the same file a moment ago, since a lost rename becomes a delete plus a new upload (new file id,
 * no history, broken share links).
 */
export class SelfWrites {
	private paths = new Map<string, number>();
	private renames = new Map<string, number>();
	/** Case-only engine renames by source: they run through `<from>.dosya-tmp-<random>` (local.ts). */
	private caseRenames = new Map<string, { to: string; until: number }>();

	constructor(private readonly now: () => number = Date.now) {}

	mark(p: string): void {
		this.paths.set(key(p), this.now() + SELF_WRITE_TTL_MS);
	}

	markRename(from: string, to: string): void {
		this.renames.set(pairKey(from, to), this.now() + SELF_WRITE_TTL_MS);
	}

	/** A create/modify/delete event for `p` that the engine caused. */
	isSelf(p: string): boolean {
		return this.live(this.paths, key(p));
	}

	/** A rename event the engine caused: only the exact pair it renamed. */
	isSelfRename(from: string, to: string): boolean {
		if (this.live(this.renames, pairKey(from, to))) return true;
		const a = key(from);
		const b = key(to);
		const t = this.now();
		for (const [src, c] of this.caseRenames) {
			if (c.until < t) {
				this.caseRenames.delete(src);
				continue;
			}
			const tmp = `${src}.dosya-tmp-`;
			// from → tmp, then tmp → to (or tmp → from when the second step failed).
			if (a === src && b.startsWith(tmp) && !b.slice(tmp.length).includes("/")) return true;
			if (a.startsWith(tmp) && !a.slice(tmp.length).includes("/") && (b === c.to || b === src)) return true;
		}
		return false;
	}

	private live(m: Map<string, number>, k: string): boolean {
		const until = m.get(k);
		if (until === undefined) return false;
		if (until >= this.now()) return true;
		m.delete(k);
		return false;
	}

	/** `vault` with every change it makes marked. */
	wrap(vault: LocalVault): LocalVault {
		const markRename = (from: VaultPath, to: VaultPath) => {
			this.mark(from);
			this.mark(to);
			if (isCaseOnlyRename(from, to)) {
				// renameWithCaseSafety goes through a random temporary name (and back on failure).
				this.caseRenames.set(key(from), { to: key(to), until: this.now() + SELF_WRITE_TTL_MS });
			} else {
				this.markRename(from, to);
			}
		};
		return {
			list: () => vault.list(),
			read: (p) => vault.read(p),
			write: async (p: VaultPath, data) => {
				this.mark(p);
				try { return await vault.write(p, data); } finally { this.mark(p); }
			},
			rename: async (from, to) => {
				markRename(from, to);
				try { await vault.rename(from, to); } finally { markRename(from, to); }
			},
			trash: async (p) => {
				this.mark(p);
				try { await vault.trash(p); } finally { this.mark(p); }
			},
			mkdirp: async (dir) => {
				let cur = "";
				for (const seg of dir.split("/").filter(Boolean)) this.mark((cur = cur ? `${cur}/${seg}` : seg));
				await vault.mkdirp(dir);
			},
			rmdir: async (dir) => {
				this.mark(dir);
				await vault.rmdir(dir);
			},
		};
	}
}
