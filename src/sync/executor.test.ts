import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../api/errors";
import { FakeApi } from "../../test/fake-api";
import { NodeVault } from "../../test/node-vault";
import { buf, MemIo } from "../../test/sync-harness";
import type { ExecContext, LogEvent } from "./exec-context";
import { execute } from "./executor";
import { RemoteFolders } from "./remote-folders";
import { StateStore } from "./state";
import type { Action, LocalEntry, RemoteEntry } from "./types";

const hex = (s: string) => createHash("sha256").update(s).digest("hex");
const COPY = "n (conflict Mac 2026-12-20 14-03).md";

let root: string;
let vault: NodeVault;
let api: FakeApi;
let state: StateStore;
let logs: LogEvent[];

beforeEach(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), "dosya-exec-"));
	vault = new NodeVault(root);
	api = new FakeApi();
	state = new StateStore(new MemIo());
	await state.load();
	state.reset({ workspaceId: api.ws, rootFolderId: api.root });
	logs = [];
});
afterEach(async () => {
	await state.flush();
	await fs.rm(root, { recursive: true, force: true });
});

function remoteOf(p: string): RemoteEntry {
	const f = api.findFile(p)!;
	return { path: p, fileId: f.id, version: f.version, size: f.bytes.byteLength, hash: createHash("sha256").update(f.bytes).digest("hex"), updatedAt: f.updated_at };
}

function ctx(over: { remote?: RemoteEntry[]; local?: LocalEntry[] } = {}): ExecContext {
	const folderIds = new Map<string, string>([["", api.root]]);
	for (const d of api.folders.values()) {
		const p = api.folderPath(d.id);
		if (p) folderIds.set(p, d.id);
	}
	return {
		api,
		vault,
		state,
		workspaceId: api.ws,
		device: "Mac",
		now: () => new Date(2026, 11, 20, 14, 3),
		log: (e) => logs.push(e),
		progress: () => {},
		local: new Map((over.local ?? []).map((l) => [l.path, l])),
		remote: new Map((over.remote ?? []).map((r) => [r.path, r])),
		hiddenRemote: new Set(),
		folders: new RemoteFolders(api, api.ws, state, folderIds),
		conflicts: [],
		errors: [],
	};
}

const base = (p: string) => state.current()!.base[p];

describe("execute", () => {
	it("flushes state every 25 actions", async () => {
		const io = new MemIo();
		const writes: string[] = [];
		io.write = async (x) => void writes.push(x);
		state = new StateStore(io);
		await state.load();
		state.reset({ workspaceId: api.ws, rootFolderId: api.root });
		const actions: Action[] = [];
		for (let i = 0; i < 60; i++) actions.push({ kind: "linkBase", path: `n${i}.md`, fileId: `f${i}`, version: 1, hash: "h", size: 1 });
		await execute(actions, ctx());
		expect(writes.length).toBe(2);
		expect(Object.keys(JSON.parse(writes[0]).base)).toHaveLength(25);
		expect(Object.keys(JSON.parse(writes[1]).base)).toHaveLength(50);
	});

	it("upload skipped when remote hash equals local hash (crash recovery link)", async () => {
		const id = api.put("a.md", "same");
		await vault.write("a.md", buf("same"));
		const c = ctx({ remote: [remoteOf("a.md")] });
		await execute([{ kind: "upload", path: "a.md", fileId: id, expectedVersion: 1 }], c);
		expect(api.uploads).toBe(0);
		expect(base("a.md")).toMatchObject({ fileId: id, version: 1, hash: hex("same"), size: 4 });
		expect(c.errors).toEqual([]);
	});

	it("new-file upload over an unexpected remote file at the path becomes a conflict, not an overwrite", async () => {
		api.put("n.md", "remote");
		await vault.write("n.md", buf("local!"));
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "upload", path: "n.md", fileId: null, expectedVersion: null }], c);
		expect(api.tree()).toEqual({ "n.md": "remote", [COPY]: "local!" });
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("local!");
		expect(c.conflicts).toEqual(["n.md"]);
	});

	it("a create is sent with expectedVersion 0, so a same-name remote file is never adopted silently", async () => {
		const seen: (number | undefined)[] = [];
		const orig = api.upload.bind(api);
		api.upload = (p) => {
			seen.push(p.expectedVersion);
			return orig(p);
		};
		await vault.write("new.md", buf("n"));
		await execute([{ kind: "upload", path: "new.md", fileId: null, expectedVersion: null }], ctx());
		expect(seen).toEqual([0]);
	});

	it("create 409 (remote file our picture lacks) re-lists the folder and runs the conflict procedure", async () => {
		api.put("n.md", "remote");
		await vault.write("n.md", buf("local!"));
		state.update((s) => void (s.lastFullAt = 123));
		const c = ctx();
		await execute([{ kind: "upload", path: "n.md", fileId: null, expectedVersion: null }], c);
		expect(api.tree()).toEqual({ "n.md": "remote", [COPY]: "local!" });
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("remote");
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("local!");
		expect(c.conflicts).toEqual(["n.md"]);
		expect(c.errors).toEqual([]);
		expect(state.current()!.lastFullAt).toBeNull();
	});

	it("create 409 whose remote file cannot be identified leaves the local file untouched and records an error", async () => {
		api.put("n.md", "remote");
		await vault.write("n.md", buf("local!"));
		api.snapshot = async () => {
			throw new Error("offline");
		};
		const c = ctx();
		await execute([{ kind: "upload", path: "n.md", fileId: null, expectedVersion: null }], c);
		expect(c.errors.map((e) => e.path)).toEqual(["n.md"]);
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("local!");
		expect(api.tree()).toEqual({ "n.md": "remote" });
		expect(api.findFile("n.md")!.version).toBe(1);
		expect(state.current()!.lastFullAt).toBeNull();
	});

	it("the conflict copy is uploaded create-only: a same-name file on dosya is never versioned over", async () => {
		const id = api.put("n.md", "remote");
		api.put(COPY, "someone else's file");
		await vault.write("n.md", buf("local!"));
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "conflict", path: "n.md", fileId: id, remoteVersion: 1 }], c);
		expect(api.tree()[COPY]).toBe("someone else's file");
		expect(api.findFile(COPY)!.version).toBe(1);
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("local!");
		expect(c.errors.map((e) => e.path)).toEqual(["n.md"]);
		expect(state.current()!.lastFullAt).toBeNull();
	});

	it("an edit saved while a download is in flight becomes a conflict copy, not overwritten", async () => {
		const id = api.put("n.md", "remote v2");
		const w = await vault.write("n.md", buf("base"));
		state.update((s) => void (s.base["n.md"] = { path: "n.md", fileId: id, version: 1, hash: hex("base"), size: w.size, localMtime: w.mtime }));
		api.beforeDownload = async () => {
			api.beforeDownload = undefined;
			await vault.write("n.md", buf("typed during the download"));
		};
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "download", path: "n.md", fileId: id, version: 2 }], c);
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("typed during the download");
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("remote v2");
		expect(c.conflicts).toEqual(["n.md"]);
	});

	it("a file created while a download is in flight becomes a conflict copy", async () => {
		const id = api.put("n.md", "remote");
		api.beforeDownload = async () => {
			api.beforeDownload = undefined;
			await vault.write("n.md", buf("new local note"));
		};
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "download", path: "n.md", fileId: id, version: 1 }], c);
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("new local note");
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("remote");
	});

	it("createFolder 409 (lost race) is retried once and the folder is reused", async () => {
		let first = true;
		api.beforeCreateFolder = (name) => {
			if (first) {
				first = false;
				api.mkdirs(name); // the other client wins the race
				throw new ApiError(409, "exists", { code: "name_exists" });
			}
		};
		await vault.write("New/x.md", buf("x"));
		const c = ctx();
		await execute([{ kind: "upload", path: "New/x.md", fileId: null, expectedVersion: null }], c);
		expect(c.errors).toEqual([]);
		expect(api.tree()).toEqual({ "New/x.md": "x" });
		expect(api.liveFolderPaths()).toEqual(["New"]);
	});

	it("renameRemote: a rename refused after a successful move puts the file back", async () => {
		const id = api.put("a.md", "a");
		api.put("Dir/b.md", "other");
		state.update((s) => void (s.base["a.md"] = { path: "a.md", fileId: id, version: 1, hash: hex("a"), size: 1, localMtime: 1 }));
		const c = ctx({ remote: [remoteOf("a.md"), remoteOf("Dir/b.md")] });
		await execute([{ kind: "renameRemote", from: "a.md", to: "Dir/b.md", fileId: id }], c);
		expect(c.errors.map((e) => e.path)).toEqual(["Dir/b.md"]);
		expect(api.findFile("a.md")!.id).toBe(id);
		expect(api.tree()).toEqual({ "a.md": "a", "Dir/b.md": "other" });
		expect(base("a.md")).toBeDefined();
		expect(c.remote.get("a.md")!.fileId).toBe(id);
	});

	it("download never overwrites an unbased local file: it becomes a conflict", async () => {
		const id = api.put("n.md", "remote");
		await vault.write("n.md", buf("local!"));
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "download", path: "n.md", fileId: id, version: 1 }], c);
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("remote");
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("local!");
		expect(api.tree()).toEqual({ "n.md": "remote", [COPY]: "local!" });
		expect(c.conflicts).toEqual(["n.md"]);
	});

	it("download never overwrites a local file edited since the base", async () => {
		const id = api.put("n.md", "remote v2");
		const w = await vault.write("n.md", buf("base"));
		state.update((s) => void (s.base["n.md"] = { path: "n.md", fileId: id, version: 1, hash: hex("base"), size: w.size, localMtime: w.mtime }));
		await vault.write("n.md", buf("edited after the scan"));
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "download", path: "n.md", fileId: id, version: 2 }], c);
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("edited after the scan");
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("remote v2");
	});

	it("download over an open note saves the editor first; unsaved typing becomes a conflict copy", async () => {
		const id = api.put("n.md", "remote v2");
		const w = await vault.write("n.md", buf("base"));
		state.update((s) => void (s.base["n.md"] = { path: "n.md", fileId: id, version: 1, hash: hex("base"), size: w.size, localMtime: w.mtime }));
		const c = ctx({ remote: [remoteOf("n.md")] });
		const saved: string[] = [];
		// The editor holds typing not yet on disk; saving it writes it.
		c.saveOpen = async (p) => {
			saved.push(p);
			await vault.write(p, buf("typed, not yet saved"));
		};
		await execute([{ kind: "download", path: "n.md", fileId: id, version: 2 }], c);
		expect(saved).toContain("n.md");
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("typed, not yet saved");
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("remote v2");
		expect(c.conflicts).toEqual(["n.md"]);
	});

	it("conflict resolution saves the open note before writing over it", async () => {
		const id = api.put("n.md", "remote");
		await vault.write("n.md", buf("local!"));
		const c = ctx({ remote: [remoteOf("n.md")] });
		let n = 0;
		c.saveOpen = async (p) => {
			if (p === "n.md" && n++ === 0) await vault.write(p, buf("local! and more typing"));
		};
		await execute([{ kind: "conflict", path: "n.md", fileId: id, remoteVersion: 1 }], c);
		// The typing is never overwritten: the original path is left as it is and reported.
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("local! and more typing");
		expect(c.errors.length).toBe(1);
	});

	it("download records the version it actually got when the file changed after the plan", async () => {
		const id = api.put("n.md", "v1");
		const c = ctx({ remote: [remoteOf("n.md")] });
		api.beforeDownload = () => {
			api.clock += 1;
			api.edit("n.md", "v2 written elsewhere");
			api.beforeDownload = undefined;
		};
		await execute([{ kind: "download", path: "n.md", fileId: id, version: 1 }], c);
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("v2 written elsewhere");
		expect(base("n.md")).toMatchObject({ version: 2, hash: hex("v2 written elsewhere") });
	});

	it("download over the unchanged base version writes it and records the base", async () => {
		const id = api.put("n.md", "remote v2");
		const w = await vault.write("n.md", buf("base"));
		state.update((s) => void (s.base["n.md"] = { path: "n.md", fileId: id, version: 1, hash: hex("base"), size: w.size, localMtime: w.mtime }));
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "download", path: "n.md", fileId: id, version: 2 }], c);
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("remote v2");
		expect(base("n.md")).toMatchObject({ fileId: id, version: 2, hash: hex("remote v2") });
		expect(c.conflicts).toEqual([]);
	});

	it("conflict copy is kept when a later step fails", async () => {
		const id = api.put("n.md", "remote");
		await vault.write("n.md", buf("local!"));
		api.beforeDownload = () => {
			throw new Error("offline");
		};
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "conflict", path: "n.md", fileId: id, remoteVersion: 1 }], c);
		expect(c.errors).toHaveLength(1);
		expect(c.errors[0].path).toBe("n.md");
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("local!");
		expect(await fs.readFile(path.join(root, "n.md"), "utf8")).toBe("local!");
	});

	it("a second conflict in the same minute never overwrites the first copy", async () => {
		const id = api.put("n.md", "remote");
		await vault.write(COPY, buf("first copy"));
		await vault.write("n.md", buf("local!"));
		const c = ctx({ remote: [remoteOf("n.md")] });
		await execute([{ kind: "conflict", path: "n.md", fileId: id, remoteVersion: 1 }], c);
		expect(await fs.readFile(path.join(root, COPY), "utf8")).toBe("first copy");
		expect(await fs.readFile(path.join(root, "n (conflict Mac 2026-12-20 14-03 2).md"), "utf8")).toBe("local!");
	});

	it("transfers run at most 4 at a time and never two on the same path under toLowerCase()", async () => {
		api.delayMs = 5;
		const actions: Action[] = [];
		for (let i = 0; i < 12; i++) {
			await vault.write(`n${i}.md`, buf(`n${i}`));
			actions.push({ kind: "upload", path: `n${i}.md`, fileId: null, expectedVersion: null });
		}
		// A case-only pair: these two must run one after the other.
		const id = api.put("Pair.md", "remote pair");
		actions.push({ kind: "download", path: "pair.md", fileId: id, version: 1 });
		await vault.write("PAIR2.md", buf("x"));
		actions.push({ kind: "upload", path: "PAIR2.md", fileId: null, expectedVersion: null });
		actions.push({ kind: "upload", path: "pair2.md", fileId: null, expectedVersion: null });

		const activeKeys = new Map<string, number>();
		let overlap = false;
		const track = async (key: string, fn: () => Promise<unknown>) => {
			const k = key.toLowerCase();
			if ((activeKeys.get(k) ?? 0) > 0) overlap = true;
			activeKeys.set(k, (activeKeys.get(k) ?? 0) + 1);
			try {
				return await fn();
			} finally {
				activeKeys.set(k, activeKeys.get(k)! - 1);
			}
		};
		const origRead = vault.read.bind(vault);
		vault.read = (p) => track(p, () => origRead(p)) as Promise<ArrayBuffer>;
		const origUpload = api.upload.bind(api);
		api.upload = (p) => track(p.fileName, () => origUpload(p)) as ReturnType<FakeApi["upload"]>;
		const progress: [number, number][] = [];
		const c = ctx();
		c.progress = (d, t) => progress.push([d, t]);
		await execute(actions, c);
		expect(api.maxActive).toBeLessThanOrEqual(4);
		expect(api.maxActive).toBeGreaterThan(1);
		expect(overlap).toBe(false);
		expect(progress.at(-1)).toEqual([15, 15]);
		expect(progress.map((p) => p[0])).toEqual([...Array(15).keys()].map((i) => i + 1));
	});

	it("renameRemote within the same folder only renames; to the same path is a no-op", async () => {
		const id = api.put("Dir/a.md", "a");
		state.update((s) => void (s.base["Dir/a.md"] = { path: "Dir/a.md", fileId: id, version: 1, hash: hex("a"), size: 1, localMtime: 1 }));
		const c = ctx({ remote: [remoteOf("Dir/a.md")] });
		await execute([{ kind: "renameRemote", from: "Dir/a.md", to: "Dir/b.md", fileId: id }], c);
		expect(api.calls).toEqual([`renameFile ${id} b.md`]);
		expect(base("Dir/a.md")).toBeUndefined();
		expect(base("Dir/b.md")).toMatchObject({ path: "Dir/b.md", fileId: id });
		api.calls = [];
		await execute([{ kind: "renameRemote", from: "Dir/b.md", to: "Dir/b.md", fileId: id }], c);
		expect(api.calls).toEqual([]);
	});

	it("renameRemote overwrites a stale base at the target", async () => {
		const id = api.put("a.md", "a");
		state.update((s) => {
			s.base["a.md"] = { path: "a.md", fileId: id, version: 1, hash: hex("a"), size: 1, localMtime: 1 };
			s.base["b.md"] = { path: "b.md", fileId: "stale", version: 9, hash: null, size: 9, localMtime: 9 };
		});
		await execute([{ kind: "renameRemote", from: "a.md", to: "b.md", fileId: id }], ctx({ remote: [remoteOf("a.md")] }));
		expect(base("b.md").fileId).toBe(id);
	});

	it("renameLocal moves the file and its base", async () => {
		await vault.write("a.md", buf("a"));
		state.update((s) => void (s.base["a.md"] = { path: "a.md", fileId: "f1", version: 1, hash: hex("a"), size: 1, localMtime: 1 }));
		await execute([{ kind: "renameLocal", from: "a.md", to: "Sub/b.md" }], ctx());
		expect(await fs.readFile(path.join(root, "Sub/b.md"), "utf8")).toBe("a");
		expect(base("Sub/b.md")).toMatchObject({ path: "Sub/b.md", fileId: "f1" });
		expect(base("a.md")).toBeUndefined();
	});

	it("renameLocal never renames over an existing local file", async () => {
		await vault.write("a.md", buf("a"));
		await vault.write("b.md", buf("b"));
		state.update((s) => void (s.base["a.md"] = { path: "a.md", fileId: "f1", version: 1, hash: hex("a"), size: 1, localMtime: 1 }));
		const c = ctx();
		await execute([{ kind: "renameLocal", from: "a.md", to: "b.md" }], c);
		expect(await fs.readFile(path.join(root, "b.md"), "utf8")).toBe("b");
		expect(await fs.readFile(path.join(root, "a.md"), "utf8")).toBe("a");
		expect(c.errors.map((e) => e.path)).toEqual(["b.md"]);
	});

	it("trashLocal keeps a file edited since the base", async () => {
		await vault.write("a.md", buf("edited!"));
		state.update((s) => void (s.base["a.md"] = { path: "a.md", fileId: "f1", version: 1, hash: hex("a"), size: 1, localMtime: 1 }));
		const c = ctx();
		await execute([{ kind: "trashLocal", path: "a.md" }], c);
		expect(await fs.readFile(path.join(root, "a.md"), "utf8")).toBe("edited!");
		expect(c.errors.map((e) => e.path)).toEqual(["a.md"]);
	});

	it("deleteRemote trashes on dosya and drops the base; skip only logs; link/drop only touch state", async () => {
		const id = api.put("a.md", "a");
		state.update((s) => {
			s.base["a.md"] = { path: "a.md", fileId: id, version: 1, hash: hex("a"), size: 1, localMtime: 1 };
			s.base["old.md"] = { path: "old.md", fileId: "x", version: 1, hash: null, size: 1, localMtime: 1 };
		});
		const c = ctx({ remote: [remoteOf("a.md")] });
		await execute([
			{ kind: "deleteRemote", path: "a.md", fileId: id },
			{ kind: "skip", path: "q.md", reason: "invalid-name" },
			{ kind: "dropBase", path: "old.md" },
			{ kind: "linkBase", path: "l.md", fileId: "fl", version: 3, hash: "h", size: 2 },
		], c);
		expect(api.files.get(id)!.trashedAt).not.toBeNull();
		expect(base("a.md")).toBeUndefined();
		expect(base("old.md")).toBeUndefined();
		expect(base("l.md")).toMatchObject({ fileId: "fl", version: 3, hash: "h", size: 2 });
		expect(logs.find((e) => e.kind === "skip")).toMatchObject({ path: "q.md", detail: "invalid-name" });
		expect(api.calls).toEqual([`fileInfo ${id}`, `deleteFile ${id}`]);
	});
});
