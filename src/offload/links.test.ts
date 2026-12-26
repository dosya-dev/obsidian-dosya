import { describe, expect, it } from "vitest";
import { APP_BASE, canvasReferences, findOffloadLinks, stillReferences, formatPrivateLink, formatPublicEmbed, parseOffloadLink, publicDownloadUrl, restoreOffloadLinks, rewriteEmbeds } from "./links";

const LINK = "[a.png](https://app.dosya.dev/files?view=f1#dosya-offload)";

describe("private links", () => {
	it("formatPrivateLink/parseOffloadLink round-trip", () => {
		const md = formatPrivateLink("a b.png", "fil_1", APP_BASE);
		expect(md).toBe("[a b.png](https://app.dosya.dev/files?view=fil_1#dosya-offload)");
		const href = md.slice(md.indexOf("(") + 1, -1);
		expect(parseOffloadLink(href, APP_BASE)).toEqual({ fileId: "fil_1" });
		expect(findOffloadLinks(md, APP_BASE)).toEqual([{ fileId: "fil_1", name: "a b.png", from: 0, to: md.length }]);
	});
	it("escapes brackets in the name and reads them back", () => {
		const md = formatPrivateLink("x [1].png", "f", APP_BASE);
		expect(md.startsWith("[x \\[1\\].png](")).toBe(true);
		expect(findOffloadLinks(md, APP_BASE)[0].name).toBe("x [1].png");
	});
	it("parseOffloadLink ignores other origins and missing marker", () => {
		expect(parseOffloadLink("https://app.dosya.dev/files?view=f1", APP_BASE)).toBeNull();
		expect(parseOffloadLink("https://evil.example/files?view=f1#dosya-offload", APP_BASE)).toBeNull();
		expect(parseOffloadLink("http://app.dosya.dev/files?view=f1#dosya-offload", APP_BASE)).toBeNull();
		expect(parseOffloadLink("https://app.dosya.dev/other?view=f1#dosya-offload", APP_BASE)).toBeNull();
		expect(parseOffloadLink("https://app.dosya.dev/files#dosya-offload", APP_BASE)).toBeNull();
		expect(parseOffloadLink("not a url", APP_BASE)).toBeNull();
	});
});

describe("public links", () => {
	it("builds the share download URL from the share page URL", () => {
		expect(publicDownloadUrl("https://dosya.dev/s/tok123", "https://api.dosya.dev")).toBe("https://api.dosya.dev/api/share/tok123/download?embed=1");
		expect(publicDownloadUrl("https://dosya.dev/s/@acme/tok9", "https://api.dosya.dev/")).toBe("https://api.dosya.dev/api/share/tok9/download?embed=1");
		expect(formatPublicEmbed("a.png", "https://x/y")).toBe("![a.png](https://x/y)");
	});
});

describe("rewriteEmbeds", () => {
	it("rewriteEmbeds handles ![[a.png]], ![[img/a.png|300]], ![](img/a%20b.png)", () => {
		expect(rewriteEmbeds("see ![[a.png]] here", "img/a.png", LINK)).toBe(`see ${LINK} here`);
		expect(rewriteEmbeds("![[img/a.png|300]]", "img/a.png", LINK)).toBe(LINK);
		expect(rewriteEmbeds("![x](img/a%20b.png)", "img/a b.png", LINK)).toBe(LINK);
		expect(rewriteEmbeds("![x](<img/a b.png>)", "img/a b.png", LINK)).toBe(LINK);
		expect(rewriteEmbeds('![x](img/a.png "title")', "img/a.png", LINK)).toBe(LINK);
	});
	it("rewrites every occurrence and plain links too (without the !)", () => {
		const pub = "![a.png](https://api/x)";
		expect(rewriteEmbeds("![[a.png]] and [[a.png]]", "a.png", pub)).toBe(`${pub} and [a.png](https://api/x)`);
	});
	it("matches regardless of case and Unicode form, like Obsidian", () => {
		expect(rewriteEmbeds("![[A.PNG]]", "img/a.png", LINK)).toBe(LINK);
		expect(rewriteEmbeds("![[C\u0327.png]]", "\u00c7.png", LINK)).toBe(LINK);
	});
		it("rewriteEmbeds leaves non-matching embeds alone", () => {
		const md = "![[b.png]] ![[other/a.png]] ![](c.png) ![](https://x/a.png) ![[a.png.md]]";
		expect(rewriteEmbeds(md, "img/a.png", LINK)).toBe(md);
	});
	it("a code span never crosses a blank line: stray backticks in other paragraphs don't hide an embed", () => {
		const md = "a ` here\n\n![[a.png]]\n\nand ` there";
		expect(rewriteEmbeds(md, "a.png", LINK)).toBe(`a \` here\n\n${LINK}\n\nand \` there`);
		// Within one paragraph a span may still wrap a line.
		expect(rewriteEmbeds("`x\n![[a.png]]` ![[a.png]]", "a.png", LINK)).toBe(`\`x\n![[a.png]]\` ${LINK}`);
	});
	it("does not touch fenced code blocks or inline code", () => {
		const md = ["```", "![[a.png]]", "```", "`![[a.png]]` ![[a.png]]", "~~~~md", "![](a.png)", "~~~~", "![](a.png)"].join("\n");
		const out = rewriteEmbeds(md, "a.png", LINK);
		expect(out).toBe(["```", "![[a.png]]", "```", `\`![[a.png]]\` ${LINK}`, "~~~~md", "![](a.png)", "~~~~", LINK].join("\n"));
	});
	it("uses the resolver when given", () => {
		const md = "![[a.png]] ![[x/a.png]]";
		expect(rewriteEmbeds(md, "x/a.png", LINK, (lp) => (lp === "x/a.png" ? "x/a.png" : "root/a.png"))).toBe(`![[a.png]] ${LINK}`);
	});
	it("keeps a heading or block suffix out of the match", () => {
		expect(rewriteEmbeds("![[doc.pdf#page=3]]", "doc.pdf", LINK)).toBe(LINK);
	});
});

describe("restoreOffloadLinks", () => {
	it("puts the embed back for that file id only, outside code", () => {
		const other = "[b.png](https://app.dosya.dev/files?view=f2#dosya-offload)";
		const md = `${LINK} ${other} \`${LINK}\``;
		const r = restoreOffloadLinks(md, "f1", "![[a.png]]", APP_BASE);
		expect(r).toEqual({ text: `![[a.png]] ${other} \`${LINK}\``, count: 1 });
	});
});

describe("stillReferences", () => {
	const rep = "[a.png](https://app.dosya.dev/files?view=f1#dosya-offload)";
	it("is false once only dosya links mention the file", () => {
		expect(stillReferences(`x ${rep} y`, "img/a.png", rep)).toBe(false);
		expect(stillReferences("[b.png](https://app.dosya.dev/files?view=f9#dosya-offload)", "img/b.png", rep)).toBe(false);
	});
	it("finds embeds, html src and the bare name", () => {
		expect(stillReferences(`${rep} ![[a.png]]`, "img/a.png", rep)).toBe(true);
		expect(stillReferences('<img src="img/a%2Epng">', "img/a.png", rep)).toBe(true);
		expect(stillReferences("<video src='a.png'></video>", "img/a.png", rep)).toBe(true);
		expect(stillReferences("caption: a.png", "img/a.png", rep)).toBe(true);
		expect(stillReferences("nothing here", "img/a.png", rep)).toBe(false);
		expect(stillReferences("![[A.PNG]]", "img/a.png", rep)).toBe(true);
		const nfd = "C\u0327al\u0131s\u0327ma.png";
		expect(stillReferences(`see ![[${nfd}]]`, "img/\u00c7al\u0131\u015fma.png", rep)).toBe(true);
		expect(stillReferences("![](img/%C3%87al%C4%B1%C5%9Fma.png)", "img/\u00c7al\u0131\u015fma.png", rep)).toBe(true);
	});
	it("counts a mention inside code, and one hidden by stray backticks in other paragraphs", () => {
		expect(stillReferences(`${rep} \`![[a.png]]\``, "img/a.png", rep)).toBe(true);
		expect(stillReferences("a ` here\n\n![[a.png]]\n\nand ` there", "img/a.png", rep)).toBe(true);
	});
});

describe("canvasReferences", () => {
	it("matches a file node by path", () => {
		expect(canvasReferences('{"nodes":[{"type":"file","file":"img/a.png"}]}', "img/a.png")).toBe(true);
		expect(canvasReferences('{"nodes":[{"type":"file","file":"img/b.png"}],"edges":[]}', "img/a.png")).toBe(false);
		expect(canvasReferences("{}", "img/a.png")).toBe(false);
		expect(canvasReferences('{"nodes":[{"type":"text","text":"see ![[A.PNG]]"}]}', "img/a.png")).toBe(true);
		expect(canvasReferences('{"nodes":[{"type":"text","text":"\\u00c7al\\u0131\\u015fma.png"}]}', "img/Çalışma.png")).toBe(true);
		expect(canvasReferences('{"nodes":[{"type":"file","file":"IMG/A.png"}]}', "img/a.png")).toBe(true);
		expect(canvasReferences('{"nodes":[{"type":"text","text":"see ![[a.png]]"}]}', "img/a.png")).toBe(true);
		expect(canvasReferences('{"nodes":[{"type":"text","text":"<img src=\\"img/a.png\\">"}]}', "img/a.png")).toBe(true);
		expect(canvasReferences("{broken img/a.png", "img/a.png")).toBe(true);
	});
});
