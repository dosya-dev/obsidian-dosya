import { describe, expect, it } from "vitest";
import { deleteThreshold, plan } from "./plan";
import type { Action, BaseEntry, LocalEntry, PlanInput, RemoteEntry } from "./types";

// Base: Note.md synced at version 3, hash "h1", 10 bytes, local mtime 1000.
const B = (path = "Note.md", over: Partial<BaseEntry> = {}): BaseEntry => ({
	path,
	fileId: `id-${path}`,
	version: 3,
	hash: "h1",
	size: 10,
	localMtime: 1000,
	...over,
});
const L = (path = "Note.md", over: Partial<LocalEntry> = {}): LocalEntry => ({
	path,
	size: 10,
	mtime: 1000,
	...over,
});
const R = (path = "Note.md", over: Partial<RemoteEntry> = {}): RemoteEntry => ({
	path,
	fileId: `id-${path}`,
	version: 3,
	size: 10,
	hash: "h1",
	updatedAt: 5000,
	...over,
});

// Local edit: size changed. Local edit, same size: mtime moved and hash differs.
const localEdited = (path = "Note.md", hash?: string) => L(path, { size: 12, mtime: 2000, hash });
const remoteEdited = (path = "Note.md", hash: string | null = "h2") =>
	R(path, { version: 4, size: 12, hash });

const toMap = <T extends { path: string }>(xs: T[]) => new Map(xs.map((x) => [x.path, x]));
const input = (p: {
	local?: LocalEntry[];
	remote?: RemoteEntry[];
	base?: BaseEntry[];
	firstSync?: boolean;
	remoteTruncated?: boolean;
	localRenames?: { from: string; to: string }[];
}): PlanInput => ({
	local: toMap(p.local ?? []),
	remote: toMap(p.remote ?? []),
	base: toMap(p.base ?? []),
	firstSync: p.firstSync ?? false,
	remoteTruncated: p.remoteTruncated ?? false,
	localRenames: p.localRenames ?? [],
});
const actions = (p: Parameters<typeof input>[0]): Action[] => plan(input(p)).actions;

describe("plan: decision table (spec 5.2)", () => {
	it("local unchanged, remote unchanged → nothing", () => {
		expect(actions({ local: [L()], remote: [R()], base: [B()] })).toEqual([]);
	});

	it("local unchanged (mtime moved, same hash), remote unchanged → nothing", () => {
		expect(actions({ local: [L("Note.md", { mtime: 9999, hash: "h1" })], remote: [R()], base: [B()] })).toEqual([]);
	});

	it("local changed, remote unchanged → upload with expectedVersion = base.version", () => {
		expect(actions({ local: [localEdited()], remote: [R()], base: [B()] })).toEqual([
			{ kind: "upload", path: "Note.md", fileId: "id-Note.md", expectedVersion: 3 },
		]);
	});

	it("local changed (same size, mtime moved, hash differs), remote unchanged → upload", () => {
		expect(actions({ local: [L("Note.md", { mtime: 2000, hash: "hX" })], remote: [R()], base: [B()] })).toEqual([
			{ kind: "upload", path: "Note.md", fileId: "id-Note.md", expectedVersion: 3 },
		]);
	});

	it("local same size, mtime moved, hash missing → treated as changed (upload)", () => {
		expect(actions({ local: [L("Note.md", { mtime: 2000 })], remote: [R()], base: [B()] })).toEqual([
			{ kind: "upload", path: "Note.md", fileId: "id-Note.md", expectedVersion: 3 },
		]);
	});

	it("local unchanged, remote changed → download", () => {
		expect(actions({ local: [L()], remote: [remoteEdited()], base: [B()] })).toEqual([
			{ kind: "download", path: "Note.md", fileId: "id-Note.md", version: 4 },
		]);
	});

	it("local unchanged, remote replaced by a different file at the same path → download the new file", () => {
		expect(actions({ local: [L()], remote: [R("Note.md", { fileId: "other", version: 3 })], base: [B()] })).toEqual([
			{ kind: "download", path: "Note.md", fileId: "other", version: 3 },
		]);
	});

	it("local deleted, remote replaced by a different file at the same path → download, never delete it", () => {
		expect(actions({ remote: [R("Note.md", { fileId: "other", version: 3 })], base: [B()] })).toEqual([
			{ kind: "download", path: "Note.md", fileId: "other", version: 3 },
		]);
	});

	it("both changed, same hash → linkBase", () => {
		expect(actions({ local: [localEdited("Note.md", "h2")], remote: [remoteEdited()], base: [B()] })).toEqual([
			{ kind: "linkBase", path: "Note.md", fileId: "id-Note.md", version: 4, hash: "h2", size: 12 },
		]);
	});

	it("both changed, different hash → conflict", () => {
		expect(actions({ local: [localEdited("Note.md", "h9")], remote: [remoteEdited()], base: [B()] })).toEqual([
			{ kind: "conflict", path: "Note.md", fileId: "id-Note.md", remoteVersion: 4 },
		]);
	});

	it("both changed, local hash unknown → conflict", () => {
		expect(actions({ local: [localEdited("Note.md")], remote: [remoteEdited()], base: [B()] })).toEqual([
			{ kind: "conflict", path: "Note.md", fileId: "id-Note.md", remoteVersion: 4 },
		]);
	});

	it("both changed, remote hash null → conflict", () => {
		expect(actions({ local: [localEdited("Note.md", "h2")], remote: [remoteEdited("Note.md", null)], base: [B()] })).toEqual([
			{ kind: "conflict", path: "Note.md", fileId: "id-Note.md", remoteVersion: 4 },
		]);
	});

	it("local deleted, remote unchanged → deleteRemote", () => {
		const r = plan(input({ remote: [R()], base: [B()] }));
		expect(r.actions).toEqual([{ kind: "deleteRemote", path: "Note.md", fileId: "id-Note.md" }]);
		expect(r.deleteCount).toBe(1);
	});

	it("local unchanged, remote deleted → trashLocal", () => {
		const r = plan(input({ local: [L()], base: [B()] }));
		expect(r.actions).toEqual([{ kind: "trashLocal", path: "Note.md" }]);
		expect(r.deleteCount).toBe(1);
	});

	it("local deleted, remote changed → download", () => {
		expect(actions({ remote: [remoteEdited()], base: [B()] })).toEqual([
			{ kind: "download", path: "Note.md", fileId: "id-Note.md", version: 4 },
		]);
	});

	it("local changed, remote deleted → upload with fileId null", () => {
		expect(actions({ local: [localEdited()], base: [B()] })).toEqual([
			{ kind: "upload", path: "Note.md", fileId: null, expectedVersion: null },
		]);
	});

	it("local deleted, remote deleted → dropBase", () => {
		const r = plan(input({ base: [B()] }));
		expect(r.actions).toEqual([{ kind: "dropBase", path: "Note.md" }]);
		expect(r.deleteCount).toBe(0);
	});

	it("new local only → upload with fileId null", () => {
		expect(actions({ local: [L("New.md")] })).toEqual([
			{ kind: "upload", path: "New.md", fileId: null, expectedVersion: null },
		]);
	});

	it("new remote only → download", () => {
		expect(actions({ remote: [R("New.md", { version: 1 })] })).toEqual([
			{ kind: "download", path: "New.md", fileId: "id-New.md", version: 1 },
		]);
	});

	it("new on both sides, same hash → linkBase", () => {
		expect(actions({ local: [L("New.md", { hash: "h1" })], remote: [R("New.md")] })).toEqual([
			{ kind: "linkBase", path: "New.md", fileId: "id-New.md", version: 3, hash: "h1", size: 10 },
		]);
	});

	it("new on both sides, different hash → conflict", () => {
		expect(actions({ local: [L("New.md", { hash: "h9" })], remote: [R("New.md")] })).toEqual([
			{ kind: "conflict", path: "New.md", fileId: "id-New.md", remoteVersion: 3 },
		]);
	});

	it("new on both sides, local hash missing → conflict (never assumed equal)", () => {
		expect(actions({ local: [L("New.md")], remote: [R("New.md")] })).toEqual([
			{ kind: "conflict", path: "New.md", fileId: "id-New.md", remoteVersion: 3 },
		]);
	});

	it("new on both sides, remote hash null → conflict", () => {
		expect(actions({ local: [L("New.md", { hash: "h1" })], remote: [R("New.md", { hash: null })] })).toEqual([
			{ kind: "conflict", path: "New.md", fileId: "id-New.md", remoteVersion: 3 },
		]);
	});
});

describe("plan: truncated remote", () => {
	it("remoteTruncated suppresses remote deletes", () => {
		const r = plan(input({ local: [L()], base: [B()], remoteTruncated: true }));
		expect(r.actions).toEqual([]);
		expect(r.deleteCount).toBe(0);
	});

	it("remoteTruncated: base path missing remotely + local edit → upload against the base version", () => {
		expect(actions({ local: [localEdited()], base: [B()], remoteTruncated: true })).toEqual([
			{ kind: "upload", path: "Note.md", fileId: "id-Note.md", expectedVersion: 3 },
		]);
	});

	it("remoteTruncated: base path missing remotely + local delete → deferred, no action", () => {
		expect(actions({ base: [B()], remoteTruncated: true })).toEqual([]);
	});

	it("firstSync + remoteTruncated: no deletes, unlisted base paths left alone, listed paths still copied", () => {
		const r = plan(
			input({
				firstSync: true,
				remoteTruncated: true,
				local: [L("Kept.md"), L("Local.md")],
				remote: [R("Remote.md")],
				base: [B("Kept.md"), B("Gone.md")],
			}),
		);
		expect(r.actions).toEqual([
			{ kind: "upload", path: "Local.md", fileId: null, expectedVersion: null },
			{ kind: "download", path: "Remote.md", fileId: "id-Remote.md", version: 3 },
		]);
		expect(r.deleteCount).toBe(0);
	});

	it("remoteTruncated still applies changes for paths that are listed", () => {
		expect(actions({ local: [L()], remote: [remoteEdited()], base: [B()], remoteTruncated: true })).toEqual([
			{ kind: "download", path: "Note.md", fileId: "id-Note.md", version: 4 },
		]);
	});
});

describe("plan: first sync", () => {
	it("firstSync never deletes", () => {
		const r = plan(
			input({
				firstSync: true,
				local: [L("OnlyBaseLocal.md")],
				remote: [R("OnlyBaseRemote.md")],
				base: [B("OnlyBaseLocal.md"), B("OnlyBaseRemote.md")],
			}),
		);
		expect(r.actions.some((a) => a.kind === "deleteRemote" || a.kind === "trashLocal")).toBe(false);
		expect(r.deleteCount).toBe(0);
		expect(r.actions).toEqual([
			{ kind: "upload", path: "OnlyBaseLocal.md", fileId: null, expectedVersion: null },
			{ kind: "download", path: "OnlyBaseRemote.md", fileId: "id-OnlyBaseRemote.md", version: 3 },
		]);
	});

	it("firstSync same hash links", () => {
		expect(actions({ firstSync: true, local: [L("A.md", { hash: "h1" })], remote: [R("A.md")] })).toEqual([
			{ kind: "linkBase", path: "A.md", fileId: "id-A.md", version: 3, hash: "h1", size: 10 },
		]);
	});

	it("firstSync copies one-sided paths and conflicts on different content", () => {
		expect(
			actions({
				firstSync: true,
				local: [L("Local.md"), L("Both.md", { hash: "hL" })],
				remote: [R("Remote.md"), R("Both.md", { hash: "hR" })],
			}),
		).toEqual([
			{ kind: "upload", path: "Local.md", fileId: null, expectedVersion: null },
			{ kind: "download", path: "Remote.md", fileId: "id-Remote.md", version: 3 },
			{ kind: "conflict", path: "Both.md", fileId: "id-Both.md", remoteVersion: 3 },
		]);
	});
});

describe("plan: local renames", () => {
	it("local rename → renameRemote keeps fileId", () => {
		expect(
			actions({ local: [L("New.md")], remote: [R("Old.md")], base: [B("Old.md")], localRenames: [{ from: "Old.md", to: "New.md" }] }),
		).toEqual([{ kind: "renameRemote", from: "Old.md", to: "New.md", fileId: "id-Old.md" }]);
	});

	it("local rename + edit → renameRemote then upload", () => {
		expect(
			actions({
				local: [localEdited("New.md")],
				remote: [R("Old.md")],
				base: [B("Old.md")],
				localRenames: [{ from: "Old.md", to: "New.md" }],
			}),
		).toEqual([
			{ kind: "renameRemote", from: "Old.md", to: "New.md", fileId: "id-Old.md" },
			{ kind: "upload", path: "New.md", fileId: "id-Old.md", expectedVersion: 3 },
		]);
	});

	it("local rename while remote edited → renameRemote then download", () => {
		expect(
			actions({
				local: [L("New.md")],
				remote: [remoteEdited("Old.md")],
				base: [B("Old.md")],
				localRenames: [{ from: "Old.md", to: "New.md" }],
			}),
		).toEqual([
			{ kind: "renameRemote", from: "Old.md", to: "New.md", fileId: "id-Old.md" },
			{ kind: "download", path: "New.md", fileId: "id-Old.md", version: 4 },
		]);
	});

	it("local rename + edit while remote edited → renameRemote then conflict", () => {
		expect(
			actions({
				local: [localEdited("New.md", "h9")],
				remote: [remoteEdited("Old.md")],
				base: [B("Old.md")],
				localRenames: [{ from: "Old.md", to: "New.md" }],
			}),
		).toEqual([
			{ kind: "renameRemote", from: "Old.md", to: "New.md", fileId: "id-Old.md" },
			{ kind: "conflict", path: "New.md", fileId: "id-Old.md", remoteVersion: 4 },
		]);
	});

	it("local rename while remote deleted → upload new file and drop the old base", () => {
		expect(
			actions({ local: [L("New.md")], base: [B("Old.md")], localRenames: [{ from: "Old.md", to: "New.md" }] }),
		).toEqual([
			{ kind: "upload", path: "New.md", fileId: null, expectedVersion: null },
			{ kind: "dropBase", path: "Old.md" },
		]);
	});

	it("case-only local rename Note.md→note.md → renameRemote", () => {
		const r = plan(
			input({ local: [L("note.md")], remote: [R("Note.md")], base: [B("Note.md")], localRenames: [{ from: "Note.md", to: "note.md" }] }),
		);
		expect(r.actions).toEqual([{ kind: "renameRemote", from: "Note.md", to: "note.md", fileId: "id-Note.md" }]);
		expect(r.deleteCount).toBe(0);
	});

	it("local rename onto a path that exists remotely as a different file → conflict at the target, no rename", () => {
		expect(
			actions({
				local: [L("New.md")],
				remote: [R("Old.md"), R("New.md", { version: 7 })],
				base: [B("Old.md")],
				localRenames: [{ from: "Old.md", to: "New.md" }],
			}),
		).toEqual([
			{ kind: "conflict", path: "New.md", fileId: "id-New.md", remoteVersion: 7 },
			{ kind: "deleteRemote", path: "Old.md", fileId: "id-Old.md" },
		]);
	});

	it("local rename with no base for from → the target is a plain new upload", () => {
		expect(actions({ local: [L("New.md")], localRenames: [{ from: "Old.md", to: "New.md" }] })).toEqual([
			{ kind: "upload", path: "New.md", fileId: null, expectedVersion: null },
		]);
	});
});

describe("plan: remote renames", () => {
	it("remote rename → renameLocal", () => {
		expect(actions({ local: [L("Old.md")], remote: [R("New.md", { fileId: "id-Old.md" })], base: [B("Old.md")] })).toEqual([
			{ kind: "renameLocal", from: "Old.md", to: "New.md" },
		]);
	});

	it("remote rename + remote edit → renameLocal then download", () => {
		expect(
			actions({ local: [L("Old.md")], remote: [R("New.md", { fileId: "id-Old.md", version: 4 })], base: [B("Old.md")] }),
		).toEqual([
			{ kind: "renameLocal", from: "Old.md", to: "New.md" },
			{ kind: "download", path: "New.md", fileId: "id-Old.md", version: 4 },
		]);
	});

	it("remote rename while local edited → keep the edit as a new upload and download the moved file", () => {
		expect(
			actions({ local: [localEdited("Old.md")], remote: [R("New.md", { fileId: "id-Old.md" })], base: [B("Old.md")] }),
		).toEqual([
			{ kind: "upload", path: "Old.md", fileId: null, expectedVersion: null },
			{ kind: "download", path: "New.md", fileId: "id-Old.md", version: 3 },
		]);
	});
});

describe("plan: case clash", () => {
	it("two remote names differing by case → one skip case-clash", () => {
		expect(actions({ remote: [R("Note.md"), R("note.md")] })).toEqual([
			{ kind: "download", path: "Note.md", fileId: "id-Note.md", version: 3 },
			{ kind: "skip", path: "note.md", reason: "case-clash" },
		]);
	});

	it("case clash keeps the path that matches the base", () => {
		expect(actions({ local: [L("note.md")], remote: [R("Note.md"), R("note.md")], base: [B("note.md")] })).toEqual([
			{ kind: "skip", path: "Note.md", reason: "case-clash" },
		]);
	});
});

describe("plan: case clash × base/local", () => {
	it("skipped variant in base, local unchanged → only skip", () => {
		expect(
			actions({
				local: [L("Note.md"), L("note.md")],
				remote: [R("Note.md"), R("note.md")],
				base: [B("Note.md"), B("note.md")],
			}),
		).toEqual([{ kind: "skip", path: "note.md", reason: "case-clash" }]);
	});

	it("skipped variant in base, local edited → only skip", () => {
		expect(
			actions({
				local: [L("Note.md"), localEdited("note.md")],
				remote: [R("Note.md"), R("note.md")],
				base: [B("Note.md"), B("note.md")],
			}),
		).toEqual([{ kind: "skip", path: "note.md", reason: "case-clash" }]);
	});

	it("case-only local rename onto a skipped remote variant → only skip, no delete", () => {
		const r = plan(
			input({
				local: [L("note.md")],
				remote: [R("Note.md"), R("note.md")],
				base: [B("Note.md")],
				localRenames: [{ from: "Note.md", to: "note.md" }],
			}),
		);
		expect(r.actions).toEqual([{ kind: "skip", path: "note.md", reason: "case-clash" }]);
		expect(r.deleteCount).toBe(0);
	});

	it("local rename whose remote file sits at a skipped variant → renameRemote, never a fileId-less upload", () => {
		expect(
			actions({
				local: [L("B.md")],
				remote: [R("C.md", { fileId: "other" }), R("c.md", { fileId: "id-A.md" })],
				base: [B("A.md")],
				localRenames: [{ from: "A.md", to: "B.md" }],
			}),
		).toEqual([
			{ kind: "renameRemote", from: "A.md", to: "B.md", fileId: "id-A.md" },
			{ kind: "download", path: "C.md", fileId: "other", version: 3 },
			{ kind: "skip", path: "c.md", reason: "case-clash" },
		]);
	});
});

describe("plan: local vs remote case mismatch", () => {
	it("firstSync local note.md vs remote Note.md, same hash → one linkBase, no upload + download", () => {
		expect(actions({ firstSync: true, local: [L("note.md", { hash: "h1" })], remote: [R("Note.md")] })).toEqual([
			{ kind: "linkBase", path: "note.md", fileId: "id-Note.md", version: 3, hash: "h1", size: 10 },
		]);
	});

	it("firstSync local note.md vs remote Note.md, unknown hash → one conflict", () => {
		expect(actions({ firstSync: true, local: [L("note.md")], remote: [R("Note.md")] })).toEqual([
			{ kind: "conflict", path: "note.md", fileId: "id-Note.md", remoteVersion: 3 },
		]);
	});

	it("case-only rename made outside Obsidian (no rename hint) → renameRemote, no delete", () => {
		const r = plan(input({ local: [L("note.md")], remote: [R("Note.md")], base: [B("Note.md")] }));
		expect(r.actions).toEqual([{ kind: "renameRemote", from: "Note.md", to: "note.md", fileId: "id-Note.md" }]);
		expect(r.deleteCount).toBe(0);
	});
});

describe("plan: rename chains", () => {
	it("chain A→B→C → one renameRemote A→C keeping fileId", () => {
		const r = plan(
			input({
				local: [L("C.md")],
				remote: [R("A.md")],
				base: [B("A.md")],
				localRenames: [
					{ from: "A.md", to: "B.md" },
					{ from: "B.md", to: "C.md" },
				],
			}),
		);
		expect(r.actions).toEqual([{ kind: "renameRemote", from: "A.md", to: "C.md", fileId: "id-A.md" }]);
		expect(r.deleteCount).toBe(0);
	});

	it("rename and back A→B→A → nothing", () => {
		expect(
			actions({
				local: [L("A.md")],
				remote: [R("A.md")],
				base: [B("A.md")],
				localRenames: [
					{ from: "A.md", to: "B.md" },
					{ from: "B.md", to: "A.md" },
				],
			}),
		).toEqual([]);
	});

	it("swap A↔B → two uploads with expectedVersion, zero deletes", () => {
		const r = plan(
			input({
				local: [L("A.md", { size: 20 }), L("B.md")],
				remote: [R("A.md"), R("B.md", { version: 5 })],
				base: [B("A.md"), B("B.md", { version: 5, size: 20 })],
				localRenames: [
					{ from: "A.md", to: "tmp.md" },
					{ from: "B.md", to: "A.md" },
					{ from: "tmp.md", to: "B.md" },
				],
			}),
		);
		expect(r.actions).toEqual([
			{ kind: "upload", path: "A.md", fileId: "id-A.md", expectedVersion: 3 },
			{ kind: "upload", path: "B.md", fileId: "id-B.md", expectedVersion: 5 },
		]);
		expect(r.deleteCount).toBe(0);
	});
});

describe("plan: local paths already taken on the remote", () => {
	it("shift B→C + A→B onto an existing remote C.md → conflict at C.md, no fileId-less upload", () => {
		const r = plan(
			input({
				local: [L("B.md", { size: 20 }), L("C.md")],
				remote: [R("A.md"), R("B.md", { version: 5 }), R("C.md", { fileId: "other", version: 8 })],
				base: [B("A.md"), B("B.md", { version: 5 })],
				localRenames: [
					{ from: "B.md", to: "C.md" },
					{ from: "A.md", to: "B.md" },
				],
			}),
		);
		expect(r.actions).toContainEqual({ kind: "conflict", path: "C.md", fileId: "other", remoteVersion: 8 });
		expect(r.actions.some((a) => a.kind === "upload" && a.fileId === null)).toBe(false);
	});

	it("remote case clash with an unbased local variant → keeper is the local spelling, conflict, no download over it", () => {
		const acts = actions({
			local: [L("note.md", { hash: "hX" })],
			remote: [R("Note.md"), R("note.md")],
		});
		expect(acts).toEqual([
			{ kind: "conflict", path: "note.md", fileId: "id-note.md", remoteVersion: 3 },
			{ kind: "skip", path: "Note.md", reason: "case-clash" },
		]);
	});

	it("remote case clash with an unbased local variant, same hash → linkBase", () => {
		expect(actions({ local: [L("note.md", { hash: "h1" })], remote: [R("Note.md"), R("note.md")] })).toEqual([
			{ kind: "linkBase", path: "note.md", fileId: "id-note.md", version: 3, hash: "h1", size: 10 },
			{ kind: "skip", path: "Note.md", reason: "case-clash" },
		]);
	});

	it("remote case clash, local spelled a third way → keeper paired with it (conflict), no download", () => {
		const acts = actions({ local: [L("NOTE.md")], remote: [R("Note.md"), R("note.md")] });
		expect(acts).toEqual([
			{ kind: "conflict", path: "NOTE.md", fileId: "id-Note.md", remoteVersion: 3 },
			{ kind: "skip", path: "note.md", reason: "case-clash" },
		]);
		expect(acts.some((a) => a.kind === "download")).toBe(false);
	});
});

describe("plan: ordering and delete counting", () => {
	it("actions are sorted by kind order then path", () => {
		const r = plan(
			input({
				local: [L("z.md"), L("a.md"), L("Keep.md")],
				remote: [R("Gone.md"), R("Keep.md"), R("y.md"), R("Y.md")],
				base: [B("Gone.md"), B("Keep.md"), B("Trash.md")],
			}),
		);
		// Trash.md: base only → dropBase. Gone.md: local deleted → deleteRemote.
		expect(r.actions.map((a) => a.kind)).toEqual(["upload", "upload", "download", "dropBase", "deleteRemote", "skip"]);
		expect(r.actions.slice(0, 2).map((a) => (a as { path: string }).path)).toEqual(["a.md", "z.md"]);
	});

	it("needsDeleteConfirmation follows deleteThreshold over base size", () => {
		const base = Array.from({ length: 100 }, (_, i) => B(`n${String(i).padStart(3, "0")}.md`));
		const remote = base.map((b) => R(b.path));
		const elevenGone = plan(input({ base, remote, local: base.slice(11).map((b) => L(b.path)) }));
		expect(elevenGone.deleteCount).toBe(11);
		expect(elevenGone.needsDeleteConfirmation).toBe(true);
		const tenGone = plan(input({ base, remote, local: base.slice(10).map((b) => L(b.path)) }));
		expect(tenGone.deleteCount).toBe(10);
		expect(tenGone.needsDeleteConfirmation).toBe(false);
	});

	it("deleteThreshold(100, 11) true, (100, 10) false, (1000, 21) true, (5, 1) true", () => {
		expect(deleteThreshold(100, 11)).toBe(true);
		expect(deleteThreshold(100, 10)).toBe(false);
		expect(deleteThreshold(1000, 21)).toBe(true);
		expect(deleteThreshold(1000, 20)).toBe(false);
		expect(deleteThreshold(5, 1)).toBe(true);
		expect(deleteThreshold(5, 0)).toBe(false);
	});
});

describe("plan: held paths", () => {
	const held = (p: Parameters<typeof input>[0], paths: string[]) => plan({ ...input(p), held: new Set(paths) }).actions;
	it("a held based path missing remotely is never trashed, dropped or deleted", () => {
		expect(held({ local: [L()], base: [B()] }, ["Note.md"])).toEqual([]);
		expect(held({ base: [B()] }, ["Note.md"])).toEqual([]);
		expect(held({ remote: [R()], base: [B()] }, ["Note.md"])).toEqual([]);
	});
	it("a local edit of a held based path uploads against the base version", () => {
		expect(held({ local: [localEdited()], base: [B()] }, ["Note.md"])).toEqual([{ kind: "upload", path: "Note.md", fileId: "id-Note.md", expectedVersion: 3 }]);
	});
});

describe("plan: renames found by hash", () => {
	it("a based path gone locally + one unbased local file with its size and hash → renameRemote", () => {
		expect(actions({ local: [L("New.md", { hash: "h1" })], remote: [R()], base: [B()] })).toEqual([
			{ kind: "renameRemote", from: "Note.md", to: "New.md", fileId: "id-Note.md" },
		]);
	});
	it("not when two local files match (ambiguous)", () => {
		const out = actions({ local: [L("A.md", { hash: "h1" }), L("B.md", { hash: "h1" })], remote: [R()], base: [B()] });
		expect(out.some((a) => a.kind === "renameRemote")).toBe(false);
	});
	it("not when dosya already has a file at the new path", () => {
		const out = actions({ local: [L("New.md", { hash: "h1" })], remote: [R(), R("New.md", { fileId: "other", hash: "h1" })], base: [B()] });
		expect(out.some((a) => a.kind === "renameRemote")).toBe(false);
	});
	it("not when the hash differs or the base hash is unknown", () => {
		expect(actions({ local: [L("New.md", { hash: "zz" })], remote: [R()], base: [B()] }).some((a) => a.kind === "renameRemote")).toBe(false);
		expect(actions({ local: [L("New.md", { hash: "h1" })], remote: [R()], base: [B("Note.md", { hash: null })] }).some((a) => a.kind === "renameRemote")).toBe(false);
	});
});

describe("plan: stale pending renames never swallow a later rename", () => {
	it("A→B already applied (base at B) + B→C → renameRemote B→C, no delete, no new upload", () => {
		expect(
			actions({
				local: [L("C.md")],
				remote: [R("B.md", { fileId: "id-B.md" })],
				base: [B("B.md")],
				localRenames: [
					{ from: "A.md", to: "B.md" },
					{ from: "B.md", to: "C.md" },
				],
			}),
		).toEqual([{ kind: "renameRemote", from: "B.md", to: "C.md", fileId: "id-B.md" }]);
	});
	it("A→B not yet applied (base at A) + B→C still collapses to A→C", () => {
		expect(
			actions({
				local: [L("C.md")],
				remote: [R("A.md")],
				base: [B("A.md")],
				localRenames: [
					{ from: "A.md", to: "B.md" },
					{ from: "B.md", to: "C.md" },
				],
			}),
		).toEqual([{ kind: "renameRemote", from: "A.md", to: "C.md", fileId: "id-A.md" }]);
	});
});
