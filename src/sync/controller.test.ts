import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { NetworkError } from "../api/network-error";
import { SyncController, type Timers } from "./controller";
import type { SyncOutcome } from "./run";
import { StateStore } from "./state";

const ok: SyncOutcome = { status: "ok", conflicts: [], errors: [] };
const timers: Timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("SyncController", () => {
	it("edit requests debounce to one run after 10 s", async () => {
		const runner = vi.fn(async () => ok);
		const c = new SyncController(runner, timers);
		c.request("edit");
		await vi.advanceTimersByTimeAsync(6000);
		c.request("edit");
		await vi.advanceTimersByTimeAsync(9000);
		expect(runner).not.toHaveBeenCalled();
		c.request("edit");
		await vi.advanceTimersByTimeAsync(10_000);
		expect(runner).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(runner).toHaveBeenCalledTimes(1);
	});

	it("uses the debounce the caller gives", async () => {
		const runner = vi.fn(async () => ok);
		const c = new SyncController(runner, timers, { debounceMs: () => 2000 });
		c.request("edit");
		await vi.advanceTimersByTimeAsync(2000);
		expect(runner).toHaveBeenCalledTimes(1);
	});

	it("request during run collapses to one follow-up", async () => {
		const first = deferred<SyncOutcome>();
		let calls = 0;
		const runner = vi.fn(() => (++calls === 1 ? first.promise : Promise.resolve(ok)));
		const c = new SyncController(runner, timers);
		c.request("manual");
		await vi.advanceTimersByTimeAsync(0);
		expect(c.state).toBe("syncing");
		c.request("manual");
		c.request("interval");
		c.request("resume");
		expect(runner).toHaveBeenCalledTimes(1);
		first.resolve(ok);
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(0);
		expect(runner).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(runner).toHaveBeenCalledTimes(2);
		expect(c.state).toBe("idle");
	});

	it("manual runs immediately", async () => {
		const runner = vi.fn(async () => ok);
		const c = new SyncController(runner, timers);
		c.request("edit");
		c.request("manual");
		await vi.advanceTimersByTimeAsync(0);
		expect(runner).toHaveBeenCalledTimes(1);
		// The pending edit was covered by the manual run.
		await vi.advanceTimersByTimeAsync(20_000);
		expect(runner).toHaveBeenCalledTimes(1);
	});

	it("an edit timer firing during a run becomes the follow-up", async () => {
		const first = deferred<SyncOutcome>();
		let calls = 0;
		const runner = vi.fn(() => (++calls === 1 ? first.promise : Promise.resolve(ok)));
		const c = new SyncController(runner, timers);
		c.request("startup");
		await vi.advanceTimersByTimeAsync(0);
		c.request("edit");
		await vi.advanceTimersByTimeAsync(10_000);
		expect(runner).toHaveBeenCalledTimes(1);
		first.resolve(ok);
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(0);
		expect(runner).toHaveBeenCalledTimes(2);
	});

	it("reports states: conflicts, error, offline; notifies onChange", async () => {
		const results: (() => Promise<SyncOutcome>)[] = [
			async () => ({ status: "ok", conflicts: ["a.md", "b.md"], errors: [] }),
			async () => ({ status: "partial", conflicts: [], errors: [{ path: "x.md", message: "boom" }] }),
			async () => { throw new NetworkError(new Error("net::ERR_INTERNET_DISCONNECTED")); },
			async () => { throw new ApiError(500, "server"); },
			async () => { const e = new Error("sdk wrapper"); (e as any).cause = new NetworkError(new Error("x")); throw e; },
		];
		let i = 0;
		const c = new SyncController(() => results[i++](), timers);
		const seen: string[] = [];
		const off = c.onChange(() => seen.push(c.state));
		const step = async () => { c.request("manual"); await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(0); };
		await step();
		expect(c.state).toBe("conflicts");
		expect(c.conflictCount).toBe(2);
		await step();
		expect(c.state).toBe("error");
		await step();
		expect(c.state).toBe("offline");
		await step();
		expect(c.state).toBe("error");
		expect(c.lastError).toBeInstanceOf(ApiError);
		await step();
		expect(c.state).toBe("offline");
		expect(seen).toContain("syncing");
		off();
		const n = seen.length;
		await step();
		expect(seen.length).toBe(n);
	});

	it("progress is kept while syncing", async () => {
		const d = deferred<SyncOutcome>();
		const c = new SyncController(() => d.promise, timers);
		c.request("manual");
		await vi.advanceTimersByTimeAsync(0);
		c.reportProgress(120, 3400);
		expect(c.progress).toEqual({ done: 120, total: 3400 });
		d.resolve(ok);
		await vi.advanceTimersByTimeAsync(0);
		expect(c.progress).toBeNull();
	});

	it("dispose stops pending and future runs", async () => {
		const runner = vi.fn(async () => ok);
		const c = new SyncController(runner, timers);
		c.request("edit");
		c.dispose();
		c.request("manual");
		await vi.advanceTimersByTimeAsync(20_000);
		expect(runner).not.toHaveBeenCalled();
	});

	it("pause waits for the run in flight and holds new runs until resume", async () => {
		const first = deferred<SyncOutcome>();
		let calls = 0;
		const runner = vi.fn(() => (++calls === 1 ? first.promise : Promise.resolve(ok)));
		const c = new SyncController(runner, timers);
		c.request("manual");
		await vi.advanceTimersByTimeAsync(0);
		let paused = false;
		const p = c.pause().then(() => { paused = true; });
		await vi.advanceTimersByTimeAsync(0);
		expect(paused).toBe(false);
		first.resolve(ok);
		await p;
		expect(paused).toBe(true);
		c.request("manual");
		c.request("interval");
		c.request("edit");
		await vi.advanceTimersByTimeAsync(30_000);
		expect(runner).toHaveBeenCalledTimes(1);
		c.resume();
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(0);
		expect(runner).toHaveBeenCalledTimes(2);
	});

	it("a vault folder change during a run: no old-run base lands in the new state", async () => {
		const store = new StateStore({ read: async () => null, write: async () => {} });
		store.reset({ workspaceId: "ws", rootFolderId: "old" });
		const gate = deferred<void>();
		const runner = async () => {
			// The old run keeps recording bases for old-folder files until it finishes.
			await gate.promise;
			store.update((s) => void (s.base["a.md"] = { path: "a.md", fileId: "old-file", version: 1, hash: null, size: 1, localMtime: 1 }));
			return ok;
		};
		const c = new SyncController(runner, timers);
		c.request("manual");
		await vi.advanceTimersByTimeAsync(0);
		// What the plugin does on a folder change: pause, reset, flush, resume.
		const change = (async () => {
			await c.pause();
			try {
				store.reset({ workspaceId: "ws", rootFolderId: "new" });
				await store.flush();
			} finally {
				c.resume();
			}
		})();
		await vi.advanceTimersByTimeAsync(0);
		gate.resolve();
		await change;
		expect(store.current()!.rootFolderId).toBe("new");
		expect(store.current()!.base).toEqual({});
	});

	it("cancel flags the run and stops future runs; idle waits for the run", async () => {
		const d = deferred<SyncOutcome>();
		const runner = vi.fn(() => d.promise);
		const c = new SyncController(runner, timers);
		c.request("manual");
		await vi.advanceTimersByTimeAsync(0);
		c.cancel();
		expect(c.isCancelled()).toBe(true);
		let idle = false;
		void c.idle().then(() => { idle = true; });
		await vi.advanceTimersByTimeAsync(0);
		expect(idle).toBe(false);
		d.resolve({ status: "cancelled", conflicts: [], errors: [] });
		await vi.advanceTimersByTimeAsync(0);
		expect(idle).toBe(true);
		c.request("manual");
		await vi.advanceTimersByTimeAsync(0);
		expect(runner).toHaveBeenCalledTimes(1);
	});
});
