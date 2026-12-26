import { describe, expect, it } from "vitest";
import { mediaKind, UrlCache } from "./url-cache";

describe("UrlCache", () => {
	it("asks once within 10 minutes, again after", async () => {
		let t = 0;
		const asked: string[] = [];
		const c = new UrlCache(async (id) => { asked.push(id); return `u:${id}:${asked.length}`; }, () => t);
		expect(await c.get("a")).toBe("u:a:1");
		t = 9 * 60_000;
		expect(await c.get("a")).toBe("u:a:1");
		t = 10 * 60_000 + 1;
		expect(await c.get("a")).toBe("u:a:2");
	});
	it("forgets a failure so the next render tries again", async () => {
		let n = 0;
		const c = new UrlCache(async () => { if (n++ === 0) throw new Error("x"); return "ok"; }, () => 0);
		await expect(c.get("a")).rejects.toThrow("x");
		expect(await c.get("a")).toBe("ok");
	});
});

describe("mediaKind", () => {
	it("by extension", () => {
		expect(mediaKind("a.PNG")).toBe("img");
		expect(mediaKind("clip.mov")).toBe("video");
		expect(mediaKind("song.m4a")).toBe("audio");
		expect(mediaKind("doc.pdf")).toBe("file");
		expect(mediaKind("noext")).toBe("file");
	});
});
