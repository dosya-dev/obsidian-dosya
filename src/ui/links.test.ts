import { describe, expect, it } from "vitest";
import { LINKS, withUtm } from "./links";

describe("links", () => {
	it("adds utm_source to a bare url", () => {
		expect(withUtm("https://app.dosya.dev/integrations/obsidian")).toBe("https://app.dosya.dev/integrations/obsidian?utm_source=obsidian-plugin");
	});
	it("appends to an existing query and keeps the hash", () => {
		expect(withUtm("https://app.dosya.dev/sign-up?plan=plus#x")).toBe("https://app.dosya.dev/sign-up?plan=plus&utm_source=obsidian-plugin#x");
	});
	it("replaces an existing utm_source", () => {
		expect(withUtm("https://dosya.dev/?utm_source=other")).toBe("https://dosya.dev/?utm_source=obsidian-plugin");
	});
	it("the account links point at the real routes", () => {
		// The in-app Obsidian page (plural route on app.dosya.dev) creates a key the plugin accepts.
		expect(LINKS.createKey).toBe("https://app.dosya.dev/integrations/obsidian?utm_source=obsidian-plugin");
		expect(LINKS.signUp).toBe("https://app.dosya.dev/sign-up?utm_source=obsidian-plugin");
		expect(LINKS.upgrade).toBe("https://app.dosya.dev/billing?utm_source=obsidian-plugin");
	});
});
