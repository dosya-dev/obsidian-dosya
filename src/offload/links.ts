// Link syntax for offloaded attachments: building, recognising and rewriting them in note text.
//
// Private (every plan): `[<name>](https://app.dosya.dev/files?view=<id>#dosya-offload)`. The
// web app's /files page opens its viewer for `?view=<id>` (apps/web/src/pages/files.tsx, which
// fetches the file by id when it is not in the open folder). Without the plugin this reads as a
// normal link that opens the file in dosya for anyone with access; with it, render.ts shows it.
//
// Public (paid plans): `![<name>](<api>/api/share/<token>/download)`, a plain embed. That route
// (apps/api/src/pages/api/share/[token]/download.ts) streams the bytes on every request and
// re-checks the link each time, so a revoke takes effect at once.

/** The web app's origin. */
export const APP_BASE = "https://app.dosya.dev";
export const OFFLOAD_MARKER = "dosya-offload";

const escapeText = (s: string): string => s.replace(/[\\[\]]/g, "\\$&");
const unescapeText = (s: string): string => s.replace(/\\(.)/g, "$1");

export function webFileUrl(fileId: string, appBase: string = APP_BASE): string {
	return `${appBase.replace(/\/+$/, "")}/files?view=${encodeURIComponent(fileId)}`;
}

export function formatPrivateLink(name: string, fileId: string, appBase: string = APP_BASE): string {
	return `[${escapeText(name)}](${webFileUrl(fileId, appBase)}#${OFFLOAD_MARKER})`;
}

export function formatPublicEmbed(name: string, url: string): string {
	return `![${escapeText(name)}](${url})`;
}

/**
 * Public embeds wait for the server's inline `?embed=1` form of the share download route: the
 * plain form answers octet-stream as an attachment, and `?preview=1` refuses any outside
 * Referer (Obsidian, GitHub). While false, the setting is hidden and offloading is private only.
 * Once the server ships, flipping this is the only change.
 */
export const PUBLIC_EMBEDS_READY = false;

/** The share's direct embed URL, from the share page URL (`/s/<token>` or `/s/@handle/<token>`). The only builder of it. */
export function publicDownloadUrl(shareUrl: string, apiBase: string): string {
	const token = new URL(shareUrl).pathname.split("/").filter(Boolean).pop() ?? "";
	if (!token) throw new Error(`No share token in ${shareUrl}`);
	return `${apiBase.replace(/\/+$/, "")}/api/share/${encodeURIComponent(token)}/download?embed=1`;
}

/** The file id of a private offload link: only `<app origin>/files?view=<id>#dosya-offload`. */
export function parseOffloadLink(href: string, appBase: string = APP_BASE): { fileId: string } | null {
	let u: URL;
	let base: URL;
	try {
		u = new URL(href);
		base = new URL(appBase);
	} catch {
		return null;
	}
	if (u.origin !== base.origin || u.pathname !== "/files" || u.hash !== `#${OFFLOAD_MARKER}`) return null;
	const id = u.searchParams.get("view");
	return id ? { fileId: id } : null;
}

// `[text](href)` or `![text](href)`, with `<...>` hrefs and an optional title.
const MD_LINK = String.raw`(!?)\[((?:\\.|[^\[\]\\\n])*)\]\((<[^>\n]*>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)`;
// `[[path]]`, `![[path#sub|alias]]`.
const WIKI_LINK = String.raw`(!?)\[\[([^\[\]|#^\n]+)((?:[#^][^\[\]|\n]*)?)(?:\|[^\[\]\n]*)?\]\]`;

const hrefOf = (raw: string): string => (raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw);

/** Lines with their "\n" kept (no regex lookbehind: iOS before 16.4 cannot parse it). */
function splitKeepingNewlines(md: string): string[] {
	const out: string[] = [];
	let at = 0;
	for (let nl = md.indexOf("\n"); nl >= 0; nl = md.indexOf("\n", at)) {
		out.push(md.slice(at, nl + 1));
		at = nl + 1;
	}
	if (at < md.length) out.push(md.slice(at));
	return out;
}

/**
 * Calls `fn` on every stretch of `md` outside fenced code blocks and inline code spans, and
 * joins the results with the code kept byte for byte.
 */
export function mapOutsideCode(md: string, fn: (text: string, offset: number) => string): string {
	const lines = splitKeepingNewlines(md);
	let out = "";
	let chunk = "";
	let chunkAt = 0;
	let pos = 0;
	let fence: { ch: string; len: number } | null = null;
	const flush = () => {
		if (chunk) out += mapInline(chunk, chunkAt, fn);
		chunk = "";
	};
	for (const line of lines) {
		const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (fence) {
			out += line;
			if (m && m[1][0] === fence.ch && m[1].length >= fence.len && line.slice(m[0].length).trim() === "") fence = null;
		} else if (m && !(m[1][0] === "`" && line.slice(m[0].length).includes("`"))) {
			flush();
			fence = { ch: m[1][0], len: m[1].length };
			out += line;
		} else {
			if (!chunk) chunkAt = pos;
			chunk += line;
		}
		pos += line.length;
	}
	flush();
	return out;
}

/** True when a blank line starts at `i` (a newline followed by only spaces or tabs, then a newline or the end). */
function blankLineAt(text: string, i: number): boolean {
	if (text[i] !== "\n") return false;
	let j = i + 1;
	while (text[j] === " " || text[j] === "\t" || text[j] === "\r") j++;
	return j >= text.length || text[j] === "\n";
}

/** Inline code spans: a run of N backticks up to the next run of exactly N in the same paragraph (a span never crosses a blank line). */
function mapInline(text: string, at: number, fn: (text: string, offset: number) => string): string {
	let out = "";
	let i = 0;
	let plainFrom = 0;
	while (i < text.length) {
		if (text[i] !== "`") { i++; continue; }
		let j = i;
		while (text[j] === "`") j++;
		const n = j - i;
		let k = j;
		let close = -1;
		while (k < text.length) {
			if (blankLineAt(text, k)) break;
			if (text[k] === "`") {
				let e = k;
				while (text[e] === "`") e++;
				if (e - k === n) { close = e; break; }
				k = e;
			} else k++;
		}
		if (close < 0) { i = j; continue; }
		out += fn(text.slice(plainFrom, i), at + plainFrom) + text.slice(i, close);
		plainFrom = i = close;
	}
	return out + fn(text.slice(plainFrom), at + plainFrom);
}

/** Default resolution: the link path, without leading `./`, `../` or `/`, is the path or a trailing part of it. */
/** Case and Unicode form folded: Obsidian resolves links case-insensitively, and macOS names are often NFD. */
export const fold = (s: string): string => s.normalize("NFC").toLowerCase();

function suffixMatch(linkpath: string, attachmentPath: string): boolean {
	const lp = fold(linkpath.trim().replace(/^(?:\.{1,2}\/)+/, "").replace(/^\/+/, ""));
	if (!lp) return false;
	const ap = fold(attachmentPath);
	return lp === ap || ap.endsWith(`/${lp}`);
}

/** The folded file name and the spellings it can take in text: plain, URL-encoded, JSON-escaped. */
function nameForms(attachmentPath: string): string[] {
	const name = fold(attachmentPath.slice(attachmentPath.lastIndexOf("/") + 1));
	return [name, fold(encodeURIComponent(name)), fold(JSON.stringify(name).slice(1, -1))];
}

/** True when `text` (folded, and folded after URL-decoding) contains any of `forms`. */
const mentions = (text: string, forms: string[]): boolean => {
	const t = fold(text);
	const d = fold(decode(text));
	return forms.some((f) => t.includes(f) || d.includes(f));
};

const decode = (s: string): string => {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
};

/**
 * Replaces every embed of `attachmentPath` (`![[name]]`, `![[path/name|300]]`, `![](path)`,
 * `![](<path with spaces>)`, URL-encoded paths) with `replacement`, and every plain link to it
 * with `replacement` minus a leading `!`. Code blocks and inline code are left alone.
 * `resolve` maps a link path to the vault path it opens (Obsidian's resolution); without it a
 * link matches when it names the path or a trailing part of it.
 */
export function rewriteEmbeds(markdown: string, attachmentPath: string, replacement: string, resolve?: (linkpath: string) => string | null): string {
	const hits = (lp: string): boolean => {
		if (/^[a-z][a-z0-9+.-]*:/i.test(lp)) return false;
		return resolve ? resolve(lp) === attachmentPath : suffixMatch(lp, attachmentPath);
	};
	const asLink = replacement.replace(/^!/, "");
	const re = new RegExp(`${WIKI_LINK}|${MD_LINK}`, "g");
	return mapOutsideCode(markdown, (text) => text.replace(re, (whole, wBang, wPath, _wSub, mBang, _mText, mHref) => {
		if (wPath !== undefined) return hits(wPath.trim()) ? (wBang ? replacement : asLink) : whole;
		const lp = decode(hrefOf(mHref));
		return hits(lp) ? (mBang ? replacement : asLink) : whole;
	}));
}

export interface OffloadLinkMatch {
	fileId: string;
	name: string;
	from: number;
	to: number;
}

/** Every private offload link in `text`, with offsets. */
export function findOffloadLinks(text: string, appBase: string = APP_BASE): OffloadLinkMatch[] {
	const out: OffloadLinkMatch[] = [];
	const re = new RegExp(MD_LINK, "g");
	for (let m; (m = re.exec(text)); ) {
		const hit = parseOffloadLink(hrefOf(m[3]), appBase);
		if (hit) out.push({ fileId: hit.fileId, name: unescapeText(m[2]), from: m.index, to: m.index + m[0].length });
	}
	return out;
}

/** Replaces the offload links to `fileId` (outside code) with `embed`. */
export function restoreOffloadLinks(markdown: string, fileId: string, embed: string, appBase: string = APP_BASE): { text: string; count: number } {
	let count = 0;
	const re = new RegExp(MD_LINK, "g");
	const text = mapOutsideCode(markdown, (seg) => seg.replace(re, (whole, _b, _t, href) => {
		if (parseOffloadLink(hrefOf(href), appBase)?.fileId !== fileId) return whole;
		count++;
		return embed;
	}));
	return { text, count };
}

/** The text outside code blocks and inline code, joined by newlines. */
export function stripCode(md: string): string {
	const parts: string[] = [];
	mapOutsideCode(md, (seg) => { parts.push(seg); return seg; });
	return parts.join("\n");
}

const HTML_SRC = /<(?:img|video|audio|source|embed|iframe)\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

/**
 * True when `markdown` still points at `attachmentPath` outside code: an embed or link to it,
 * an HTML `src`, or its file name anywhere in the text once the dosya links (`replacement`
 * and private offload links) are taken out. Deliberately broad: a false alarm only keeps the
 * file in the vault.
 */
export function stillReferences(markdown: string, attachmentPath: string, replacement: string, appBase: string = APP_BASE): boolean {
	// Our own dosya links out first; then the file name anywhere, code included, keeps the file.
	let raw = markdown;
	for (const r of [replacement, replacement.replace(/^!/, "")]) raw = raw.split(r).join(" ");
	for (const m of findOffloadLinks(raw, appBase).reverse()) raw = raw.slice(0, m.from) + " " + raw.slice(m.to);
	if (mentions(raw, nameForms(attachmentPath))) return true;
	// A link by a partial path without the name in clear (URL-encoded differently, say).
	const text = stripCode(raw);
	if (rewriteEmbeds(text, attachmentPath, "\u0001") !== text) return true;
	for (const m of text.matchAll(HTML_SRC)) {
		const src = decode(m[1] ?? m[2] ?? m[3] ?? "");
		if (!/^[a-z][a-z0-9+.-]*:/i.test(src) && suffixMatch(src, attachmentPath)) return true;
	}
	return false;
}

/**
 * True when a canvas file (JSON Canvas) has a file node for `attachmentPath`, or its text
 * mentions the file name anywhere (a text card's `![[a.png]]` or `<img src>`). Conservative.
 */
export function canvasReferences(json: string, attachmentPath: string): boolean {
	const forms = nameForms(attachmentPath);
	if (mentions(json, forms)) return true;
	let doc: unknown;
	try {
		doc = JSON.parse(json);
	} catch {
		return mentions(json, [fold(attachmentPath)]);
	}
	// The decoded strings too (a `\u00c7` escape in the file).
	if (mentions(JSON.stringify(doc), forms)) return true;
	const nodes = (doc as { nodes?: unknown })?.nodes;
	if (!Array.isArray(nodes)) return false;
	const want = fold(attachmentPath);
	return nodes.some((n) => {
		const file = typeof n === "object" && n !== null ? (n as { file?: unknown }).file : undefined;
		return typeof file === "string" && fold(file) === want;
	});
}
