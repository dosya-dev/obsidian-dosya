import { describe, it, expect } from "vitest";
import { buildRemoteIndex } from "./remote-index";
import type { SnapshotFile, SnapshotFolder } from "../api/types";

const f = (id: string, name: string, folder_id: string | null, extra: Partial<SnapshotFile> = {}): SnapshotFile => ({
	id, name, folder_id, size_bytes: 5, current_version: 2, updated_at: 100, content_hash: "h" + id, ...extra,
});
const d = (id: string, name: string, parent_id: string | null): SnapshotFolder => ({ id, name, parent_id });

describe("buildRemoteIndex", () => {
	it("nests folders into paths", () => {
		const r = buildRemoteIndex("root", [d("a", "Daily", "root"), d("b", "2026", "a")], [f("1", "x.md", "b"), f("2", "top.md", "root")], []);
		expect([...r.entries.keys()].sort()).toEqual(["Daily/2026/x.md", "top.md"]);
		expect(r.entries.get("Daily/2026/x.md")).toEqual({ path: "Daily/2026/x.md", fileId: "1", version: 2, size: 5, hash: "h1", updatedAt: 100 });
		expect(r.folderIds.get("")).toBe("root");
		expect(r.folderIds.get("Daily/2026")).toBe("b");
	});
	it("ignores files outside root", () => {
		const r = buildRemoteIndex("root", [d("o", "Other", null)], [f("1", "x.md", "o"), f("2", "y.md", null)], []);
		expect(r.entries.size).toBe(0);
		expect(r.skipped).toEqual([]);
	});
	it("excludes _attachments-offloaded", () => {
		const r = buildRemoteIndex("root", [d("a", "_attachments-offloaded", "root"), d("b", "sub", "a"), d("c", "keep", "root")],
			[f("1", "x.png", "a"), f("2", "y.png", "b"), f("3", "k.md", "c")], ["_attachments-offloaded"]);
		expect([...r.entries.keys()]).toEqual(["keep/k.md"]);
		expect(r.folderIds.has("_attachments-offloaded")).toBe(false);
	});
	it('remote name with ":" goes to skipped, not entries', () => {
		const r = buildRemoteIndex("root", [d("a", "bad:dir", "root")], [f("1", "a:b.md", "root"), f("2", "in.md", "a"), f("3", "ok.md", "root")], []);
		expect([...r.entries.keys()]).toEqual(["ok.md"]);
		expect(r.skipped.map(({ path, reason }) => ({ path, reason }))).toEqual([
			{ path: "a:b.md", reason: "invalid-name" },
			{ path: "bad:dir/in.md", reason: "invalid-name" },
		]);
		expect(r.folderIds.has("bad:dir")).toBe(false);
	});
	it("hash_pending gives hash null", () => {
		const r = buildRemoteIndex("root", [], [f("1", "a.md", "root", { hash_pending: true }), f("2", "b.md", "root", { content_hash: undefined }), f("3", "c.md", "root", { content_hash: null })], []);
		expect(r.entries.get("a.md")!.hash).toBeNull();
		expect(r.entries.get("b.md")!.hash).toBeNull();
		expect(r.entries.get("c.md")!.hash).toBeNull();
	});
	it("normalizes NFD remote names to NFC", () => {
		const r = buildRemoteIndex("root", [], [f("1", "Çalışma.md".normalize("NFD"), "root")], []);
		expect([...r.entries.keys()]).toEqual(["Çalışma.md".normalize("NFC")]);
	});
	it("same name twice in one folder keeps the smallest id, skips the rest as duplicate", () => {
		const r = buildRemoteIndex("root", [], [f("9", "a.md", "root"), f("2", "a.md", "root"), f("5", "a.md", "root")], []);
		expect(r.entries.get("a.md")!.fileId).toBe("2");
		expect(r.entries.size).toBe(1);
		expect(r.skipped.map(({ path, reason }) => ({ path, reason }))).toEqual([{ path: "a.md", reason: "duplicate" }, { path: "a.md", reason: "duplicate" }]);
	});
	it("NFC and NFD twins collide: smallest id wins", () => {
		const nfc = "Çalışma.md".normalize("NFC");
		const r = buildRemoteIndex("root", [], [f("1", nfc.normalize("NFD"), "root"), f("0", nfc, "root")], []);
		expect(r.entries.get(nfc)!.fileId).toBe("0");
		expect(r.skipped.map(({ path, reason }) => ({ path, reason }))).toEqual([{ path: nfc, reason: "duplicate" }]);
	});
	it("duplicate folders: loser's files go to skipped", () => {
		const r = buildRemoteIndex("root", [d("b", "Dir", "root"), d("a", "Dir", "root"), d("c", "sub", "b")], [f("1", "x.md", "a"), f("2", "y.md", "b"), f("3", "z.md", "c")], []);
		expect([...r.entries.keys()]).toEqual(["Dir/x.md"]);
		expect(r.skipped.map(({ path, reason }) => ({ path, reason }))).toEqual([{ path: "Dir/y.md", reason: "duplicate" }, { path: "Dir/sub/z.md", reason: "duplicate" }]);
		expect(r.folderIds.get("Dir")).toBe("a");
		expect(r.folderIds.has("Dir/sub")).toBe(false);
	});
	it("a parent_id cycle is ignored without hanging", () => {
		const r = buildRemoteIndex("root", [d("a", "A", "b"), d("b", "B", "a")], [f("1", "x.md", "a"), f("2", "ok.md", "root")], []);
		expect([...r.entries.keys()]).toEqual(["ok.md"]);
		expect(r.skipped).toEqual([]);
	});
	it("an orphan folder whose parent is missing is ignored", () => {
		const r = buildRemoteIndex("root", [d("a", "A", "gone")], [f("1", "x.md", "a")], []);
		expect(r.entries.size).toBe(0);
		expect(r.skipped).toEqual([]);
	});
});
