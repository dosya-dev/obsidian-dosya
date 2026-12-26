import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../settings";
import { StateStore } from "../sync/state";
import type { SyncOutcome } from "../sync/run";
import { RenameQueue } from "./renames";

const outcome: { next: SyncOutcome } = { next: { status: "ok", conflicts: [], errors: [] } };
vi.mock("../sync/run", () => ({ runSync: vi.fn(async () => outcome.next) }));
const { runOnce } = await import("./sync-runner");

const host = () => {
	const state = new StateStore({ read: async () => null, write: async () => {} });
	state.reset({ workspaceId: "w", rootFolderId: "r" });
	const renames = new RenameQueue(state);
	renames.add("a.md", "b.md");
	return {
		renames,
		h: {
			settings: { ...DEFAULT_SETTINGS, apiKey: "dos_x", workspaceId: "w", rootFolderId: "r" },
			configDir: ".obsidian",
			state,
			vault: {} as never,
			renames,
			api: () => ({}) as never,
			confirmDeletes: async () => true,
			log: () => {},
			progress: () => {},
			onConflicts: () => {},
			isCancelled: () => false,
			isMobile: false,
		},
	};
};

describe("runOnce: renames are dropped only after an ok run", () => {
	beforeEach(() => void (outcome.next = { status: "ok", conflicts: [], errors: [] }));
	for (const status of ["partial", "cancelled"] as const) {
		it(`keeps them after a ${status} run`, async () => {
			const { h, renames } = host();
			outcome.next = { status, conflicts: [], errors: [] };
			await runOnce(h);
			expect(renames.snapshot()).toEqual([{ from: "a.md", to: "b.md" }]);
		});
	}
	it("drops them after an ok run", async () => {
		const { h, renames } = host();
		await runOnce(h);
		expect(renames.snapshot()).toEqual([]);
	});
});
