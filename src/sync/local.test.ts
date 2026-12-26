import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeVault } from "../../test/node-vault";
import { makeExcluder } from "./excludes";
import { scanLocal, sha256Hex } from "./local";
import { plan } from "./plan";
import type { BaseEntry, RemoteEntry } from "./types";

const buf = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;
const hex = (s: string): string => createHash("sha256").update(s).digest("hex");
const none = () => false;

let root: string;
let vault: NodeVault;
beforeEach(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), "dosya-vault-"));
	vault = new NodeVault(root);
});
afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

const baseOf = (p: string, size: number, localMtime: number): BaseEntry => ({ path: p, fileId: "f", version: 1, hash: "x", size, localMtime });
const remoteOf = (p: string, size: number, hash: string | null): RemoteEntry => ({ path: p, fileId: "r", version: 1, size, hash, updatedAt: 0 });

describe("sha256Hex", () => {
	it("matches node crypto for 3 inputs", async () => {
		const inputs = [new Uint8Array(0), new TextEncoder().encode("héllo"), new Uint8Array(randomBytes(5000))];
		for (const i of inputs) {
			const ab = i.buffer.slice(i.byteOffset, i.byteOffset + i.byteLength) as ArrayBuffer;
			expect(await sha256Hex(ab)).toBe(createHash("sha256").update(i).digest("hex"));
		}
	});
});

describe("scanLocal", () => {
	it("hashes an unbased file whose size matches a based file gone from the vault", async () => {
		await vault.write("moved/n.md", buf("hello"));
		await vault.write("other.md", buf("1234567"));
		const base = new Map([["n.md", { ...baseOf("n.md", 5, 1), hash: hex("hello") }]]);
		const out = await scanLocal(vault, base, none);
		expect(out.get("moved/n.md")!.hash).toBe(hex("hello"));
		expect(out.get("other.md")!.hash).toBeUndefined();
	});
	it("leaves out paths with a name dosya cannot store, in any segment, and reports each", async () => {
		await vault.write("Ideas./plan.md", buf("p"));
		await vault.write("ok/a:b.md", buf("q"));
		await vault.write("fine.md", buf("f"));
		const seen: string[] = [];
		const out = await scanLocal(vault, new Map(), none, undefined, { onUnstorable: (p) => seen.push(p) });
		expect([...out.keys()]).toEqual(["fine.md"]);
		expect(seen.sort()).toEqual(["Ideas./plan.md", "ok/a:b.md"]);
	});
	it("hashes only size-equal mtime-changed entries", async () => {
		const a = await vault.write("same.md", buf("aaaa"));
		const b = await vault.write("touched.md", buf("bbbb"));
		const c = await vault.write("grown.md", buf("cccc"));
		await vault.write("new.md", buf("dddd"));
		const base = new Map<string, BaseEntry>([
			["same.md", baseOf("same.md", 4, a.mtime)],
			["touched.md", baseOf("touched.md", 4, b.mtime - 5000)],
			["grown.md", baseOf("grown.md", 2, c.mtime - 5000)],
		]);
		const out = await scanLocal(vault, base, none);
		expect(out.get("same.md")!.hash).toBeUndefined();
		expect(out.get("touched.md")!.hash).toBe(hex("bbbb"));
		expect(out.get("grown.md")!.hash).toBeUndefined();
		expect(out.get("new.md")!.hash).toBeUndefined();
	});
	it("leaves excluded paths out and includes the config dir", async () => {
		await vault.write("Private/a.md", buf("x"));
		await vault.write(".obsidian/app.json", buf("{}"));
		await vault.write("n.md", buf("x"));
		const out = await scanLocal(vault, new Map(), makeExcluder({ configDir: ".obsidian", syncConfigDir: false, patterns: ["Private/**"] }));
		expect([...out.keys()]).toEqual(["n.md"]);
		expect((await scanLocal(vault, new Map(), none)).has(".obsidian/app.json")).toBe(true);
	});
	it("hashes a based entry whose size left the base but equals a hashed remote (crash recovery)", async () => {
		const g = await vault.write("grown.md", buf("12345678901234"));
		await vault.write("nohash.md", buf("12345678901234"));
		await vault.write("othersize.md", buf("12345678901234"));
		const base = new Map<string, BaseEntry>([
			["grown.md", baseOf("grown.md", 10, g.mtime - 5000)],
			["nohash.md", baseOf("nohash.md", 10, 1)],
			["othersize.md", baseOf("othersize.md", 10, 1)],
		]);
		const remote = new Map([
			["grown.md", remoteOf("grown.md", 14, "h")],
			["nohash.md", remoteOf("nohash.md", 14, null)],
			["othersize.md", remoteOf("othersize.md", 15, "h")],
		]);
		const out = await scanLocal(vault, base, none, remote);
		expect(out.get("grown.md")!.hash).toBe(hex("12345678901234"));
		expect(out.get("nohash.md")!.hash).toBeUndefined();
		expect(out.get("othersize.md")!.hash).toBeUndefined();
	});
	it("base v1 size 10, local now holds remote v2 (size 14, hash known) → linkBase, no conflict", async () => {
		const bytes = "fourteen bytes";
		const w = await vault.write("n.md", buf(bytes));
		const base = new Map<string, BaseEntry>([["n.md", { path: "n.md", fileId: "f", version: 1, hash: hex("ten bytes!"), size: 10, localMtime: w.mtime - 5000 }]]);
		const remote = new Map<string, RemoteEntry>([["n.md", { path: "n.md", fileId: "f", version: 2, size: 14, hash: hex(bytes), updatedAt: 5 }]]);
		const local = await scanLocal(vault, base, none, remote);
		const r = plan({ local, remote, base, firstSync: false, remoteTruncated: false, localRenames: [] });
		expect(r.actions).toEqual([{ kind: "linkBase", path: "n.md", fileId: "f", version: 2, hash: hex(bytes), size: 14 }]);
	});
	it("hashes a no-base entry when remote has the same path, a hash and equal size", async () => {
		await vault.write("a.md", buf("1234"));
		await vault.write("b.md", buf("1234"));
		await vault.write("c.md", buf("1234"));
		await vault.write("d.md", buf("1234"));
		const remote = new Map([
			["a.md", remoteOf("a.md", 4, "h")],
			["b.md", remoteOf("b.md", 9, "h")],
			["c.md", remoteOf("c.md", 4, null)],
		]);
		const out = await scanLocal(vault, new Map(), none, remote);
		expect(out.get("a.md")!.hash).toBe(hex("1234"));
		expect(out.get("b.md")!.hash).toBeUndefined();
		expect(out.get("c.md")!.hash).toBeUndefined();
		expect(out.get("d.md")!.hash).toBeUndefined();
	});
	it("hashes a no-base entry matching a remote path only by case", async () => {
		await vault.write("note.md", buf("1234"));
		const remote = new Map([["Note.md", remoteOf("Note.md", 4, "h")]]);
		const out = await scanLocal(vault, new Map(), none, remote);
		expect(out.get("note.md")!.hash).toBe(hex("1234"));
	});
	it("does not hash a no-base entry without remote", async () => {
		await vault.write("a.md", buf("1234"));
		expect((await scanLocal(vault, new Map(), none)).get("a.md")!.hash).toBeUndefined();
	});
});

describe("NodeVault", () => {
	it("write creates parents and reports size/mtime", async () => {
		const r = await vault.write("a/b/c.md", buf("hi"));
		expect(r.size).toBe(2);
		expect(r.mtime).toBeGreaterThan(0);
		expect(Buffer.from(await vault.read("a/b/c.md")).toString()).toBe("hi");
	});
	it("trash moves to .trash so it is recoverable", async () => {
		await vault.write("a/x.md", buf("keep"));
		await vault.trash("a/x.md");
		expect(await fs.readFile(path.join(root, ".trash/a/x.md"), "utf8")).toBe("keep");
		expect((await vault.list()).some((e) => e.path === "a/x.md")).toBe(false);
	});
	it("case-only rename goes in two steps through a temporary name", async () => {
		await vault.write("Note.md", buf("x"));
		const calls: [string, string][] = [];
		const orig = fs.rename;
		(fs as { rename: typeof fs.rename }).rename = async (a, b) => {
			calls.push([String(a), String(b)]);
			return orig(a, b);
		};
		try {
			await vault.rename("Note.md", "note.md");
		} finally {
			(fs as { rename: typeof fs.rename }).rename = orig;
		}
		expect(calls).toHaveLength(2);
		expect(path.basename(calls[0][1])).toMatch(/^Note\.md\.dosya-tmp-/);
		expect(calls[1][0]).toBe(calls[0][1]);
		expect(path.basename(calls[1][1])).toBe("note.md");
		expect((await vault.list()).map((e) => e.path)).toEqual(["note.md"]);
	});
	it("a normal rename is a single step", async () => {
		await vault.write("a.md", buf("x"));
		await vault.rename("a.md", "d/b.md");
		expect((await vault.list()).map((e) => e.path)).toEqual(["d/b.md"]);
	});
	it("list skips root .git and .trash folders", async () => {
		await vault.write(".git/HEAD", buf("x"));
		await vault.write(".trash/a.md", buf("x"));
		await vault.write("sub/.git/keep.md", buf("x"));
		await vault.write("n.md", buf("x"));
		expect((await vault.list()).map((e) => e.path).sort()).toEqual(["n.md", "sub/.git/keep.md"]);
	});
	it("case-only rename restores the original name when step 2 fails", async () => {
		await vault.write("Note.md", buf("x"));
		const orig = fs.rename;
		let n = 0;
		(fs as { rename: typeof fs.rename }).rename = async (a, b) => {
			if (++n === 2) throw new Error("boom");
			return orig(a, b);
		};
		try {
			await expect(vault.rename("Note.md", "note.md")).rejects.toThrow("boom");
		} finally {
			(fs as { rename: typeof fs.rename }).rename = orig;
		}
		expect((await vault.list()).map((e) => e.path)).toEqual(["Note.md"]);
	});
});
