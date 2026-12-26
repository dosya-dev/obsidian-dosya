import { describe, expect, it } from "vitest";
import { statusText } from "./status-bar";

const v = { configured: true, blocked: false };
describe("statusText", () => {
	it("covers each state", () => {
		expect(statusText({ state: "idle", progress: null, conflictCount: 0 }, v)).toBe("dosya: Synced");
		expect(statusText({ state: "syncing", progress: { done: 120, total: 3400 }, conflictCount: 0 }, v)).toBe("dosya: Syncing 120 of 3,400");
		expect(statusText({ state: "syncing", progress: null, conflictCount: 0 }, v)).toBe("dosya: Syncing");
		expect(statusText({ state: "offline", progress: null, conflictCount: 0 }, v)).toBe("dosya: Offline");
		expect(statusText({ state: "conflicts", progress: null, conflictCount: 2 }, v)).toBe("dosya: 2 conflicts");
		expect(statusText({ state: "conflicts", progress: null, conflictCount: 1 }, v)).toBe("dosya: 1 conflict");
		expect(statusText({ state: "error", progress: null, conflictCount: 0 }, v)).toBe("dosya: Sync error");
	});
	it("not set up and blocked win over the state", () => {
		expect(statusText({ state: "idle", progress: null, conflictCount: 0 }, { configured: false, blocked: false })).toBe("dosya: Not set up");
		expect(statusText({ state: "idle", progress: null, conflictCount: 0 }, { configured: true, blocked: true })).toBe("dosya: Sync off");
	});
});
