import { promises as fs } from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeApi } from "../../test/fake-api";
import { Device, MemIo } from "../../test/sync-harness";
import { runSync } from "./run";

const devices: Device[] = [];
async function device(api: FakeApi, name = "Mac") {
	const d = await Device.create(api, name);
	devices.push(d);
	return d;
}
afterEach(async () => {
	for (const d of devices.splice(0)) await d.dispose();
});

const COPY = "n (conflict Mac 2026-12-20 14-03).md";

describe("runSync", () => {
	it("first sync uploads empty-remote vault", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("a.md", "alpha");
		await a.write("Daily/2026/b.md", "beta");
		const out = await a.sync();
		expect(out).toEqual({ status: "ok", conflicts: [], errors: [] });
		expect(api.tree()).toEqual({ "a.md": "alpha", "Daily/2026/b.md": "beta" });
		expect(api.liveFolderPaths()).toEqual(["Daily", "Daily/2026"]);
		expect(Object.keys(a.state.current()!.base).sort()).toEqual(["Daily/2026/b.md", "a.md"]);
		// A second run with nothing changed does nothing.
		api.clock += 100;
		const uploads = api.uploads;
		expect((await a.sync()).status).toBe("ok");
		expect(api.uploads).toBe(uploads);
	});

	it("first sync downloads into empty vault", async () => {
		const api = new FakeApi();
		api.put("x.md", "ex");
		api.put("Folder/y.md", "why");
		const a = await device(api);
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(await a.tree()).toEqual({ "x.md": "ex", "Folder/y.md": "why" });
		expect(api.uploads).toBe(0);
	});

	it("edit on A then sync B downloads it", async () => {
		const api = new FakeApi();
		const a = await device(api, "A");
		const b = await device(api, "B");
		await a.write("n.md", "one");
		await a.sync();
		api.clock += 100;
		await b.sync();
		expect(await b.read("n.md")).toBe("one");
		api.clock += 100;
		await a.write("n.md", "one, then two");
		expect((await a.sync()).status).toBe("ok");
		api.clock += 100;
		const out = await b.sync();
		expect(out).toEqual({ status: "ok", conflicts: [], errors: [] });
		expect(await b.read("n.md")).toBe("one, then two");
		// Delta poll was used for B's second run.
		expect(api.snapshots.at(-1)!.since).toBeDefined();
	});

	it("conflict keeps local copy under conflict name and remote under original", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("n.md", "base");
		await a.sync();
		api.clock += 100;
		api.edit("n.md", "remote edit");
		await a.write("n.md", "local edit!!");
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(out.conflicts).toEqual(["n.md"]);
		expect(await a.tree()).toEqual({ "n.md": "remote edit", [COPY]: "local edit!!" });
		expect(api.tree()).toEqual({ "n.md": "remote edit", [COPY]: "local edit!!" });
		const base = a.state.current()!.base;
		expect(base["n.md"].fileId).toBe(api.findFile("n.md")!.id);
		expect(base[COPY].fileId).toBe(api.findFile(COPY)!.id);
		// Converged: the next run changes nothing.
		api.clock += 100;
		const uploads = api.uploads;
		expect(await a.sync()).toEqual({ status: "ok", conflicts: [], errors: [] });
		expect(api.uploads).toBe(uploads);
	});

	it("upload 409 at execution time becomes conflict", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("n.md", "base");
		await a.sync();
		api.clock += 100;
		await a.write("n.md", "local edit!!");
		// Another device saves between our listing and our upload.
		let once = true;
		api.beforeUpload = () => {
			if (once) {
				once = false;
				api.edit("n.md", "remote edit");
			}
		};
		const out = await a.sync();
		expect(out.conflicts).toEqual(["n.md"]);
		expect(out.errors).toEqual([]);
		expect(await a.tree()).toEqual({ "n.md": "remote edit", [COPY]: "local edit!!" });
		expect(api.tree()).toEqual({ "n.md": "remote edit", [COPY]: "local edit!!" });
		expect(a.state.current()!.base["n.md"].version).toBe(api.findFile("n.md")!.version);
	});

	it("interrupted run (throw after 3 actions) then rerun → no duplicate uploads, all files present", async () => {
		const api = new FakeApi();
		api.delayMs = 2;
		const a = await device(api);
		const want: Record<string, string> = {};
		for (let i = 0; i < 10; i++) {
			want[`n${i}.md`] = `note ${i}`;
			await a.write(`n${i}.md`, `note ${i}`);
		}
		a.progress = (done) => {
			if (done === 3) throw new Error("app killed");
		};
		await expect(a.sync()).rejects.toThrow("app killed");
		expect(a.state.current()!.watermark).toBeNull();
		const afterFirst = api.uploads;
		expect(afterFirst).toBeGreaterThanOrEqual(3);
		expect(afterFirst).toBeLessThan(10);
		// Completed actions' base survived (flushed in the finally).
		const saved = JSON.parse(a.io.content!);
		expect(Object.keys(saved.base).length).toBe(afterFirst);

		await a.reload();
		a.progress = () => {};
		expect((await a.sync()).status).toBe("ok");
		expect(api.uploads).toBe(10);
		expect(api.tree()).toEqual(want);
	});

	it("hard kill before any state was saved → rerun links uploaded files instead of re-uploading", async () => {
		const api = new FakeApi();
		api.delayMs = 2;
		const a = await device(api);
		const want: Record<string, string> = {};
		for (let i = 0; i < 10; i++) {
			want[`n${i}.md`] = `note ${i}`;
			await a.write(`n${i}.md`, `note ${i}`);
		}
		a.progress = (done) => {
			if (done === 3) throw new Error("app killed");
		};
		await expect(a.sync()).rejects.toThrow("app killed");
		// The process died before anything reached disk: start from an empty state file.
		await a.reload(new MemIo());
		a.progress = () => {};
		const out = await a.sync();
		expect(out).toEqual({ status: "ok", conflicts: [], errors: [] });
		expect(api.uploads).toBe(10);
		expect(api.tree()).toEqual(want);
		expect(await a.tree()).toEqual(want);
	});

	it("confirmDeletes false → no deletes, status partial", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (const n of ["a.md", "b.md", "c.md"]) await a.write(n, n);
		await a.sync();
		api.clock += 100;
		await a.rm("a.md");
		await a.rm("b.md");
		let asked = -1;
		a.confirm = async (n) => {
			asked = n;
			return false;
		};
		const out = await a.sync();
		expect(asked).toBe(2);
		expect(out.status).toBe("partial");
		expect(Object.keys(api.tree()).sort()).toEqual(["a.md", "b.md", "c.md"]);
		expect(Object.keys(a.state.current()!.base).sort()).toEqual(["a.md", "b.md", "c.md"]);
		expect(api.calls.filter((c) => c.startsWith("deleteFile"))).toEqual([]);
	});

	it("watermark saved only after success, equals serverTime-2", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("a.md", "a");
		a.progress = () => {
			throw new Error("boom");
		};
		await expect(a.sync()).rejects.toThrow("boom");
		expect(a.state.current()!.watermark).toBeNull();
		a.progress = () => {};
		api.clock = 2_000_000;
		await a.sync();
		expect(a.state.current()!.watermark).toBe(2_000_000 - 2);
		expect(JSON.parse(a.io.content!).watermark).toBe(2_000_000 - 2);
		// The next run polls from it.
		api.clock += 50;
		await a.sync();
		expect(api.snapshots.at(-1)).toEqual({ since: 2_000_000 - 2 });
	});

	it("device clock fallback is logged as an error but still used", async () => {
		const api = new FakeApi();
		api.noDateHeader = true;
		const a = await device(api);
		await a.sync();
		expect(a.logs.some((e) => e.kind === "error" && e.detail === "server time unavailable, using device clock")).toBe(true);
		expect(a.state.current()!.watermark).toBe(api.clock - 2);
	});

	it("remote delete moves local file to trash, not unlink", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (const n of ["keep1.md", "keep2.md", "keep3.md", "gone.md"]) await a.write(n, n);
		await a.write("Old/x.md", "x");
		await a.sync();
		api.clock += 100;
		api.remove("gone.md");
		await api.deleteFolder(api.findFile("Old/x.md")!.folder_id, true);
		const trashed: string[] = [];
		const orig = a.vault.trash.bind(a.vault);
		a.vault.trash = async (p) => {
			trashed.push(p);
			return orig(p);
		};
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(await a.exists("gone.md")).toBe(false);
		expect(await fs.readFile(path.join(a.vault.root, ".trash", "gone.md"), "utf8")).toBe("gone.md");
		expect(await fs.readFile(path.join(a.vault.root, ".trash", "Old", "x.md"), "utf8")).toBe("x");
		// The folder emptied by the remote delete is removed locally too (only ever an empty one).
		expect(await a.exists("Old")).toBe(false);
		expect(trashed.sort()).toEqual(["Old/x.md", "gone.md"]);
		expect(a.state.current()!.base["gone.md"]).toBeUndefined();
	});

	it("local folder delete removes the emptied remote folder, never a non-empty one", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (let i = 0; i < 12; i++) await a.write(`k${i}.md`, `k${i}`);
		await a.write("Old/x.md", "x");
		await a.write("Busy/y.md", "y");
		await a.write("Late/z.md", "z");
		await a.sync();
		api.clock += 100;
		// Someone adds a file to Late after our listing: only the fresh listing can see it.
		const del = api.deleteFile.bind(api);
		api.deleteFile = async (id) => {
			const late = api.findFile("Late/z.md");
			await del(id);
			if (late?.id === id) api.put("Late/arrived.md", "new");
		};
		// A file the vault cannot see (an invalid name) keeps Busy non-empty on dosya.
		api.files.set("fz", { id: "fz", name: "a:b.md", folder_id: api.findFile("Busy/y.md")!.folder_id, bytes: new Uint8Array([1]), version: 1, updated_at: api.clock, trashedAt: null });
		await a.rm("Old");
		await a.rm("Busy");
		await a.rm("Late");
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(api.liveFolderPaths()).toEqual(["Busy", "Late"]);
		expect(api.tree()["Late/arrived.md"]).toBe("new");
		expect(api.tree()["Busy/y.md"]).toBeUndefined();
	});

	it("case-clash skip is logged and not retried as upload", async () => {
		const api = new FakeApi();
		api.put("Note.md", "upper");
		api.put("note.md", "lower");
		const a = await device(api);
		const out1 = await a.sync();
		expect(out1.status).toBe("ok");
		expect(a.logs.some((e) => e.kind === "skip" && e.path === "note.md" && e.detail === "case-clash")).toBe(true);
		api.clock += 100;
		a.logs = [];
		await a.sync();
		expect(a.logs.some((e) => e.kind === "skip" && e.path === "note.md")).toBe(true);
		expect(api.uploads).toBe(0);
		expect(api.tree()).toEqual({ "Note.md": "upper", "note.md": "lower" });
	});

	it("withheld subtree: nothing under it is treated as deleted", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (let i = 0; i < 5; i++) await a.write(`k${i}.md`, `k${i}`);
		await a.write("Locked/secret.md", "s");
		await a.sync();
		api.clock += 100;
		api.withheld.add(api.findFile("Locked/secret.md")!.folder_id);
		api.remove("k0.md");
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(await a.read("Locked/secret.md")).toBe("s");
		expect(a.state.current()!.base["Locked/secret.md"]).toBeDefined();
		// Without the remote-deleted inference, k0 is not trashed this run either.
		expect(await a.exists("k0.md")).toBe(true);
		expect(api.tree()["Locked/secret.md"]).toBe("s");
	});

	it("delta poll applies edits, deletes, new folders and renames onto the remote cache", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (const n of ["a.md", "b.md", "c.md", "d.md", "e.md", "Dir/f.md"]) await a.write(n, n);
		await a.sync();
		const st = a.state.current()!;
		expect(Object.keys(st.remoteFolders).length).toBe(1);
		api.clock += 100;
		api.edit("a.md", "a edited");
		api.remove("b.md");
		api.put("New/Deep/g.md", "g");
		await api.moveFile(api.findFile("c.md")!.id, api.findFile("Dir/f.md")!.folder_id);
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(api.snapshots.at(-1)!.since).toBeDefined();
		expect(await a.tree()).toEqual({ "a.md": "a edited", "Dir/c.md": "c.md", "d.md": "d.md", "e.md": "e.md", "Dir/f.md": "Dir/f.md", "New/Deep/g.md": "g" });
		expect(Object.keys(a.state.current()!.remoteCache).sort()).toEqual(["Dir/c.md", "Dir/f.md", "New/Deep/g.md", "a.md", "d.md", "e.md"]);
	});

	it("full snapshot after 24 h, and when the delta is truncated", async () => {
		const api = new FakeApi();
		const a = await device(api);
		const t0 = new Date(2026, 11, 20, 14, 3);
		a.now = () => t0;
		await a.write("a.md", "a");
		await a.sync();
		expect(api.snapshots.at(-1)!.since).toBeUndefined();
		api.clock += 100;
		await a.sync();
		expect(api.snapshots.at(-1)!.since).toBeDefined();
		a.now = () => new Date(t0.getTime() + 25 * 3600 * 1000);
		api.clock += 100;
		await a.sync();
		expect(api.snapshots.at(-1)!.since).toBeUndefined();
		api.clock += 100;
		api.forceDeltaTruncated = true;
		const n = api.snapshots.length;
		await a.sync();
		expect(api.snapshots.slice(n).map((s) => s.since === undefined)).toEqual([false, true]);
	});

	it("files named constructor and __proto__ sync and round-trip through the state file", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("constructor", "c");
		await a.write("__proto__", "p");
		await a.write("toString.md", "t");
		expect((await a.sync()).status).toBe("ok");
		expect(Object.entries(api.tree()).sort()).toEqual([["__proto__", "p"], ["constructor", "c"], ["toString.md", "t"]]);
		expect(Object.entries(await a.tree()).sort()).toEqual([["__proto__", "p"], ["constructor", "c"], ["toString.md", "t"]]);
		await a.reload();
		expect(Object.keys(a.state.current()!.base).sort()).toEqual(["__proto__", "constructor", "toString.md"]);
		api.clock += 100;
		expect(await a.sync()).toEqual({ status: "ok", conflicts: [], errors: [] });
		expect(api.uploads).toBe(3);
	});

	it("local rename becomes a remote move + rename into created folders, keeping the file id", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (let i = 0; i < 4; i++) await a.write(`k${i}.md`, `k${i}`);
		await a.write("a.md", "a");
		await a.sync();
		const id = api.findFile("a.md")!.id;
		api.clock += 100;
		await a.vault.rename("a.md", "New/Sub/b.md");
		a.localRenames = [{ from: "a.md", to: "New/Sub/b.md" }];
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(api.findFile("New/Sub/b.md")!.id).toBe(id);
		expect(api.calls.filter((c) => /^(createFolder|moveFile|renameFile)/.test(c))).toEqual([
			"createFolder New",
			"createFolder Sub",
			`moveFile ${id} ${api.findFile("New/Sub/b.md")!.folder_id}`,
			`renameFile ${id} b.md`,
		]);
		const base = a.state.current()!.base;
		expect(base["a.md"]).toBeUndefined();
		expect(base["New/Sub/b.md"].fileId).toBe(id);
		// Next run (no rename hint any more) is a no-op.
		a.localRenames = [];
		api.clock += 100;
		const calls = api.calls.length;
		expect(await a.sync()).toEqual({ status: "ok", conflicts: [], errors: [] });
		expect(api.calls.length).toBe(calls);
	});

	it("remote rename renames the local file", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("a.md", "a");
		await a.sync();
		api.clock += 100;
		await api.renameFile(api.findFile("a.md")!.id, "z.md");
		expect((await a.sync()).status).toBe("ok");
		expect(await a.tree()).toEqual({ "z.md": "a" });
		expect(a.state.current()!.base["z.md"]).toBeDefined();
		expect(api.uploads).toBe(1);
	});

	it("a failed action goes into errors, the run continues and ends partial", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("bad.md", "b");
		await a.write("good.md", "g");
		api.beforeUpload = (p) => {
			if (p.fileName === "bad.md") throw new Error("network down");
		};
		const out = await a.sync();
		expect(out.status).toBe("partial");
		expect(out.errors).toEqual([{ path: "bad.md", message: "network down" }]);
		expect(api.tree()).toEqual({ "good.md": "g" });
		// Retried next run.
		api.beforeUpload = undefined;
		api.clock += 100;
		expect((await a.sync()).status).toBe("ok");
		expect(api.tree()).toEqual({ "bad.md": "b", "good.md": "g" });
	});
	it("two devices creating the same note at once: the second never versions over the first", async () => {
		const api = new FakeApi();
		const b = await device(api, "Mac");
		await b.write("Daily.md", "written on B");
		// A uploads its own Daily.md right after B listed dosya.
		const snap = api.snapshot.bind(api);
		api.snapshot = async (...args) => {
			const res = await snap(...args);
			api.snapshot = snap;
			api.put("Daily.md", "written on A");
			return res;
		};
		const out = await b.sync();
		expect(out.conflicts).toEqual(["Daily.md"]);
		expect(api.findFile("Daily.md")!.version).toBe(1);
		expect(api.tree()).toEqual({ "Daily.md": "written on A", "Daily (conflict Mac 2026-12-20 14-03).md": "written on B" });
		expect(await b.tree()).toEqual({ "Daily.md": "written on A", "Daily (conflict Mac 2026-12-20 14-03).md": "written on B" });
	});

	it("a remote folder delete trashes its whole subtree locally", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (let i = 0; i < 4; i++) await a.write(`k${i}.md`, `k${i}`);
		await a.write("Old/x.md", "x");
		await a.write("Old/Sub/y.md", "y");
		await a.sync();
		api.clock += 100;
		await api.deleteFolder(api.findFile("Old/x.md")!.folder_id, true);
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(Object.keys(await a.tree()).sort()).toEqual(["k0.md", "k1.md", "k2.md", "k3.md"]);
		expect(await fs.readFile(path.join(a.vault.root, ".trash", "Old", "Sub", "y.md"), "utf8")).toBe("y");
	});

	it("delta: changed files elsewhere in the workspace are ignored; a file moved out of the vault leaves the picture", async () => {
		const api = new FakeApi();
		api.folders.set("other", { id: "other", name: "Elsewhere", parent_id: null, trashedAt: null, updated_at: api.clock });
		api.files.set("fo", { id: "fo", name: "outside.md", folder_id: "other", bytes: new TextEncoder().encode("o"), version: 1, updated_at: api.clock, trashedAt: null });
		const a = await device(api);
		for (let i = 0; i < 9; i++) await a.write(`k${i}.md`, `k${i}`);
		await a.write("leaving.md", "l");
		await a.sync();
		api.clock += 100;
		api.files.get("fo")!.version++;
		api.files.get("fo")!.updated_at = api.clock;
		await api.moveFile(api.findFile("leaving.md")!.id, "other");
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(api.snapshots.at(-1)!.since).toBeDefined();
		expect(await a.exists("outside.md")).toBe(false);
		expect(await a.exists("leaving.md")).toBe(false);
		expect(Object.keys(a.state.current()!.remoteCache)).not.toContain("leaving.md");
	});

	it("delta: a folder moved out of the vault leaves the picture; a withheld folder's cached rows survive", async () => {
		const api = new FakeApi();
		api.folders.set("other", { id: "other", name: "Elsewhere", parent_id: null, trashedAt: null, updated_at: api.clock });
		const a = await device(api);
		for (let i = 0; i < 9; i++) await a.write(`k${i}.md`, `k${i}`);
		await a.write("Moving/m.md", "m");
		await a.write("Locked/Inner/s.md", "s");
		await a.sync();
		const movingId = api.findFile("Moving/m.md")!.folder_id;
		const lockedId = api.findFile("Locked/Inner/s.md")!.folder_id;
		const lockedTop = api.folders.get(lockedId)!.parent_id!;
		api.clock += 100;
		api.folders.get(movingId)!.parent_id = "other";
		api.withheld.add(lockedTop);
		await a.sync();
		expect(api.snapshots.at(-1)!.since).toBeDefined();
		const st = a.state.current()!;
		expect(Object.keys(st.remoteCache)).not.toContain("Moving/m.md");
		expect(st.remoteFolders[movingId]).toBeUndefined();
		expect(st.remoteFolders[lockedTop]).toBeDefined();
		expect(st.remoteFolders[lockedId]).toBeDefined();
		expect(Object.keys(st.remoteCache)).toContain("Locked/Inner/s.md");
		expect(await a.read("Locked/Inner/s.md")).toBe("s");
	});
});

describe("runSync cancellation", () => {
	it("cancel mid-run: no action starts after the flag, completed bases are saved, no watermark, status cancelled", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (let i = 0; i < 12; i++) await a.write(`n${String(i).padStart(2, "0")}.md`, `note ${i}`);
		let cancelled = false;
		let started = 0;
		// Every transfer waits a little, so the first four are in flight together.
		api.delayMs = 5;
		api.beforeUpload = () => {
			started++;
			cancelled = true;
		};
		const out = await runSync({ ...a.deps(), isCancelled: () => cancelled });
		expect(out.status).toBe("cancelled");
		// Only the four dispatched before the flag ran; none started after it.
		expect(started).toBe(4);
		expect(api.uploads).toBe(4);
		// The four completed uploads' bases are on disk; the watermark was not advanced.
		const saved = JSON.parse(a.io.content!);
		expect(Object.keys(saved.base).sort()).toEqual(["n00.md", "n01.md", "n02.md", "n03.md"]);
		expect(saved.watermark).toBeNull();
		// The next run links nothing twice: it uploads only the other eight.
		api.clock += 100;
		expect((await a.sync()).status).toBe("ok");
		expect(api.uploads).toBe(12);
	});

	it("cancelled before the plan executes does nothing", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("a.md", "x");
		const out = await runSync({ ...a.deps(), isCancelled: () => true });
		expect(out.status).toBe("cancelled");
		expect(api.uploads).toBe(0);
	});
});

describe("names dosya cannot store", () => {
	it("a file under a folder with a trailing dot is never uploaded nor trashed, run after run", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("Ideas./plan.md", "plan");
		await a.write("ok.md", "fine");
		const r1 = await a.sync();
		expect(r1.status).toBe("ok");
		api.clock += 100;
		const r2 = await a.sync();
		expect(r2.status).toBe("ok");
		expect(await a.read("Ideas./plan.md")).toBe("plan");
		expect(a.logs.filter((l) => l.kind === "trashLocal" || l.kind === "deleteRemote" || l.kind === "dropBase")).toEqual([]);
		expect(api.tree()).toEqual({ "ok.md": "fine" });
		// Logged once per run, not once per run per side.
		const skips = a.logs.filter((l) => l.kind === "skip" && l.path === "Ideas./plan.md");
		expect(skips.map((l) => l.detail)).toEqual(["invalid-name", "invalid-name"]);
	});

	it("a based path the remote index skips is left alone on both sides (state from an older version)", async () => {
		const api = new FakeApi();
		const fileId = api.put("Ideas./plan.md", "plan");
		api.put("ok.md", "fine");
		const a = await device(api);
		await a.write("Ideas./plan.md", "plan");
		// The first run links ok.md; then fake an older version's base for the unstorable path.
		expect((await a.sync()).status).toBe("ok");
		const st = (await a.vault.list()).find((f) => f.path === "Ideas./plan.md")!;
		a.state.update((s) => {
			s.base["Ideas./plan.md"] = { path: "Ideas./plan.md", fileId, version: 1, hash: null, size: 4, localMtime: st.mtime };
		});
		api.clock += 100;
		const out = await a.sync();
		expect(out.status).toBe("ok");
		expect(await a.read("Ideas./plan.md")).toBe("plan");
		expect(api.tree()["Ideas./plan.md"]).toBe("plan");
		expect(a.state.current()!.base["Ideas./plan.md"]).toBeDefined();
		expect(a.logs.filter((l) => l.kind === "trashLocal" || l.kind === "deleteRemote" || l.kind === "dropBase")).toEqual([]);
		// Even with the local file gone, the remote copy is not deleted (it is unknown, not unchanged).
		await a.rm("Ideas.");
		api.clock += 100;
		expect((await a.sync()).status).toBe("ok");
		expect(api.tree()["Ideas./plan.md"]).toBe("plan");
		expect(a.logs.filter((l) => l.kind === "deleteRemote" || l.kind === "dropBase")).toEqual([]);
	});
});

describe("renames without an event", () => {
	it("a file moved on disk while the app was closed keeps its dosya file id", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("n.md", "note body");
		await a.sync();
		const id = api.findFile("n.md")!.id;
		await fs.mkdir(path.join(a.vault.root, "Archive"), { recursive: true });
		await fs.rename(path.join(a.vault.root, "n.md"), path.join(a.vault.root, "Archive/n.md"));
		api.clock += 100;
		expect((await a.sync()).status).toBe("ok");
		expect(api.tree()).toEqual({ "Archive/n.md": "note body" });
		expect(api.findFile("Archive/n.md")!.id).toBe(id);
		expect(api.calls.filter((c) => c.startsWith("deleteFile"))).toEqual([]);
	});
});

describe("remote delete re-checks the file first", () => {
	it("an edit made on another device while the delete question was open is downloaded, not trashed", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("n.md", "one");
		await a.sync();
		await a.rm("n.md");
		// The question stays open; meanwhile another device edits the note.
		a.confirm = async () => {
			api.clock += 10;
			api.edit("n.md", "edited elsewhere");
			return true;
		};
		api.clock += 100;
		const out = await a.sync();
		expect(out.errors).toEqual([]);
		expect(api.calls.filter((c) => c.startsWith("deleteFile"))).toEqual([]);
		expect(api.tree()).toEqual({ "n.md": "edited elsewhere" });
		expect(await a.read("n.md")).toBe("edited elsewhere");
		expect(a.state.current()!.base["n.md"].version).toBe(2);
	});
	it("an unchanged file is still deleted", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("n.md", "one");
		await a.sync();
		await a.rm("n.md");
		api.clock += 100;
		await a.sync();
		expect(api.tree()).toEqual({});
	});
});

describe("phone pacing", () => {
	it("big transfers run one at a time while small ones go beside them", async () => {
		const api = new FakeApi();
		const a = await device(api);
		for (const n of ["b1", "b2", "b3"]) await a.write(`${n}.bin`, "x".repeat(100));
		for (const n of ["s1", "s2"]) await a.write(`${n}.md`, "s");
		let big = 0;
		let bigMax = 0;
		api.delayMs = 5;
		api.beforeUpload = async ({ fileName }) => {
			if (!fileName.endsWith(".bin")) return;
			bigMax = Math.max(bigMax, ++big);
			await new Promise((r) => setTimeout(r, 5));
			big--;
		};
		const out = await runSync({ ...a.deps(), soloTransferBytes: 50 });
		expect(out.status).toBe("ok");
		expect(bigMax).toBe(1);
		expect(api.maxActive).toBeGreaterThan(1);
		expect(Object.keys(api.tree()).length).toBe(5);
	});
});

describe("folder renames leave no empty folder behind", () => {
	it("a folder renamed here: its files move on dosya one by one and the old folder goes on both sides", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("Old/x.md", "x");
		await a.write("Old/y.md", "y");
		await a.sync();
		await fs.rename(path.join(a.vault.root, "Old"), path.join(a.vault.root, "New"));
		a.localRenames.push({ from: "Old/x.md", to: "New/x.md" }, { from: "Old/y.md", to: "New/y.md" });
		api.clock += 100;
		expect((await a.sync()).status).toBe("ok");
		expect(api.tree()).toEqual({ "New/x.md": "x", "New/y.md": "y" });
		expect(api.liveFolderPaths()).toEqual(["New"]);
	});
	it("files moved out of a folder on another device: the empty old folder goes here too", async () => {
		const api = new FakeApi();
		const a = await device(api, "A");
		const b = await device(api, "B");
		await a.write("Old/x.md", "x");
		await a.sync();
		api.clock += 100;
		await b.sync();
		await fs.rename(path.join(a.vault.root, "Old"), path.join(a.vault.root, "New"));
		a.localRenames.push({ from: "Old/x.md", to: "New/x.md" });
		api.clock += 100;
		await a.sync();
		api.clock += 100;
		expect((await b.sync()).status).toBe("ok");
		expect(await b.tree()).toEqual({ "New/x.md": "x" });
		expect(await b.exists("Old")).toBe(false);
	});
	it("an old folder that still holds something stays", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("Old/x.md", "x");
		await a.write("Old/keep.md", "k");
		await a.sync();
		await fs.mkdir(path.join(a.vault.root, "New"));
		await fs.rename(path.join(a.vault.root, "Old/x.md"), path.join(a.vault.root, "New/x.md"));
		a.localRenames.push({ from: "Old/x.md", to: "New/x.md" });
		api.clock += 100;
		await a.sync();
		expect(api.liveFolderPaths()).toEqual(["New", "Old"]);
		expect(await a.exists("Old/keep.md")).toBe(true);
	});
});

describe("scan cost", () => {
	it("a file whose mtime moved but content did not is hashed once, not on every run", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write("n.md", "same");
		await a.sync();
		const later = new Date(Date.now() + 60_000);
		await fs.utimes(path.join(a.vault.root, "n.md"), later, later);
		let reads = 0;
		const read = a.vault.read.bind(a.vault);
		a.vault.read = async (p) => {
			if (p === "n.md") reads++;
			return read(p);
		};
		api.clock += 100;
		await a.sync();
		expect(reads).toBe(1);
		api.clock += 100;
		await a.sync();
		expect(reads).toBe(1);
		expect(api.uploads).toBe(1);
	});
	it("the walk does not go into the settings folder when it is not synced", async () => {
		const api = new FakeApi();
		const a = await device(api);
		await a.write(".obsidian/plugins/x/data.json", "{}");
		await a.write("n.md", "n");
		const seen: string[] = [];
		const list = a.vault.list.bind(a.vault);
		a.vault.list = async (opts) => {
			const out = await list(opts);
			seen.push(...out.map((f) => f.path));
			return out;
		};
		await a.sync();
		expect(seen.filter((p) => p.startsWith(".obsidian/"))).toEqual([]);
	});
});
