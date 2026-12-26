import { normalizePath } from "./paths";
import type { VaultPath } from "./types";

/**
 * Vault paths are NFC, but a disk can hold a name in another form: macOS and iOS hand back
 * NFD names, and ext4 (Linux, Android) stores whatever bytes the name was created with and
 * finds a file only by those bytes. This remembers the on-disk spelling of every file and
 * folder whose name is not NFC, as seen by the last listing, so the vault can reach them by
 * their NFC path. Everything else (and every new name) is used as-is, which writes new files
 * with NFC names.
 */
export class DiskNames {
	/** NFC path → on-disk path, only where they differ. */
	private readonly raw = new Map<VaultPath, string>();

	/** Start a fresh listing. */
	clear(): void {
		this.raw.clear();
	}

	/** Record an entry seen on disk; returns its NFC path. */
	record(onDisk: string): VaultPath {
		const p = normalizePath(onDisk);
		if (p !== onDisk) this.raw.set(p, onDisk);
		else this.raw.delete(p);
		return p;
	}

	/** The on-disk path for `p`: its recorded spelling, else its deepest recorded folder plus the rest as given. */
	resolve(p: VaultPath): string {
		const exact = this.raw.get(p);
		if (exact !== undefined) return exact;
		if (this.raw.size === 0) return p;
		for (let i = p.lastIndexOf("/"); i > 0; i = p.lastIndexOf("/", i - 1)) {
			const dir = this.raw.get(p.slice(0, i));
			if (dir !== undefined) return dir + p.slice(i);
		}
		return p;
	}

	/** `p` is now on disk as `onDisk` (a new file, or a rename's target). */
	set(p: VaultPath, onDisk: string): void {
		if (p !== onDisk) this.raw.set(p, onDisk);
		else this.raw.delete(p);
	}

	/** `p` (and, for a folder, everything under it) is gone from disk. */
	forget(p: VaultPath): void {
		this.raw.delete(p);
		const prefix = `${p}/`;
		for (const k of [...this.raw.keys()]) if (k.startsWith(prefix)) this.raw.delete(k);
	}

	/** `from` was renamed to `to`, which is on disk as `onDiskTo`; entries under a renamed folder move with it. */
	moved(from: VaultPath, to: VaultPath, onDiskTo: string): void {
		const prefix = `${from}/`;
		const under: [string, string][] = [];
		for (const [k, v] of this.raw) if (k.startsWith(prefix)) under.push([k, v]);
		const oldRaw = this.resolve(from);
		this.forget(from);
		this.set(to, onDiskTo);
		for (const [k, v] of under) {
			const rest = v.startsWith(`${oldRaw}/`) ? v.slice(oldRaw.length) : `/${k.slice(prefix.length)}`;
			this.set(`${to}/${k.slice(prefix.length)}`, onDiskTo + rest);
		}
	}
}
