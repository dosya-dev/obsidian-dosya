import type { SnapshotFile, SnapshotFolder } from "../api/types";
import type { BaseEntry, RemoteEntry, VaultPath } from "./types";

export interface SyncState {
	v: 1;
	workspaceId: string;
	rootFolderId: string;
	watermark: number | null;
	lastFullAt: number | null;
	base: Record<VaultPath, BaseEntry>;
	remoteCache: Record<VaultPath, RemoteEntry>;
	/** The remote folder rows behind `remoteCache`, by id, so a delta poll can be re-indexed. */
	remoteFolders: Record<string, SnapshotFolder>;
	/**
	 * The raw rows of remote files the index skipped (a name a device cannot store, a
	 * duplicate), by id: a delta poll is re-indexed with them, so they stay known as present.
	 */
	remoteSkipped: Record<string, SnapshotFile>;
	/** Vault renames not yet applied by an "ok" run, oldest first (kept across app restarts). */
	pendingRenames: { from: VaultPath; to: VaultPath }[];
}

export interface StateIo {
	read(): Promise<string | null>;
	write(s: string): Promise<void>;
}

const WRITE_DELAY_MS = 2000;

function isRecord(x: unknown): x is Record<string, unknown> {
	return typeof x === "object" && x !== null && !Array.isArray(x);
}

function parse(raw: string): SyncState | null {
	let j: unknown;
	try {
		j = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(j) || j.v !== 1) return null;
	if (typeof j.workspaceId !== "string" || typeof j.rootFolderId !== "string") return null;
	if (!isRecord(j.base) || !isRecord(j.remoteCache)) return null;
	const num = (x: unknown) => x === null || typeof x === "number";
	if (!num(j.watermark) || !num(j.lastFullAt)) return null;
	if (j.remoteFolders === undefined) {
		// Written before folders were kept: a delta cannot be re-indexed, so take a full snapshot next.
		j.remoteFolders = {};
		j.lastFullAt = null;
	} else if (!isRecord(j.remoteFolders)) return null;
	if (j.remoteSkipped === undefined) {
		// Written before skipped rows were kept: take a full snapshot next, which lists them again.
		j.remoteSkipped = {};
		j.lastFullAt = null;
	} else if (!isRecord(j.remoteSkipped)) return null;
	// Renames are hints: a bad entry is dropped, never a reason to throw the whole state away.
	j.pendingRenames = Array.isArray(j.pendingRenames)
		? j.pendingRenames.filter((r: unknown) => isRecord(r) && typeof r.from === "string" && typeof r.to === "string" && r.from !== "" && r.to !== "")
		: [];
	return j as unknown as SyncState;
}

export class StateStore {
	private state: SyncState | null = null;
	private dirty = false;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private chain: Promise<void> = Promise.resolve();
	private closed = false;

	constructor(private io: StateIo) {}

	async load(): Promise<SyncState | null> {
		const raw = await this.io.read();
		this.state = raw === null ? null : parse(raw);
		this.dirty = false;
		// A corrupt file stays on disk untouched until update/reset replaces it.
		return this.state;
	}

	/** The loaded state, or null before load/reset. Mutate it only through `update`. */
	current(): SyncState | null {
		return this.state;
	}

	/** Start a fresh state (first sync). Also how a workspace/root change clears everything. */
	reset(init: { workspaceId: string; rootFolderId: string }): void {
		this.state = {
			v: 1,
			workspaceId: init.workspaceId,
			rootFolderId: init.rootFolderId,
			watermark: null,
			lastFullAt: null,
			base: {},
			remoteCache: {},
			remoteFolders: {},
			remoteSkipped: {},
			pendingRenames: [],
		};
		this.markDirty();
	}

	update(fn: (s: SyncState) => void): void {
		if (!this.state) throw new Error("StateStore: no state loaded; call reset({ workspaceId, rootFolderId }) first");
		fn(this.state);
		this.markDirty();
	}

	flush(): Promise<void> {
		this.clearTimer();
		const run = this.chain.then(() => this.writeNow());
		this.chain = run.catch(() => {});
		return run;
	}

	/**
	 * Never write again (the plugin is unloading and a new instance may own the file). Changes
	 * made after this stay in memory only; a pending timed write is dropped.
	 */
	close(): void {
		this.closed = true;
		this.clearTimer();
	}

	private markDirty(): void {
		if (this.closed) {
			this.dirty = true;
			return;
		}
		this.dirty = true;
		if (this.timer === null) {
			this.timer = setTimeout(() => {
				this.timer = null;
				this.flush().catch(() => {
					// dirty stays set; retry later
					if (this.timer === null && this.dirty) this.markDirty();
				});
			}, WRITE_DELAY_MS);
		}
	}

	private clearTimer(): void {
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
	}

	private async writeNow(): Promise<void> {
		if (this.closed || !this.dirty || !this.state) return;
		this.dirty = false;
		const json = JSON.stringify(this.state);
		try {
			await this.io.write(json);
		} catch (e) {
			this.dirty = true;
			throw e;
		}
	}
}
