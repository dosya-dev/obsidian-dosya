import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StateStore } from "./state";

function memIo(initial: string | null = null) {
	const io = {
		content: initial as string | null,
		writes: 0,
		inFlight: 0,
		maxInFlight: 0,
		delay: 0,
		async read() {
			return io.content;
		},
		async write(s: string) {
			io.inFlight++;
			io.maxInFlight = Math.max(io.maxInFlight, io.inFlight);
			if (io.delay) await new Promise((r) => setTimeout(r, io.delay));
			io.content = s;
			io.writes++;
			io.inFlight--;
		},
	};
	return io;
}
const init = { workspaceId: "w1", rootFolderId: "r1" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("StateStore", () => {
	it("load returns null when file missing", async () => {
		expect(await new StateStore(memIo()).load()).toBeNull();
	});

	it("update+flush round-trips", async () => {
		const io = memIo();
		const s = new StateStore(io);
		await s.load();
		s.reset(init);
		s.update((st) => {
			st.watermark = 5;
			st.base["a.md"] = { path: "a.md", fileId: "f", version: 1, hash: null, size: 1, localMtime: 2 };
		});
		await s.flush();
		const loaded = await new StateStore(io).load();
		expect(loaded?.watermark).toBe(5);
		expect(loaded?.base["a.md"].fileId).toBe("f");
		expect(loaded?.workspaceId).toBe("w1");
		expect(loaded?.v).toBe(1);
	});

	it("writes are coalesced within 2 s", async () => {
		const io = memIo();
		const s = new StateStore(io);
		await s.load();
		s.reset(init);
		for (let i = 0; i < 10; i++) s.update((st) => void (st.watermark = i));
		await vi.advanceTimersByTimeAsync(1999);
		expect(io.writes).toBe(0);
		await vi.advanceTimersByTimeAsync(2);
		expect(io.writes).toBe(1);
		expect(JSON.parse(io.content!).watermark).toBe(9);
	});

	it("flush writes immediately and cancels the timer", async () => {
		const io = memIo();
		const s = new StateStore(io);
		await s.load();
		s.reset(init);
		await s.flush();
		expect(io.writes).toBe(1);
		await vi.advanceTimersByTimeAsync(5000);
		expect(io.writes).toBe(1);
	});

	it("concurrent flushes serialize and the latest state wins", async () => {
		const io = memIo();
		io.delay = 100;
		const s = new StateStore(io);
		await s.load();
		s.reset(init);
		s.update((st) => void (st.watermark = 1));
		const a = s.flush();
		s.update((st) => void (st.watermark = 2));
		const b = s.flush();
		await vi.advanceTimersByTimeAsync(1000);
		await Promise.all([a, b]);
		expect(io.maxInFlight).toBe(1);
		expect(JSON.parse(io.content!).watermark).toBe(2);
	});

	it("corrupt JSON loads as null and is not overwritten until the next update", async () => {
		const io = memIo("{not json");
		const s = new StateStore(io);
		expect(await s.load()).toBeNull();
		await s.flush();
		await vi.advanceTimersByTimeAsync(5000);
		expect(io.content).toBe("{not json");
		s.reset(init);
		await s.flush();
		expect(JSON.parse(io.content!).workspaceId).toBe("w1");
	});

	it("treats v !== 1 and wrong shapes as corrupt", async () => {
		expect(await new StateStore(memIo('{"v":2}')).load()).toBeNull();
		expect(await new StateStore(memIo("[]")).load()).toBeNull();
		expect(await new StateStore(memIo("null")).load()).toBeNull();
	});

	it("update throws when there is no state", async () => {
		const s = new StateStore(memIo());
		await s.load();
		expect(() => s.update(() => {})).toThrow(/reset/);
	});

	it("reset clears everything for new ids", async () => {
		const s = new StateStore(memIo());
		await s.load();
		s.reset(init);
		s.update((st) => {
			st.watermark = 3;
			st.lastFullAt = 4;
			st.base["a"] = { path: "a", fileId: "f", version: 1, hash: null, size: 1, localMtime: 1 };
		});
		s.reset({ workspaceId: "w2", rootFolderId: "r2" });
		const st = await (async () => {
			let out: any;
			s.update((x) => void (out = x));
			return out;
		})();
		expect(st).toMatchObject({ workspaceId: "w2", rootFolderId: "r2", watermark: null, lastFullAt: null, base: {}, remoteCache: {}, remoteFolders: {}, remoteSkipped: {} });
	});

	it("current() returns the loaded state; remoteFolders round-trips", async () => {
		const io = memIo();
		const s = new StateStore(io);
		await s.load();
		expect(s.current()).toBeNull();
		s.reset(init);
		s.update((st) => void (st.remoteFolders["d1"] = { id: "d1", name: "Daily", parent_id: "r1" }));
		await s.flush();
		const t = new StateStore(io);
		await t.load();
		expect(t.current()!.remoteFolders).toEqual({ d1: { id: "d1", name: "Daily", parent_id: "r1" } });
	});

	it("a state without remoteFolders loads with {} and forces a full snapshot (lastFullAt null)", async () => {
		const raw = JSON.stringify({ v: 1, workspaceId: "w", rootFolderId: "r", watermark: 5, lastFullAt: 9, base: {}, remoteCache: {} });
		const st = await new StateStore(memIo(raw)).load();
		expect(st!.remoteFolders).toEqual({});
		expect(st!.lastFullAt).toBeNull();
		expect(st!.watermark).toBe(5);
		const bad = JSON.stringify({ v: 1, workspaceId: "w", rootFolderId: "r", watermark: 5, lastFullAt: 9, base: {}, remoteCache: {}, remoteFolders: [] });
		expect(await new StateStore(memIo(bad)).load()).toBeNull();
	});

	it("a state without remoteSkipped loads with {} and forces a full snapshot", async () => {
		const raw = JSON.stringify({ v: 1, workspaceId: "w", rootFolderId: "r", watermark: 5, lastFullAt: 9, base: {}, remoteCache: {}, remoteFolders: {} });
		const st = await new StateStore(memIo(raw)).load();
		expect(st!.remoteSkipped).toEqual({});
		expect(st!.lastFullAt).toBeNull();
		const bad = JSON.stringify({ v: 1, workspaceId: "w", rootFolderId: "r", watermark: 5, lastFullAt: 9, base: {}, remoteCache: {}, remoteFolders: {}, remoteSkipped: [] });
		expect(await new StateStore(memIo(bad)).load()).toBeNull();
	});
});

describe("StateStore.close", () => {
	it("drops the pending write and never writes again", async () => {
		vi.useFakeTimers();
		try {
			const writes: string[] = [];
			const s = new StateStore({ read: async () => null, write: async (x) => void writes.push(x) });
			s.reset({ workspaceId: "w", rootFolderId: "r" });
			s.close();
			s.update((st) => void (st.watermark = 5));
			await vi.advanceTimersByTimeAsync(10_000);
			await s.flush();
			expect(writes).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});
});
