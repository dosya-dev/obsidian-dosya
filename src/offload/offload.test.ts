import { describe, expect, it } from "vitest";
import { ApiError } from "../api/errors";
import { sha256Hex } from "../sync/local";
import type { SyncState } from "../sync/state";
import { APP_BASE, canvasReferences, PUBLIC_EMBEDS_READY } from "./links";
import { bringBack, chooseMode, isFreePlan, offloadCandidates, offloadFile, OffloadError, runBatch, saveOpenNote, uploadOffloaded, type OffloadDeps } from "./offload";

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const PNG = bytes("png-bytes");

function freshState(): SyncState {
	return { v: 1, workspaceId: "ws", rootFolderId: "root", watermark: 1, lastFullAt: 1, base: {}, remoteCache: {}, remoteFolders: { img: { id: "img", name: "img", parent_id: "root" } }, remoteSkipped: {}, pendingRenames: [] };
}

class World {
	log: string[] = [];
	notes: Record<string, string> = {};
	files: Record<string, ArrayBuffer> = { "img/a.png": PNG };
	state: SyncState | null = freshState();
	refs: Record<string, string[]> = {};
	failProcess = new Set<string>();
	taken = new Set<string>(); // "folder|name" that answer 409
	paused = 0;
	uploads: any[] = [];
	moves: any[] = [];
	shares: any[] = [];
	infoFolder = "off";
	canvases: Record<string, string> = {};
	/** Text the disk holds after a rewrite, when it differs from what we wrote (an editor saved over it). */
	savedOver: Record<string, string> = {};

	api = {
		createFolder: async (_ws: string, name: string, parent: string | null) => {
			this.log.push(`createFolder ${name}`);
			return name === "_attachments-offloaded" ? "off" : `dir:${parent}/${name}`;
		},
		upload: async (p: any) => {
			this.log.push(`upload ${p.fileName}`);
			this.uploads.push(p);
			if (this.taken.has(`${p.folderId}|${p.fileName}`)) throw new ApiError(409, "exists");
			return { fileId: "new1", version: 1 };
		},
		moveFile: async (id: string, folder: string | null, name?: string) => {
			this.log.push(`move ${id} ${folder} ${name ?? ""}`.trim());
			this.moves.push({ id, folder, name });
			if (this.taken.has(`${folder}|${name ?? "a.png"}`)) throw new ApiError(409, "name_exists");
		},
		deleteFile: async (id: string) => { this.log.push(`delete ${id}`); },
		createShare: async (kind: string, id: string, opts: any) => {
			this.shares.push({ kind, id, opts });
			return { id: "l1", url: "https://dosya.dev/s/tok1", expiresAt: null };
		},
		download: async (id: string) => { this.log.push(`download ${id}`); return PNG; },
		fileInfo: async (id: string) => ({ id, name: "a.png", version: 4, size: PNG.byteLength, hash: null, folderId: this.infoFolder }),
		revokeShare: async (id: string) => { this.log.push(`revoke ${id}`); },
	};

	deps(): OffloadDeps {
		return {
			api: this.api as any,
			workspaceId: "ws",
			rootFolderId: "root",
			appBase: APP_BASE,
			apiBase: "https://api.dosya.dev",
			getState: () => this.state,
			updateState: (fn) => { if (this.state) fn(this.state); },
			flush: async () => { this.log.push("flush"); },
			pause: async () => { this.paused++; this.log.push("pause"); },
			resume: () => { this.paused--; this.log.push("resume"); },
			read: async (p) => ({ data: this.files[p], mtime: 50 }),
			referencingNotes: (p) => this.refs[p] ?? [],
			canvasUses: async (p) => Object.values(this.canvases).some((j) => j.includes(`"file":"${p}"`)),
			saveIfOpen: async (n) => { this.log.push(`save ${n}`); },
			saveAllOpen: async () => { this.log.push("save all"); },
			allNotes: () => Object.keys(this.notes),
			readNote: async (n, fresh) => (fresh && n in this.savedOver ? this.savedOver[n] : this.notes[n]),
			processNote: async (n, fn) => {
				if (this.failProcess.has(n)) throw new Error(`cannot edit ${n}`);
				this.notes[n] = fn(this.notes[n]);
				this.log.push(`process ${n}`);
			},
			trash: async (p) => { delete this.files[p]; this.log.push(`trash ${p}`); },
			write: async (p, data) => { this.files[p] = data; this.log.push(`write ${p}`); return { size: data.byteLength, mtime: 777 }; },
			availablePath: async (name) => `attachments/${name}`,
			embedFor: (p) => `![[${p.slice(p.lastIndexOf("/") + 1)}]]`,
		};
	}

	async synced(): Promise<void> {
		this.state!.base["img/a.png"] = { path: "img/a.png", fileId: "fa", version: 3, hash: await sha256Hex(PNG), size: PNG.byteLength, localMtime: 50 };
		this.state!.remoteCache["img/a.png"] = { path: "img/a.png", fileId: "fa", version: 3, hash: null, size: PNG.byteLength, updatedAt: 1 };
	}
}

const PRIVATE = "[a.png](https://app.dosya.dev/files?view=new1#dosya-offload)";

describe("offloadFile", () => {
	it("offloadFile rewrites two referencing notes then trashes", async () => {
		const w = new World();
		w.notes = { "n1.md": "x ![[a.png]] y", "n2.md": "![](img/a.png)" };
		w.refs["img/a.png"] = ["n1.md", "n2.md"];
		const r = await offloadFile("img/a.png", "private", w.deps());
		expect(r).toEqual({ fileId: "new1", notes: ["n1.md", "n2.md"] });
		expect(w.uploads[0]).toMatchObject({ workspaceId: "ws", folderId: "off", fileName: "a.png", expectedVersion: 0 });
		expect(w.notes["n1.md"]).toBe(`x ${PRIVATE} y`);
		expect(w.notes["n2.md"]).toBe(PRIVATE);
		expect(w.files["img/a.png"]).toBeUndefined();
		const at = (s: string) => w.log.indexOf(s);
		expect(at("upload a.png")).toBeLessThan(at("process n1.md"));
		expect(at("process n2.md")).toBeLessThan(at("trash img/a.png"));
		expect(w.paused).toBe(0);
	});

	it("uploads under a suffixed name when the offload folder already has one", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		w.taken.add("off|a.png");
		await offloadFile("img/a.png", "private", w.deps());
		expect(w.uploads.map((u) => u.fileName)).toEqual(["a.png", "a (2).png"]);
		expect(w.notes["n.md"]).toBe(PRIVATE);
	});

	it("moves a synced file (same id, no upload), then rewrites, drops its base, flushes, then trashes, all paused", async () => {
		const w = new World();
		await w.synced();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		const r = await offloadFile("img/a.png", "private", w.deps());
		expect(r.fileId).toBe("fa");
		expect(w.uploads).toHaveLength(0);
		expect(w.moves[0]).toMatchObject({ id: "fa", folder: "off" });
		expect(w.state!.base["img/a.png"]).toBeUndefined();
		expect(w.state!.remoteCache["img/a.png"]).toBeUndefined();
		const order = ["pause", "move fa off", "process n.md", "flush", "trash img/a.png", "resume"].map((s) => w.log.indexOf(s));
		expect(order.every((x) => x >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(w.notes["n.md"]).toBe("[a.png](https://app.dosya.dev/files?view=fa#dosya-offload)");
	});

	it("moves under a suffixed name when the offload folder has a file with that name", async () => {
		const w = new World();
		await w.synced();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		w.taken.add("off|a.png");
		await offloadFile("img/a.png", "private", w.deps());
		expect(w.moves.map((m) => m.name)).toEqual([undefined, "a (2).png"]);
		// The note keeps the vault's name for it.
		expect(w.notes["n.md"]).toBe("[a.png](https://app.dosya.dev/files?view=fa#dosya-offload)");
	});

	it("refuses a synced file whose local bytes differ from the last sync, before touching dosya", async () => {
		const w = new World();
		await w.synced();
		w.files["img/a.png"] = bytes("edited!!!");
		w.refs["img/a.png"] = ["n.md"];
		w.notes = { "n.md": "![[a.png]]" };
		await expect(offloadFile("img/a.png", "private", w.deps())).rejects.toThrow();
		expect(w.moves).toHaveLength(0);
		expect(w.notes["n.md"]).toBe("![[a.png]]");
		expect(w.files["img/a.png"]).toBeDefined();
		expect(w.paused).toBe(0);
	});

	it("a failed upload rewrites nothing and keeps the file", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		w.api.upload = async () => { throw new Error("offline"); };
		await expect(offloadFile("img/a.png", "private", w.deps())).rejects.toThrow("offline");
		expect(w.notes["n.md"]).toBe("![[a.png]]");
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("a note that fails to rewrite keeps the local file and reports the notes already rewritten", async () => {
		const w = new World();
		await w.synced();
		w.notes = { "n1.md": "![[a.png]]", "n2.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n1.md", "n2.md"];
		w.failProcess.add("n2.md");
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect(err).toBeInstanceOf(OffloadError);
		expect((err as OffloadError).rewritten).toEqual(["n1.md"]);
		expect(w.files["img/a.png"]).toBeDefined();
		expect(w.log.some((l) => l.startsWith("trash"))).toBe(false);
		// Private mode: dosya's copy goes back (same id, so n1's link still opens it) and keeps its base.
		expect(w.moves[w.moves.length - 1]).toEqual({ id: "fa", folder: "img", name: "a.png" });
		expect(w.state!.base["img/a.png"]).toBeDefined();
		expect(w.paused).toBe(0);
	});

	it("a partial rewrite whose move back fails drops the base so the kept file is uploaded, not trashed", async () => {
		const w = new World();
		await w.synced();
		w.notes = { "n1.md": "![[a.png]]", "n2.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n1.md", "n2.md"];
		w.failProcess.add("n2.md");
		const move = w.api.moveFile;
		w.api.moveFile = async (id, folder, name) => { if (folder === "img") throw new Error("offline"); return move(id, folder, name); };
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect((err as OffloadError).rewritten).toEqual(["n1.md"]);
		expect(w.state!.base["img/a.png"]).toBeUndefined();
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("refuses an attachment a canvas uses, before touching dosya", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		w.canvases["board.canvas"] = '{"nodes":[{"id":"1","type":"file","file":"img/a.png"}]}';
		await expect(offloadFile("img/a.png", "private", w.deps())).rejects.toThrow("canvas");
		expect(w.uploads).toHaveLength(0);
		expect(w.notes["n.md"]).toBe("![[a.png]]");
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("keeps the file when another note still refers to it (an HTML img, or not indexed yet)", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]", "html.md": '<img src="img/a.png" width="200">' };
		w.refs["img/a.png"] = ["n.md"];
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect(err).toBeInstanceOf(OffloadError);
		expect(err.message).toContain("html.md");
		expect(w.files["img/a.png"]).toBeDefined();
		expect(w.log.some((l) => l.startsWith("trash"))).toBe(false);
	});

	it("keeps the file when stray backticks in other paragraphs hide an unindexed embed from the code stripper", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]", "other.md": "a ` here\n\n![[a.png]]\n\nand ` there" };
		w.refs["img/a.png"] = ["n.md"];
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect(err).toBeInstanceOf(OffloadError);
		expect(err.message).toContain("other.md");
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("keeps the file when an unindexed note embeds it in another case", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]", "shout.md": "![[A.PNG]]" };
		w.refs["img/a.png"] = ["n.md"];
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect(err).toBeInstanceOf(OffloadError);
		expect(err.message).toContain("shout.md");
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("keeps an NFC-named file when a note spells its name in NFD", async () => {
		const w = new World();
		const nfc = "img/\u00c7al\u0131\u015fma.png";
		w.files = { [nfc]: PNG };
		w.notes = { "n.md": "![[\u00c7al\u0131\u015fma.png]]", "mac.md": "![[C\u0327al\u0131s\u0327ma.png]]" };
		w.refs[nfc] = ["n.md"];
		const d = w.deps();
		d.resolve = (lp) => (lp === "\u00c7al\u0131\u015fma.png" ? nfc : null);
		const err = await offloadFile(nfc, "private", d).catch((e) => e);
		expect(err).toBeInstanceOf(OffloadError);
		expect(err.message).toContain("mac.md");
		expect(w.files[nfc]).toBeDefined();
	});

	it("refuses when a canvas text card names the file in another case", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		const d = w.deps();
		d.canvasUses = async (p) => canvasReferences('{"nodes":[{"type":"text","text":"![[A.Png]]"}]}', p);
		await expect(offloadFile("img/a.png", "private", d)).rejects.toThrow("canvas");
		expect(w.uploads).toHaveLength(0);
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("keeps the file when a mention sits in a real code span", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]] and `![[a.png]]`" };
		w.refs["img/a.png"] = ["n.md"];
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect(err).toBeInstanceOf(OffloadError);
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("saves every open editor before the final scan", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		await offloadFile("img/a.png", "private", w.deps());
		expect(w.log.indexOf("save all")).toBeGreaterThan(w.log.indexOf("process n.md"));
		expect(w.log.indexOf("save all")).toBeLessThan(w.log.indexOf("trash img/a.png"));
	});

	it("saves an open editor first, and keeps the file when its save landed over the rewrite", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]] typed" };
		w.refs["img/a.png"] = ["n.md"];
		w.savedOver["n.md"] = "![[a.png]] typed more";
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect(w.log.indexOf("save n.md")).toBeLessThan(w.log.indexOf("process n.md"));
		expect(err).toBeInstanceOf(OffloadError);
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("a synced file whose first note fails is moved back and keeps its base", async () => {
		const w = new World();
		await w.synced();
		w.notes = { "n1.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n1.md"];
		w.failProcess.add("n1.md");
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect((err as OffloadError).rewritten).toEqual([]);
		expect(w.moves[w.moves.length - 1]).toEqual({ id: "fa", folder: "img", name: "a.png" });
		expect(w.state!.base["img/a.png"]).toBeDefined();
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("keeps the file when a referencing note has no link we can rewrite", async () => {
		const w = new World();
		w.notes = { "n1.md": "![[a.png]]", "n2.md": "linked from a property only" };
		w.refs["img/a.png"] = ["n1.md", "n2.md"];
		const err = await offloadFile("img/a.png", "private", w.deps()).catch((e) => e);
		expect((err as OffloadError).rewritten).toEqual(["n1.md"]);
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("public mode revokes the new link when no note could be rewritten", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		w.failProcess.add("n.md");
		await expect(offloadFile("img/a.png", "public", w.deps())).rejects.toBeInstanceOf(OffloadError);
		expect(w.log).toContain("revoke l1");
		expect(w.log).toContain("delete new1");
		expect(w.files["img/a.png"]).toBeDefined();
	});

	it("a failed trash after the notes were rewritten reports them", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		const d = w.deps();
		d.trash = async () => { throw new Error("locked"); };
		const err = await offloadFile("img/a.png", "private", d).catch((e) => e);
		expect((err as OffloadError).rewritten).toEqual(["n.md"]);
	});

	it("refuses an attachment no note references", async () => {
		const w = new World();
		await expect(offloadFile("img/a.png", "private", w.deps())).rejects.toThrow();
		expect(w.uploads).toHaveLength(0);
	});

	it("public mode embeds a never-expiring share's download URL", async () => {
		const w = new World();
		w.notes = { "n.md": "![[a.png]]" };
		w.refs["img/a.png"] = ["n.md"];
		await offloadFile("img/a.png", "public", w.deps());
		expect(w.shares[0]).toEqual({ kind: "file", id: "new1", opts: { expiresInDays: 0 } });
		expect(w.notes["n.md"]).toBe("![a.png](https://api.dosya.dev/api/share/tok1/download?embed=1)");
	});
});

describe("uploadOffloaded (drop or paste)", () => {
	it("uploads into the offload folder and returns the link", async () => {
		const w = new World();
		const r = await uploadOffloaded("big.mov", PNG, "private", w.deps());
		expect(w.uploads[0]).toMatchObject({ folderId: "off", fileName: "big.mov", expectedVersion: 0 });
		expect(r).toEqual({ fileId: "new1", markdown: "[big.mov](https://app.dosya.dev/files?view=new1#dosya-offload)" });
	});
});

describe("bringBack", () => {
	it("bringBack restores ![[name]]", async () => {
		const w = new World();
		w.files = {};
		w.notes = { "n.md": "x [a.png](https://app.dosya.dev/files?view=fa#dosya-offload) y" };
		const r = await bringBack("fa", "n.md", w.deps());
		expect(r.path).toBe("attachments/a.png");
		expect(w.moves[0]).toEqual({ id: "fa", folder: "dir:root/attachments", name: "a.png" });
		expect(w.uploads).toHaveLength(0);
		expect(w.files["attachments/a.png"]).toBe(PNG);
		expect(w.notes["n.md"]).toBe("x ![[a.png]] y");
		expect(w.state!.base["attachments/a.png"]).toEqual({ path: "attachments/a.png", fileId: "fa", version: 4, hash: await sha256Hex(PNG), size: PNG.byteLength, localMtime: 777 });
		expect(w.state!.remoteCache["attachments/a.png"]).toMatchObject({ fileId: "fa", version: 4 });
		const order = ["pause", "move fa dir:root/attachments a.png", "download fa", "write attachments/a.png", "flush", "process n.md", "resume"].map((s) => w.log.indexOf(s));
		expect(order.every((x) => x >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(w.paused).toBe(0);
	});

	it("uses the synced folder id when the folder is already on dosya", async () => {
		const w = new World();
		w.files = {};
		w.notes = { "n.md": "[a.png](https://app.dosya.dev/files?view=fa#dosya-offload)" };
		const d = w.deps();
		d.availablePath = async () => "img/a 1.png";
		await bringBack("fa", "n.md", d);
		expect(w.moves[0]).toEqual({ id: "fa", folder: "img", name: "a 1.png" });
		expect(w.log.filter((l) => l.startsWith("createFolder"))).toEqual(["createFolder _attachments-offloaded"]);
		expect(w.notes["n.md"]).toBe("![[a 1.png]]");
	});

	it("a file already back in the vault folder only gets its link fixed", async () => {
		const w = new World();
		await w.synced();
		w.infoFolder = "img";
		w.notes = { "n.md": "[a.png](https://app.dosya.dev/files?view=fa#dosya-offload)" };
		const r = await bringBack("fa", "n.md", w.deps());
		expect(r.path).toBe("img/a.png");
		expect(w.moves).toHaveLength(0);
		expect(w.log.some((l) => l.startsWith("download"))).toBe(false);
		expect(w.notes["n.md"]).toBe("![[a.png]]");
	});

	it("refuses a file that is neither offloaded nor synced", async () => {
		const w = new World();
		w.infoFolder = "elsewhere";
		w.notes = { "n.md": "[a.png](https://app.dosya.dev/files?view=fa#dosya-offload)" };
		await expect(bringBack("fa", "n.md", w.deps())).rejects.toThrow();
		expect(w.moves).toHaveLength(0);
	});

	it("a refused move changes nothing", async () => {
		const w = new World();
		w.files = {};
		const note = "[a.png](https://app.dosya.dev/files?view=fa#dosya-offload)";
		w.notes = { "n.md": note };
		w.api.moveFile = async () => { throw new ApiError(409, "name_exists"); };
		await expect(bringBack("fa", "n.md", w.deps())).rejects.toThrow();
		expect(w.notes["n.md"]).toBe(note);
		expect(Object.keys(w.files)).toEqual([]);
		expect(w.paused).toBe(0);
	});
});

describe("saveOpenNote", () => {
	it("saves only the views showing that note", async () => {
		const saved: string[] = [];
		const view = (path: string | null) => ({ file: path ? { path } : null, save: async () => { saved.push(path ?? "-"); } });
		await saveOpenNote([view("n.md"), view("m.md"), view(null), view("n.md")], "n.md");
		expect(saved).toEqual(["n.md", "n.md"]);
		saved.length = 0;
		await saveOpenNote([view("n.md"), view("m.md"), view(null)], null);
		expect(saved).toEqual(["n.md", "m.md"]);
	});
});

describe("chooseMode", () => {
	const paid = { user: { id: "u", email: "e", name: "n" }, plan: "Pro", planId: "pro" };
	it("is private while public embeds are not ready, even with the setting on and a paid plan", () => {
		expect(PUBLIC_EMBEDS_READY).toBe(false);
		expect(chooseMode(true, paid)).toBe("private");
	});
	it("once ready: public for paid with the setting on, private otherwise", () => {
		expect(chooseMode(true, paid, true)).toBe("public");
		expect(chooseMode(false, paid, true)).toBe("private");
		expect(chooseMode(true, { ...paid, planId: "free" }, true)).toBe("private");
		expect(chooseMode(true, null, true)).toBe("private");
	});
});

describe("isFreePlan", () => {
	it("reads share limits first, then the plan id", () => {
		const me = (x: object) => ({ user: { id: "u", email: "e", name: "n" }, plan: null, planId: null, ...x });
		expect(isFreePlan(me({ share_limits: { max_active_links: 5, max_expiry_days: 7 } }))).toBe(true);
		expect(isFreePlan(me({ share_limits: { max_active_links: null, max_expiry_days: null }, planId: "free" }))).toBe(false);
		expect(isFreePlan(me({ planId: "free" }))).toBe(true);
		expect(isFreePlan(me({ planId: "pro" }))).toBe(false);
	});
});

describe("batch", () => {
	it("lists referenced non-note files over the size, biggest first", () => {
		const files = [
			{ path: "a.png", size: 10 },
			{ path: "b.png", size: 20 },
			{ path: "c.png", size: 30 },
			{ path: "big.md", size: 99 },
			{ path: "tiny.png", size: 1 },
		];
		const resolved = { "n.md": { "a.png": 1, "c.png": 2, "big.md": 1, "tiny.png": 1 }, "m.md": { "b.png": 0 } };
		expect(offloadCandidates(files, resolved, 5)).toEqual([{ path: "c.png", size: 30 }, { path: "a.png", size: 10 }]);
	});
	it("one failure does not stop the batch", async () => {
		const seen: string[] = [];
		const progress: number[] = [];
		const r = await runBatch(["a", "b", "c"], async (p) => {
			seen.push(p);
			if (p === "b") throw new Error("nope");
		}, (done) => progress.push(done));
		expect(seen).toEqual(["a", "b", "c"]);
		expect(r).toEqual({ done: ["a", "c"], failed: [{ path: "b", message: "nope" }] });
		expect(progress).toEqual([1, 2, 3]);
	});
});
