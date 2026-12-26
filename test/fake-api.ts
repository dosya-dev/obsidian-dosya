import { createHash } from "node:crypto";
import { ApiError } from "../src/api/errors";
import type { SnapshotFile, SnapshotFolder, SnapshotResult } from "../src/api/types";
import type { SyncApi } from "../src/sync/exec-context";

interface FFolder { id: string; name: string; parent_id: string | null; trashedAt: number | null; updated_at: number }
interface FFile { id: string; name: string; folder_id: string; bytes: Uint8Array; version: number; updated_at: number; trashedAt: number | null }

const enc = (s: string) => new TextEncoder().encode(s);
const toAb = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
const hex = (u: Uint8Array) => createHash("sha256").update(u).digest("hex");

/**
 * In-memory dosya, modelled on the server:
 * - an upload without fileId onto a taken name ADOPTS that file (new version, no
 *   check) unless `expectedVersion` is sent, which is compared against it (409
 *   version_conflict; 0 therefore means "must not exist");
 * - createFolder is find-or-create; renameFile/moveFile answer 409 name_exists;
 * - deleteFolder refuses a folder that holds anything (the server with `?if_empty=1`);
 * - a full snapshot is scoped to the folder; a delta's `files` cover the whole
 *   workspace (the client filters); withheld (locked) folders' rows and subtrees
 *   are left out of both, their ids listed in withheldFolderIds.
 */
export class FakeApi implements SyncApi {
	readonly ws = "ws";
	readonly root = "root";
	/** Server clock in Unix seconds; every mutation is stamped with it. */
	clock = 1_000_000;
	folders = new Map<string, FFolder>();
	files = new Map<string, FFile>();
	/** Folder ids whose subtrees the snapshot leaves out. */
	withheld = new Set<string>();
	hashPending = false;
	forceDeltaTruncated = false;
	noDateHeader = false;
	uploads = 0;
	snapshots: { since?: number }[] = [];
	calls: string[] = [];
	/** Runs before each upload is applied; may mutate the fake or throw. */
	beforeUpload?: (p: { fileName: string; fileId?: string }) => void | Promise<void>;
	beforeDownload?: (fileId: string) => void | Promise<void>;
	beforeCreateFolder?: (name: string) => void | Promise<void>;
	beforeRename?: (id: string, name: string) => void | Promise<void>;
	/** Artificial latency for upload/download, to exercise concurrency. */
	delayMs = 0;
	active = 0;
	maxActive = 0;
	private seq = 0;

	constructor() {
		this.folders.set(this.root, { id: this.root, name: "vault", parent_id: null, trashedAt: null, updated_at: this.clock });
	}

	private nextId(prefix: string): string {
		this.seq++;
		return `${prefix}${String(this.seq).padStart(4, "0")}`;
	}

	// ---------- test helpers (by vault path) ----------

	folderPath(id: string): string | null {
		const parts: string[] = [];
		let cur = this.folders.get(id);
		while (cur && cur.id !== this.root) {
			if (cur.trashedAt !== null) return null;
			parts.unshift(cur.name);
			cur = cur.parent_id === null ? undefined : this.folders.get(cur.parent_id);
		}
		if (!cur || cur.trashedAt !== null) return null;
		return parts.join("/");
	}

	private inScope(folderId: string, honourWithheld: boolean, scopeRoot = this.root): boolean {
		let cur = this.folders.get(folderId);
		while (cur) {
			if (cur.trashedAt !== null) return false;
			if (honourWithheld && this.withheld.has(cur.id)) return false;
			if (cur.id === scopeRoot) return true;
			cur = cur.parent_id === null ? undefined : this.folders.get(cur.parent_id);
		}
		return false;
	}

	/** True when the folder is withheld or inside a withheld folder. */
	underWithheld(folderId: string): boolean {
		for (let cur = this.folders.get(folderId); cur; cur = cur.parent_id === null ? undefined : this.folders.get(cur.parent_id)) {
			if (this.withheld.has(cur.id)) return true;
		}
		return false;
	}

	filePath(f: FFile): string | null {
		const dir = this.folderPath(f.folder_id);
		if (dir === null) return null;
		return dir ? `${dir}/${f.name}` : f.name;
	}

	mkdirs(dir: string): string {
		let parent = this.root;
		for (const seg of dir.split("/").filter(Boolean)) {
			const found = [...this.folders.values()].find((f) => f.parent_id === parent && f.name === seg && f.trashedAt === null);
			if (found) parent = found.id;
			else {
				const id = this.nextId("d");
				this.folders.set(id, { id, name: seg, parent_id: parent, trashedAt: null, updated_at: this.clock });
				parent = id;
			}
		}
		return parent;
	}

	findFile(path: string): FFile | undefined {
		return [...this.files.values()].find((f) => f.trashedAt === null && this.filePath(f) === path);
	}

	put(path: string, content: string): string {
		const slash = path.lastIndexOf("/");
		const folderId = this.mkdirs(slash < 0 ? "" : path.slice(0, slash));
		const id = this.nextId("f");
		this.files.set(id, { id, name: path.slice(slash + 1), folder_id: folderId, bytes: enc(content), version: 1, updated_at: this.clock, trashedAt: null });
		return id;
	}

	edit(path: string, content: string): void {
		const f = this.findFile(path);
		if (!f) throw new Error(`fake: no file ${path}`);
		f.bytes = enc(content);
		f.version++;
		f.updated_at = this.clock;
	}

	remove(path: string): void {
		const f = this.findFile(path);
		if (!f) throw new Error(`fake: no file ${path}`);
		f.trashedAt = this.clock;
	}

	/** Live files under the root (withheld included), path → text. */
	tree(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const f of this.files.values()) {
			if (f.trashedAt !== null || !this.inScope(f.folder_id, false)) continue;
			const p = this.filePath(f);
			if (p !== null) Object.defineProperty(out, p, { value: new TextDecoder().decode(f.bytes), enumerable: true, writable: true, configurable: true });
		}
		return out;
	}

	liveFolderPaths(): string[] {
		return [...this.folders.values()]
			.filter((f) => f.id !== this.root && this.inScope(f.id, false))
			.map((f) => this.folderPath(f.id)!)
			.sort();
	}

	// ---------- SyncApi ----------

	async snapshot(_ws: string, folderId: string | null, opts: { since?: number } = {}): Promise<SnapshotResult> {
		this.snapshots.push({ since: opts.since });
		const scope = folderId ?? this.root;
		const since = opts.since;
		const files: SnapshotFile[] = [];
		for (const f of this.files.values()) {
			if (f.trashedAt !== null) continue;
			if (since !== undefined) {
				if (f.updated_at < since || this.underWithheld(f.folder_id)) continue;
			} else if (!this.inScope(f.folder_id, true, scope)) continue;
			files.push({
				id: f.id,
				name: f.name,
				folder_id: f.folder_id,
				size_bytes: f.bytes.byteLength,
				current_version: f.version,
				updated_at: f.updated_at,
				content_hash: this.hashPending ? null : hex(f.bytes),
				hash_pending: this.hashPending,
			});
		}
		const folders: SnapshotFolder[] = [];
		for (const d of this.folders.values()) {
			if (d.id === scope || !this.inScope(d.id, true, scope)) continue;
			folders.push({ id: d.id, name: d.name, parent_id: d.parent_id });
		}
		const res: SnapshotResult = {
			files,
			folders,
			withheldFolderIds: [...this.withheld].filter((id) => this.inScope(id, false, scope)),
			truncated: false,
			serverTime: this.clock,
		};
		if (since !== undefined) {
			res.deleted = {
				files: [...this.files.values()].filter((f) => f.trashedAt !== null && f.trashedAt >= since).map((f) => f.id),
				folders: [...this.folders.values()].filter((d) => d.trashedAt !== null && d.trashedAt >= since).map((d) => d.id),
			};
			if (this.forceDeltaTruncated) {
				res.deleted.truncated = true;
				res.truncated = true;
			}
		}
		if (this.noDateHeader) res.serverTimeFromClient = true;
		return res;
	}

	async createFolder(_ws: string, name: string, parentId: string | null): Promise<string> {
		this.calls.push(`createFolder ${name}`);
		await this.beforeCreateFolder?.(name);
		const parent = parentId ?? this.root;
		const found = [...this.folders.values()].find((f) => f.parent_id === parent && f.name === name && f.trashedAt === null);
		if (found) return found.id;
		const id = this.nextId("d");
		this.folders.set(id, { id, name, parent_id: parentId, trashedAt: null, updated_at: this.clock });
		return id;
	}

	private live(id: string): FFile {
		const f = this.files.get(id);
		if (!f || f.trashedAt !== null) throw new ApiError(404, "not found", { code: "not_found" });
		return f;
	}

	private nameTaken(folderId: string, name: string, except: string): boolean {
		return [...this.files.values()].some((f) => f.trashedAt === null && f.id !== except && f.folder_id === folderId && f.name === name);
	}

	async renameFile(id: string, name: string): Promise<void> {
		this.calls.push(`renameFile ${id} ${name}`);
		await this.beforeRename?.(id, name);
		const f = this.live(id);
		if (this.nameTaken(f.folder_id, name, id)) throw new ApiError(409, "name exists", { code: "name_exists" });
		f.name = name;
		f.updated_at = this.clock;
	}

	async moveFile(id: string, folderId: string | null): Promise<void> {
		this.calls.push(`moveFile ${id} ${folderId}`);
		const f = this.live(id);
		if (this.nameTaken(folderId ?? this.root, f.name, id)) throw new ApiError(409, "name exists", { code: "name_exists" });
		f.folder_id = folderId ?? this.root;
		f.updated_at = this.clock;
	}

	async fileInfo(id: string): Promise<{ id: string; name: string; version: number; size: number; hash: string | null; folderId: string | null }> {
		this.calls.push(`fileInfo ${id}`);
		const f = this.live(id);
		return { id: f.id, name: f.name, version: f.version, size: f.bytes.byteLength, hash: this.hashPending ? null : hex(f.bytes), folderId: f.folder_id };
	}

	async deleteFile(id: string): Promise<void> {
		this.calls.push(`deleteFile ${id}`);
		this.live(id).trashedAt = this.clock;
	}

	/** Like the server with `?if_empty=1` (false when the folder holds anything); `force` (tests) trashes the whole subtree. */
	async deleteFolder(id: string, force = false): Promise<boolean> {
		this.calls.push(`deleteFolder ${id}`);
		const d = this.folders.get(id);
		if (!d || d.trashedAt !== null) throw new ApiError(404, "not found");
		if (!force) {
			const busy = [...this.files.values()].some((f) => f.trashedAt === null && f.folder_id === id) || [...this.folders.values()].some((x) => x.trashedAt === null && x.parent_id === id);
			if (busy) return false;
		}
		const sub = new Set([id]);
		for (let grew = true; grew; ) {
			grew = false;
			for (const x of this.folders.values()) {
				if (!sub.has(x.id) && x.parent_id !== null && sub.has(x.parent_id) && x.trashedAt === null) {
					sub.add(x.id);
					grew = true;
				}
			}
		}
		for (const x of sub) this.folders.get(x)!.trashedAt = this.clock;
		for (const f of this.files.values()) if (f.trashedAt === null && sub.has(f.folder_id)) f.trashedAt = this.clock;
		return true;
	}

	private async busy<T>(fn: () => Promise<T>): Promise<T> {
		this.active++;
		this.maxActive = Math.max(this.maxActive, this.active);
		try {
			if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
			return await fn();
		} finally {
			this.active--;
		}
	}

	async upload(p: { workspaceId: string; folderId: string; fileName: string; body: ArrayBuffer; fileId?: string; expectedVersion?: number }): Promise<{ fileId: string; version: number }> {
		return this.busy(async () => {
			await this.beforeUpload?.({ fileName: p.fileName, fileId: p.fileId });
			const bytes = new Uint8Array(p.body.slice(0));
			if (p.fileId) {
				const f = this.live(p.fileId);
				if (p.expectedVersion !== undefined && p.expectedVersion !== f.version) {
					throw new ApiError(409, "version conflict", { code: "version_conflict", currentVersion: f.version });
				}
				f.bytes = bytes;
				f.version++;
				f.updated_at = this.clock;
				this.uploads++;
				this.calls.push(`upload ${p.fileName} replace`);
				return { fileId: f.id, version: f.version };
			}
			const taken = [...this.files.values()].find((f) => f.trashedAt === null && f.folder_id === p.folderId && f.name === p.fileName);
			if (taken) {
				// The server adopts the same-name file as a new version; only an expected version stops it.
				if (p.expectedVersion !== undefined && p.expectedVersion !== taken.version) {
					throw new ApiError(409, "version conflict", { code: "version_conflict", currentVersion: taken.version });
				}
				taken.bytes = bytes;
				taken.version++;
				taken.updated_at = this.clock;
				this.uploads++;
				this.calls.push(`upload ${p.fileName} adopted`);
				return { fileId: taken.id, version: taken.version };
			}
			const id = this.nextId("f");
			this.files.set(id, { id, name: p.fileName, folder_id: p.folderId, bytes, version: 1, updated_at: this.clock, trashedAt: null });
			this.uploads++;
			this.calls.push(`upload ${p.fileName} new`);
			return { fileId: id, version: 1 };
		});
	}

	async download(fileId: string): Promise<ArrayBuffer> {
		return this.busy(async () => {
			await this.beforeDownload?.(fileId);
			this.calls.push(`download ${fileId}`);
			return toAb(this.live(fileId).bytes);
		});
	}
}
