import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { locales, source } from "./index";
import { en } from "./en";

const PLURAL = /_(zero|one|two|few|many|other)$/;
const base = (k: string) => k.replace(PLURAL, "");
const placeholders = (s: string) => new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string));
const pluralBases = [...new Set(Object.keys(en).filter((k) => PLURAL.test(k)).map(base))];
const plainKeys = Object.keys(en).filter((k) => !PLURAL.test(k));

/** Plural categories a language uses for whole numbers (counts here are always integers). */
const categories = (code: string): string[] => {
	const rules = new Intl.PluralRules(code);
	const out = new Set<string>();
	for (let i = 0; i <= 10_000; i++) out.add(rules.select(i));
	return [...out];
};

// Obsidian's languages that dosya also has an app locale for (Obsidian code; mapping in index.ts).
const EXPECTED = ["ar", "cs", "da", "de", "el", "es", "fa", "fr", "he", "hu", "id", "it", "ja", "ko", "nb", "nl", "pl", "pt", "pt-BR", "ro", "ru", "th", "tr", "uk", "vi", "zh", "zh-TW"];

describe("locale files", () => {
	it("cover exactly the intersection of dosya's locales and Obsidian's languages", () => {
		expect(Object.keys(locales).sort()).toEqual([...EXPECTED].sort());
		const files = readdirSync(join(__dirname, "locales")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
		expect(files.sort()).toEqual([...EXPECTED].sort());
	});
	for (const code of EXPECTED) {
		describe(code, () => {
			const table = (): Record<string, string> => locales[code] ?? {};
			it("has exactly en's keys, with the plural forms this language needs", () => {
				const want = [...plainKeys, ...pluralBases.flatMap((b) => categories(code).map((c) => `${b}_${c}`))];
				expect(Object.keys(table()).sort()).toEqual(want.sort());
			});
			it("keeps every {placeholder} and leaves no value empty", () => {
				for (const [k, v] of Object.entries(table())) {
					expect(v.trim(), k).not.toBe("");
					const enKey = k in en ? k : `${base(k)}_other`;
					const need = placeholders(source[enKey] as string);
					const got = placeholders(v);
					for (const p of got) expect(need.has(p), `${k}: unknown {${p}}`).toBe(true);
					// "one", "two" and "zero" forms may spell the number out instead of using {count}.
					const optional = PLURAL.test(k) && !/_(other|many|few)$/.test(k);
					for (const p of need) if (!(optional && p === "count")) expect(got.has(p), `${k}: missing {${p}}`).toBe(true);
				}
			});
			it("keeps the product name and literal tokens untouched", () => {
				for (const [k, v] of Object.entries(table())) {
					const e = source[k in en ? k : `${base(k)}_other`] as string;
					// Hungarian lengthens the final vowel before a case suffix (dosyában); "zero" forms ("no attachments") may leave the name out.
					if (/\bdosya\b/.test(e) && !k.endsWith("_zero")) expect(v, k).toMatch(code === "hu" ? /dosyá|dosya/ : /dosya/);
					for (const lit of ["dos_...", "_attachments-offloaded", "Private/**", "**/*.tmp", "API"]) if (e.includes(lit)) expect(v, `${k} keeps ${lit}`).toContain(lit);
				}
			});
		});
	}
});

describe("user-facing text", () => {
	it("has no em dashes in English or any locale", () => {
		const all: [string, Record<string, unknown>][] = [["en", en], ...Object.entries(locales)];
		for (const [code, table] of all)
			for (const [k, v] of Object.entries(table)) if (typeof v === "string") expect(v, `${code}.${k}`).not.toContain("\u2014");
	});
});
