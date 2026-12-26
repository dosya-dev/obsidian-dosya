import { describe, expect, it } from "vitest";
import { StateStore } from "../sync/state";
import { MAX_PENDING_RENAMES, RenameQueue } from "./renames";

describe("RenameQueue", () => {
	it("normalizes paths and keeps later renames until committed", () => {
		const q = new RenameQueue();
		q.add("/A\\note.md", "B/note.md");
		const snap = q.snapshot();
		q.add("x.md", "y.md");
		q.commit(snap);
		expect(q.snapshot()).toEqual([{ from: "x.md", to: "y.md" }]);
		expect(snap).toEqual([{ from: "A/note.md", to: "B/note.md" }]);
	});
	it("NFC, drops no-ops and duplicates", () => {
		const q = new RenameQueue();
		q.add("Ç.md", "D.md");
		q.add("Ç.md", "D.md");
		q.add("same.md", "same.md");
		expect(q.snapshot()).toEqual([{ from: "Ç.md", to: "D.md" }]);
	});
	it("expands a folder rename to its files", () => {
		const q = new RenameQueue();
		q.addFolder("Old", "New", ["New/a.md", "New/sub/b.md", "Other/c.md"]);
		q.add("Old/a.md", "New/a.md");
		expect(q.snapshot()).toEqual([{ from: "Old/a.md", to: "New/a.md" }, { from: "Old/sub/b.md", to: "New/sub/b.md" }]);
	});
});

describe("RenameQueue kept in the sync state", () => {
	const mem = () => {
		const io = { content: null as string | null, read: async () => io.content, write: async (s: string) => void (io.content = s) };
		return io;
	};
	it("survives an app restart and is dropped only by commit", async () => {
		const io = mem();
		const store = new StateStore(io);
		store.reset({ workspaceId: "w", rootFolderId: "r" });
		const q = new RenameQueue(store);
		q.add("a.md", "b.md");
		await store.flush();
		// The app is killed; a new instance reads the state file.
		const store2 = new StateStore(io);
		await store2.load();
		const q2 = new RenameQueue(store2);
		expect(q2.snapshot()).toEqual([{ from: "a.md", to: "b.md" }]);
		q2.add("c.md", "d.md");
		q2.commit([{ from: "a.md", to: "b.md" }]);
		expect(store2.current()!.pendingRenames).toEqual([{ from: "c.md", to: "d.md" }]);
	});
	it("holds renames in memory until a state exists, then moves them into it", () => {
		const store = new StateStore(mem());
		const q = new RenameQueue(store);
		q.add("a.md", "b.md");
		expect(q.snapshot()).toEqual([{ from: "a.md", to: "b.md" }]);
		store.reset({ workspaceId: "w", rootFolderId: "r" });
		expect(q.snapshot()).toEqual([{ from: "a.md", to: "b.md" }]);
		expect(store.current()!.pendingRenames).toEqual([{ from: "a.md", to: "b.md" }]);
	});
});

describe("RenameQueue.commit removes the exact entries a run consumed", () => {
	it("under the cap, renames added during the run survive", () => {
		const store = new StateStore({ read: async () => null, write: async () => {} });
		store.reset({ workspaceId: "w", rootFolderId: "r" });
		const q = new RenameQueue(store);
		for (let i = 0; i < MAX_PENDING_RENAMES; i++) q.add(`o${i}.md`, `n${i}.md`);
		const snap = q.snapshot();
		// During the run five more arrive; the cap trims the five oldest of the snapshot.
		for (let i = 0; i < 5; i++) q.add(`new${i}.md`, `newer${i}.md`);
		q.commit(snap);
		expect(q.snapshot()).toEqual([0, 1, 2, 3, 4].map((i) => ({ from: `new${i}.md`, to: `newer${i}.md` })));
	});
});
