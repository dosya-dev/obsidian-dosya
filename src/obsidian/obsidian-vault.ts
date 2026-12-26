import { TFile, type App, type DataAdapter } from "obsidian";
import { DiskNames } from "../sync/disk-names";
import { PRUNED_ROOT_DIRS, renameWithCaseSafety, type LocalVault } from "../sync/local";
import type { VaultPath } from "../sync/types";

/**
 * LocalVault over Obsidian's vault adapter (works for hidden folders such as the config dir).
 * Paths are NFC; a name stored on disk in another form (NFD on ext4, say) is reached through
 * `names`, filled by `list` (see DiskNames).
 */
export class ObsidianVault implements LocalVault {
	private readonly adapter: DataAdapter;
	readonly names = new DiskNames();
	constructor(private readonly app: App) {
		this.adapter = app.vault.adapter;
	}

	async list(opts: { skipDir?: (dir: VaultPath) => boolean } = {}): Promise<{ path: VaultPath; size: number; mtime: number }[]> {
		const out: { path: VaultPath; size: number; mtime: number }[] = [];
		this.names.clear();
		const walk = async (dir: string): Promise<void> => {
			const listing = await this.adapter.list(dir);
			for (const f of listing.files) {
				const st = await this.adapter.stat(f);
				if (st && st.type === "file") out.push({ path: this.names.record(f), size: st.size, mtime: st.mtime });
			}
			for (const d of listing.folders) {
				// Excluded subtrees (the settings folder when it is not synced) are never stat'ed.
				if (PRUNED_ROOT_DIRS.has(d) || opts.skipDir?.(d.normalize("NFC"))) continue;
				this.names.record(d);
				await walk(d);
			}
		};
		await walk("");
		return out;
	}

	read(p: VaultPath): Promise<ArrayBuffer> {
		return this.adapter.readBinary(this.names.resolve(p));
	}

	async write(p: VaultPath, data: ArrayBuffer): Promise<{ size: number; mtime: number }> {
		const slash = p.lastIndexOf("/");
		if (slash > 0) await this.mkdirp(p.slice(0, slash));
		const onDisk = this.names.resolve(p);
		await this.adapter.writeBinary(onDisk, data);
		this.names.set(p, onDisk);
		const st = await this.adapter.stat(onDisk);
		return { size: st?.size ?? data.byteLength, mtime: st?.mtime ?? Date.now() };
	}

	async rename(from: VaultPath, to: VaultPath): Promise<void> {
		await renameWithCaseSafety(from, to, async (a, b) => {
			const slash = b.lastIndexOf("/");
			if (slash > 0) await this.mkdirp(b.slice(0, slash));
			const src = this.names.resolve(a);
			const dest = this.names.resolve(b);
			const f = this.app.vault.getAbstractFileByPath(src);
			// vault.rename, not fileManager.renameFile: the device where the user renamed the note
			// already rewrote the links, and those edits sync as ordinary changes. Rewriting them
			// again on every device that applies the rename would upload the same edits from each.
			if (f instanceof TFile) await this.app.vault.rename(f, dest);
			else await this.adapter.rename(src, dest);
			this.names.moved(a, b, dest);
		});
	}

	/**
	 * Never deletes permanently. `fileManager.trashFile` follows the user's "Deleted files"
	 * setting, which can be "permanently delete"; we use the system trash only when that
	 * setting says so, and the vault's `.trash` folder for "local", "none" or anything unknown.
	 */
	async trash(p: VaultPath): Promise<void> {
		const onDisk = this.names.resolve(p);
		const f = this.app.vault.getAbstractFileByPath(onDisk);
		if (f instanceof TFile) await this.app.vault.trash(f, this.useSystemTrash());
		else await this.adapter.trashLocal(onDisk);
		this.names.forget(p);
	}

	private useSystemTrash(): boolean {
		// `getConfig` exists at runtime but is not in the public typings.
		const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
		try {
			return vault.getConfig?.("trashOption") === "system";
		} catch {
			return false;
		}
	}

	async rmdir(dir: VaultPath): Promise<void> {
		// Non-recursive: the adapter refuses a folder that is not empty.
		await this.adapter.rmdir(this.names.resolve(dir), false);
		this.names.forget(dir);
	}

	async mkdirp(dir: VaultPath): Promise<void> {
		let cur = "";
		for (const seg of dir.split("/").filter(Boolean)) {
			cur = cur ? `${cur}/${seg}` : seg;
			const onDisk = this.names.resolve(cur);
			if (!(await this.adapter.exists(onDisk))) await this.adapter.mkdir(onDisk);
		}
	}
}
