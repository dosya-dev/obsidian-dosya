import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { makeExcluder } from "../src/sync/excludes";
import { runSync, type LogEvent, type SyncDeps } from "../src/sync/run";
import { StateStore, type StateIo } from "../src/sync/state";
import { FakeApi } from "./fake-api";
import { NodeVault } from "./node-vault";

export const buf = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;

export class MemIo implements StateIo {
	content: string | null = null;
	async read() {
		return this.content;
	}
	async write(s: string) {
		this.content = s;
	}
}

/** One device: a vault on disk, its own state file, sharing a FakeApi with other devices. */
export class Device {
	io = new MemIo();
	state!: StateStore;
	logs: LogEvent[] = [];
	localRenames: { from: string; to: string }[] = [];
	confirm: (n: number) => Promise<boolean> = async () => true;
	progress: (done: number, total: number) => void = () => {};
	now = () => new Date(2026, 11, 20, 14, 3);
	excluder = makeExcluder({ configDir: ".obsidian", syncConfigDir: false, patterns: [] });
	private constructor(public api: FakeApi, public vault: NodeVault, public name: string) {}

	static async create(api: FakeApi, name = "Mac"): Promise<Device> {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "dosya-run-"));
		const d = new Device(api, new NodeVault(root), name);
		await d.reload();
		return d;
	}

	/** Re-open the state file, as an app restart would. */
	async reload(io: MemIo = this.io): Promise<void> {
		this.io = io;
		this.state = new StateStore(io);
		await this.state.load();
		if (!this.state.current()) this.state.reset({ workspaceId: this.api.ws, rootFolderId: this.api.root });
	}

	deps(): SyncDeps {
		return {
			api: this.api,
			vault: this.vault,
			state: this.state,
			excluder: this.excluder,
			device: this.name,
			localRenames: this.localRenames,
			confirmDeletes: (n) => this.confirm(n),
			log: (e) => this.logs.push(e),
			progress: (d, t) => this.progress(d, t),
			now: () => this.now(),
		};
	}

	sync() {
		return runSync(this.deps());
	}

	write(p: string, content: string) {
		return this.vault.write(p, buf(content));
	}

	async exists(p: string): Promise<boolean> {
		try {
			await fs.stat(path.join(this.vault.root, p));
			return true;
		} catch {
			return false;
		}
	}

	async rm(p: string) {
		await fs.rm(path.join(this.vault.root, p), { recursive: true });
	}

	async read(p: string): Promise<string> {
		return fs.readFile(path.join(this.vault.root, p), "utf8");
	}

	/** Files in the vault (not .trash), path → text. */
	async tree(): Promise<Record<string, string>> {
		const out: Record<string, string> = {};
		for (const f of await this.vault.list()) {
			Object.defineProperty(out, f.path, { value: await this.read(f.path), enumerable: true, writable: true, configurable: true });
		}
		return out;
	}

	async dispose() {
		await this.state.flush().catch(() => {});
		await fs.rm(this.vault.root, { recursive: true, force: true });
	}
}
