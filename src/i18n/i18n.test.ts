import { afterEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { currentLocale, has, locales, logKindLabel, resolveLocale, t } from "./index";

const setLanguage = (code: string | null) => {
	(globalThis as { window?: unknown }).window = { localStorage: { getItem: (k: string) => (k === "language" ? code : null) } };
};
afterEach(() => { delete (globalThis as { window?: unknown }).window; });


describe("t()", () => {
	it("is English without a language setting, with an unknown language, and with no window", () => {
		expect(t("cmdSyncNow")).toBe("Sync now");
		setLanguage(null);
		expect(t("cmdSyncNow")).toBe("Sync now");
		setLanguage("");
		expect(t("cmdSyncNow")).toBe("Sync now");
		setLanguage("xx");
		expect(t("cmdSyncNow")).toBe("Sync now");
		setLanguage("en-GB");
		expect(t("cmdSyncNow")).toBe("Sync now");
	});
	it("fills {placeholders} and formats numbers", () => {
		expect(t("statusSyncingOf", { done: 120, total: 3400 })).toBe("dosya: Syncing 120 of 3,400");
		expect(t("storageOf", { used: "1 GB", total: "5 GB" })).toBe("1 GB of 5 GB used");
		expect(t("sharedExpires", { date: "{done}" })).toBe("Expires {done}");
	});
	it("picks the plural variant from vars.count", () => {
		expect(t("statusConflicts", { count: 1 })).toBe("dosya: 1 conflict");
		expect(t("statusConflicts", { count: 2 })).toBe("dosya: 2 conflicts");
		expect(t("statusConflicts", { count: 0 })).toBe("dosya: 0 conflicts");
		expect(t("deleteBody", { count: 1200 })).toBe("This sync would move 1,200 files to the trash. Continue?");
	});
	it("falls back to English per key when a locale lacks it", () => {
		locales.zz = { cmdSyncNow: "ZZ" };
		try {
			setLanguage("zz");
			expect(t("cmdSyncNow")).toBe("ZZ");
			expect(t("cmdOpenLog")).toBe("Open sync log");
			expect(t("statusConflicts", { count: 3 })).toBe("dosya: 3 conflicts");
		} finally { delete locales.zz; }
	});
	it("labels log kinds and leaves unknown kinds as they are", () => {
		expect(logKindLabel("upload")).toBe("Uploaded");
		expect(logKindLabel("mystery")).toBe("mystery");
		expect(has("logKind_error")).toBe(true);
	});
	it("maps Obsidian language codes to locale files", () => {
		const added = ["nb", "zh", "zh-TW", "pt-BR", "pt"].filter((c) => !locales[c]);
		for (const c of added) locales[c] = {};
		try {
			expect(resolveLocale("no")).toBe("nb");
			expect(resolveLocale("nb")).toBe("nb");
			expect(resolveLocale("zh")).toBe("zh");
			expect(resolveLocale("zh-TW")).toBe("zh-TW");
			expect(resolveLocale("pt-BR")).toBe("pt-BR");
			expect(resolveLocale("pt")).toBe("pt");
			expect(resolveLocale("xx")).toBeNull();
			expect(resolveLocale(null)).toBeNull();
		} finally { for (const c of added) delete locales[c]; }
	});
	it("translates with the plural rules of the Obsidian language", () => {
		setLanguage("ru");
		expect([1, 2, 5, 21].map((count) => t("statusConflicts", { count }))).toEqual(["dosya: 1 конфликт", "dosya: 2 конфликта", "dosya: 5 конфликтов", "dosya: 21 конфликт"]);
		setLanguage("de");
		expect(t("statusConflicts", { count: 1 })).toBe("dosya: 1 Konflikt");
		expect(t("statusSyncingOf", { done: 1200, total: 3400 })).toBe("dosya: Synchronisiere 1.200 von 3.400");
		setLanguage("no");
		expect(t("cmdSyncNow")).toBe("Synkroniser nå");
		setLanguage("pt");
		expect(t("cmdSyncNow")).toBe("Sincronizar agora");
		setLanguage("zh-TW");
		expect(t("statusConflicts", { count: 3 })).toBe("dosya：3 個衝突");
		setLanguage("he");
		expect(t("shareExpiryDays", { count: 2 })).toBe("יומיים");
	});
	it("reads the language from localStorage", () => {
		setLanguage("fr");
		expect(currentLocale()).toBe(locales.fr ? "fr" : null);
	});
});

describe("no user-facing literal outside t()", () => {
	const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
		const p = join(dir, f);
		return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") && !p.endsWith(".test.ts") ? [p] : [];
	});
	const root = join(__dirname, "..");
	const files = [...walk(join(root, "ui")), join(root, "main.ts"), ...walk(join(root, "plugin")), ...walk(join(root, "share")), ...walk(join(root, "offload"))];
	const CALL = /\b(?:setName|setDesc|setTitle|setText|setButtonText|setPlaceholder|setTooltip|appendText)\(\s*(["'`])/g;
	const NOTICE = /new Notice\(\s*(["'`])/g;
	const PROP = /\b(?:text|title|body|ok|cancel|placeholder):\s*(["'`])/g;
	// True when the string literal starting at line[start] (a quote) holds words outside any ${...}.
	const hasWords = (line: string, start: number): boolean => {
		const q = line[start] as string;
		let depth = 0, text = "";
		for (let i = start + 1; i < line.length; i++) {
			const c = line[i] as string;
			if (depth === 0 && c === q) break;
			if (q === "`" && c === "$" && line[i + 1] === "{") { depth++; i++; continue; }
			if (depth > 0) { if (c === "{") depth++; else if (c === "}") depth--; continue; }
			text += c;
		}
		return /\p{L}/u.test(text);
	};
	const offending = (line: string): boolean =>
		[CALL, NOTICE, PROP].some((re) => [...line.matchAll(re)].some((m) => hasWords(line, (m.index as number) + m[0].length - 1)));
	it("has no quoted string passed to setName, setDesc, new Notice, setText or setButtonText", () => {
		const bad: string[] = [];
		for (const f of files) {
			readFileSync(f, "utf8").split("\n").forEach((line, i) => {
				if (offending(line)) bad.push(`${f.replace(root, "src")}:${i + 1}: ${line.trim()}`);
			});
		}
		expect(bad).toEqual([]);
	});
});
