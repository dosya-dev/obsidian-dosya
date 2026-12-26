import { describe, expect, it } from "vitest";
import { ensureDefaultFolder } from "./vault-folder";

describe("ensureDefaultFolder", () => {
	it("creates Obsidian then the vault folder inside it", async () => {
		const calls: string[] = [];
		const api = { createFolder: async (ws: string, name: string, parent: string | null) => { calls.push(`${ws}:${name}:${parent}`); return name === "Obsidian" ? "obs" : "v1"; } };
		expect(await ensureDefaultFolder(api, "ws", "My vault")).toEqual({ id: "v1", path: "Obsidian/My vault" });
		expect(calls).toEqual(["ws:Obsidian:null", "ws:My vault:obs"]);
	});
});
