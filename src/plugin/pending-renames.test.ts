// End to end (real engine, fake dosya): pending renames across partial runs.
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../api/errors";
import { DEFAULT_SETTINGS } from "../settings";
import { FakeApi } from "../../test/fake-api";
import { Device } from "../../test/sync-harness";
import { RenameQueue } from "./renames";
import { runOnce } from "./sync-runner";

const devices: Device[] = [];
afterEach(async () => {
	for (const d of devices.splice(0)) await d.dispose();
});

async function setup() {
	const api = new FakeApi();
	const d = await Device.create(api);
	devices.push(d);
	const renames = new RenameQueue(d.state);
	const host = {
		settings: { ...DEFAULT_SETTINGS, apiKey: "dos_x", workspaceId: api.ws, rootFolderId: api.root },
		configDir: ".obsidian",
		state: d.state,
		vault: d.vault,
		renames,
		api: () => api as never,
		confirmDeletes: async () => true,
		log: () => {},
		progress: () => {},
		onConflicts: () => {},
		isCancelled: () => false,
		isMobile: false,
	};
	await d.write("a.md", "alpha");
	await d.write("bad.md", "one");
	expect((await runOnce(host)).status).toBe("ok");
	// From now on one unrelated file always fails: every run ends "partial".
	api.beforeUpload = ({ fileName }) => {
		if (fileName === "bad.md") throw new ApiError(500, "boom");
	};
	api.clock += 100;
	await d.write("bad.md", "two two");
	return { api, d, renames, host, id: api.findFile("a.md")!.id };
}

const moveCalls = (api: FakeApi, from: number) => api.calls.slice(from);

describe("pending renames across partial runs", () => {
	it("A→B applied in a partial run, then B→C: one rename B→C keeping the file id", async () => {
		const { api, d, renames, host, id } = await setup();
		await d.vault.rename("a.md", "b.md");
		renames.add("a.md", "b.md");
		expect((await runOnce(host)).status).toBe("partial");
		expect(api.findFile("b.md")!.id).toBe(id);
		// The applied rename is gone from the queue even though the run was partial.
		expect(d.state.current()!.pendingRenames).toEqual([]);

		api.clock += 100;
		await d.vault.rename("b.md", "c.md");
		renames.add("b.md", "c.md");
		const mark = api.calls.length;
		expect((await runOnce(host)).status).toBe("partial");
		const calls = moveCalls(api, mark);
		expect(calls.filter((c) => c.startsWith("renameFile"))).toEqual([`renameFile ${id} c.md`]);
		expect(calls.filter((c) => c.startsWith("deleteFile"))).toEqual([]);
		expect(calls.filter((c) => / new$/.test(c))).toEqual([]);
		expect(api.findFile("c.md")!.id).toBe(id);
		expect(d.state.current()!.base["c.md"].fileId).toBe(id);
	});

	it("a stale A→B left in the state (already applied) + B→C: still one rename B→C", async () => {
		const { api, d, renames, host, id } = await setup();
		await d.vault.rename("a.md", "b.md");
		renames.add("a.md", "b.md");
		await runOnce(host);
		// An older build left the applied entry behind.
		d.state.update((s) => void s.pendingRenames.splice(0, s.pendingRenames.length, { from: "a.md", to: "b.md" }));

		api.clock += 100;
		await d.vault.rename("b.md", "c.md");
		renames.add("b.md", "c.md");
		const mark = api.calls.length;
		await runOnce(host);
		const calls = moveCalls(api, mark);
		expect(calls.filter((c) => c.startsWith("renameFile"))).toEqual([`renameFile ${id} c.md`]);
		expect(calls.filter((c) => c.startsWith("deleteFile"))).toEqual([]);
		expect(calls.filter((c) => / new$/.test(c))).toEqual([]);
		expect(api.findFile("c.md")!.id).toBe(id);
		expect(d.state.current()!.pendingRenames).toEqual([]);
	});

	it("a rename that failed (its from still has a base) stays queued", async () => {
		const { api, d, renames, host, id } = await setup();
		api.beforeRename = () => {
			throw new ApiError(500, "rename down");
		};
		await d.vault.rename("a.md", "b.md");
		renames.add("a.md", "b.md");
		expect((await runOnce(host)).status).toBe("partial");
		expect(d.state.current()!.base["a.md"].fileId).toBe(id);
		expect(d.state.current()!.pendingRenames).toEqual([{ from: "a.md", to: "b.md" }]);
		api.beforeRename = undefined;
		api.clock += 100;
		await runOnce(host);
		expect(api.findFile("b.md")!.id).toBe(id);
		expect(d.state.current()!.pendingRenames).toEqual([]);
	});
});
