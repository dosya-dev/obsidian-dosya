import { describe, expect, it } from "vitest";
import { SELF_WRITE_TTL_MS, SelfWrites } from "./self-writes";
import { caseRenameTempPath, type LocalVault } from "../sync/local";


const noop: LocalVault = {
	list: async () => [], read: async () => new ArrayBuffer(0), write: async () => ({ size: 0, mtime: 0 }),
	rename: async () => {}, trash: async () => {}, mkdirp: async () => {}, rmdir: async () => {},
};

describe("SelfWrites", () => {
	it("marks the paths the wrapped vault changes, for a while", async () => {
		let t = 1000;
		const s = new SelfWrites(() => t);
		const v = s.wrap(noop);
		await v.write("a/b.md", new ArrayBuffer(1));
		await v.trash("gone.md");
		expect(s.isSelf("a/b.md")).toBe(true);
		expect(s.isSelf("gone.md")).toBe(true);
		expect(s.isSelf("user.md")).toBe(false);
		t += SELF_WRITE_TTL_MS + 1;
		expect(s.isSelf("a/b.md")).toBe(false);
	});

	it("an engine rename is matched only by its exact pair", async () => {
		const s = new SelfWrites(() => 0);
		await s.wrap(noop).rename("Old/a.md", "New/a.md");
		expect(s.isSelfRename("Old/a.md", "New/a.md")).toBe(true);
		// The user renaming the same file on, or a child of it, is a real rename.
		expect(s.isSelfRename("New/a.md", "New/b.md")).toBe(false);
		expect(s.isSelfRename("Old/a.md", "Elsewhere/a.md")).toBe(false);
	});

	it("a user rename of a file the engine just wrote is never suppressed", async () => {
		const s = new SelfWrites(() => 0);
		await s.wrap(noop).write("note.md", new ArrayBuffer(1));
		expect(s.isSelfRename("note.md", "renamed.md")).toBe(false);
	});

	it("a case-only engine rename covers its two steps through the temp name", async () => {
		const s = new SelfWrites(() => 0);
		await s.wrap(noop).rename("Note.md", "note.md");
		const tmp = caseRenameTempPath("Note.md");
		expect(s.isSelfRename("Note.md", tmp)).toBe(true);
		expect(s.isSelfRename(tmp, "note.md")).toBe(true);
		expect(s.isSelfRename(tmp, "Note.md")).toBe(true);
		// Not a blanket pass for the file: a different user rename still counts.
		expect(s.isSelfRename("Note.md", "Other.md")).toBe(false);
		expect(s.isSelfRename(tmp, "Other.md")).toBe(false);
	});
});
