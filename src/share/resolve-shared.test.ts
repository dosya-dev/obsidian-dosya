import { describe, expect, it } from "vitest";
import { resolveSharedFile } from "./share";

describe("resolveSharedFile", () => {
	const deps = (log: string[], fail = false) => ({
		pause: async () => void log.push("pause"),
		resume: () => void log.push("resume"),
		state: () => {
			log.push("state");
			return null;
		},
		ensure: async () => {
			log.push("ensure");
			if (fail) throw new Error("boom");
			return { kind: "file" as const, id: "f1", uploaded: { version: 1, size: 1, hash: "h", mtime: 5 } };
		},
		record: () => void log.push("record"),
		flush: async () => void log.push("flush"),
	});
	it("reads the state, uploads and records it all while sync is paused", async () => {
		const log: string[] = [];
		expect(await resolveSharedFile("a.md", deps(log))).toEqual({ kind: "file", id: "f1" });
		expect(log[0]).toBe("pause");
		expect(log.at(-1)).toBe("resume");
		expect(log.indexOf("ensure")).toBeGreaterThan(log.indexOf("pause"));
		expect(log.indexOf("ensure")).toBeLessThan(log.indexOf("resume"));
	});
	it("resumes sync when the upload fails", async () => {
		const log: string[] = [];
		await expect(resolveSharedFile("a.md", deps(log, true))).rejects.toThrow("boom");
		expect(log).toEqual(["pause", "state", "ensure", "resume"]);
	});
});
