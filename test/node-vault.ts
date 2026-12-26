import { promises as fs } from "node:fs";
import * as path from "node:path";
import { DiskNames } from "../src/sync/disk-names";
import { PRUNED_ROOT_DIRS, renameWithCaseSafety, type LocalVault } from "../src/sync/local";
import type { VaultPath } from "../src/sync/types";

/**
 * fs-backed LocalVault rooted in a directory. `trash` moves to `<root>/.trash/<path>`.
 * Paths are NFC; names on disk in another form are reached through `names` (see DiskNames).
 */
export class NodeVault implements LocalVault {
	readonly names = new DiskNames();
	constructor(public root: string) {}
	private abs(p: VaultPath): string {
		return path.join(this.root, this.names.resolve(p));
	}
	async list(opts: { skipDir?: (dir: VaultPath) => boolean } = {}): Promise<{ path: VaultPath; size: number; mtime: number }[]> {
		const out: { path: VaultPath; size: number; mtime: number }[] = [];
		this.names.clear();
		const walk = async (dir: string): Promise<void> => {
			for (const e of await fs.readdir(path.join(this.root, dir), { withFileTypes: true })) {
				const rel = dir ? `${dir}/${e.name}` : e.name;
				if (e.isDirectory()) {
					if (!PRUNED_ROOT_DIRS.has(rel) && !opts.skipDir?.(rel.normalize("NFC"))) {
						this.names.record(rel);
						await walk(rel);
					}
				}
				else if (e.isFile()) {
					const st = await fs.stat(path.join(this.root, rel));
					out.push({ path: this.names.record(rel), size: st.size, mtime: Math.floor(st.mtimeMs) });
				}
			}
		};
		await walk("");
		return out;
	}
	async read(p: VaultPath): Promise<ArrayBuffer> {
		const b = await fs.readFile(this.abs(p));
		return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
	}
	async write(p: VaultPath, data: ArrayBuffer): Promise<{ size: number; mtime: number }> {
		const onDisk = this.names.resolve(p);
		const abs = path.join(this.root, onDisk);
		await fs.mkdir(path.dirname(abs), { recursive: true });
		await fs.writeFile(abs, new Uint8Array(data));
		this.names.set(p, onDisk);
		const st = await fs.stat(abs);
		return { size: st.size, mtime: Math.floor(st.mtimeMs) };
	}
	async rename(from: VaultPath, to: VaultPath): Promise<void> {
		await renameWithCaseSafety(from, to, async (a, b) => {
			const src = this.names.resolve(a);
			const dest = this.names.resolve(b);
			await fs.mkdir(path.dirname(path.join(this.root, dest)), { recursive: true });
			await fs.rename(path.join(this.root, src), path.join(this.root, dest));
			this.names.moved(a, b, dest);
		});
	}
	async trash(p: VaultPath): Promise<void> {
		const dest = path.join(this.root, ".trash", p);
		await fs.mkdir(path.dirname(dest), { recursive: true });
		await fs.rename(this.abs(p), dest);
		this.names.forget(p);
	}
	async rmdir(dir: VaultPath): Promise<void> {
		// Non-recursive: fails with ENOTEMPTY when anything is inside.
		await fs.rmdir(this.abs(dir));
		this.names.forget(dir);
	}
	async mkdirp(dir: VaultPath): Promise<void> {
		await fs.mkdir(this.abs(dir), { recursive: true });
	}
}
