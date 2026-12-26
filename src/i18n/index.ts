// Translations for the plugin UI. Obsidian's interface language lives in localStorage "language" (empty = English).
// Obsidian code -> locale file here -> dosya app locale the wording was matched to (packages/i18n/web):
//   ar -> ar.json (ar)       cs -> cs.json (cs)       da -> da.json (da)       de -> de.json (de)
//   el -> el.json (el)       es -> es.json (es)       fa -> fa.json (fa)       fr -> fr.json (fr)
//   he -> he.json (he)       hu -> hu.json (hu)       id -> id.json (id)       it -> it.json (it)
//   ja -> ja.json (ja)       ko -> ko.json (ko)       nb, no -> nb.json (nb)   nl -> nl.json (nl)
//   pl -> pl.json (pl)       pt -> pt.json (pt-PT)    pt-BR -> pt-BR.json (pt-BR)
//   ro -> ro.json (ro)       ru -> ru.json (ru)       th -> th.json (th)       tr -> tr.json (tr)
//   uk -> uk.json (uk)       vi -> vi.json (vi)       zh -> zh.json (zh-Hans)  zh-TW -> zh-TW.json (zh-Hant)
// Obsidian also ships be, ca, eo, ms, ne and sq; dosya has no app locale for those, so they show English.
// en and en-GB use the English source (en.ts). A missing key in a locale falls back to English.
import { en } from "./en";
import l_ar from "./locales/ar.json";
import l_cs from "./locales/cs.json";
import l_da from "./locales/da.json";
import l_de from "./locales/de.json";
import l_el from "./locales/el.json";
import l_es from "./locales/es.json";
import l_fa from "./locales/fa.json";
import l_fr from "./locales/fr.json";
import l_he from "./locales/he.json";
import l_hu from "./locales/hu.json";
import l_id from "./locales/id.json";
import l_it from "./locales/it.json";
import l_ja from "./locales/ja.json";
import l_ko from "./locales/ko.json";
import l_nb from "./locales/nb.json";
import l_nl from "./locales/nl.json";
import l_pl from "./locales/pl.json";
import l_pt from "./locales/pt.json";
import l_pt_BR from "./locales/pt-BR.json";
import l_ro from "./locales/ro.json";
import l_ru from "./locales/ru.json";
import l_th from "./locales/th.json";
import l_tr from "./locales/tr.json";
import l_uk from "./locales/uk.json";
import l_vi from "./locales/vi.json";
import l_zh from "./locales/zh.json";
import l_zh_TW from "./locales/zh-TW.json";

export type EnKey = keyof typeof en;
type PluralSuffix = "zero" | "one" | "two" | "few" | "many" | "other";
/** The keys callers use: plural variants are addressed by their base key and vars.count. */
export type Key = EnKey extends infer K ? (K extends `${infer B}_${PluralSuffix}` ? B : K) : never;
export type Vars = Record<string, string | number>;
type Table = Record<string, string>;

const LOCALES: Record<string, Table> = {
	ar: l_ar,
	cs: l_cs,
	da: l_da,
	de: l_de,
	el: l_el,
	es: l_es,
	fa: l_fa,
	fr: l_fr,
	he: l_he,
	hu: l_hu,
	id: l_id,
	it: l_it,
	ja: l_ja,
	ko: l_ko,
	nb: l_nb,
	nl: l_nl,
	pl: l_pl,
	pt: l_pt,
	"pt-BR": l_pt_BR,
	ro: l_ro,
	ru: l_ru,
	th: l_th,
	tr: l_tr,
	uk: l_uk,
	vi: l_vi,
	zh: l_zh,
	"zh-TW": l_zh_TW,
};

/** Obsidian language code -> locale file code. */
export const OBSIDIAN_TO_LOCALE: Record<string, string> = { no: "nb", nn: "nb" };

export function resolveLocale(code: string | null | undefined): string | null {
	const raw = (code ?? "").trim().toLowerCase();
	if (!raw) return null;
	const byLower = new Map(Object.keys(LOCALES).map((k) => [k.toLowerCase(), k]));
	const alias = OBSIDIAN_TO_LOCALE[raw] ?? raw;
	return byLower.get(alias) ?? byLower.get(alias.split("-")[0] as string) ?? null;
}

export function currentLocale(): string | null {
	try {
		return resolveLocale(typeof window !== "undefined" ? window.localStorage?.getItem("language") : null);
	} catch {
		return null;
	}
}

function pick(table: Table, key: string, count: number | undefined, tag: string): string | undefined {
	if (count !== undefined) {
		const cat = new Intl.PluralRules(tag).select(count);
		return table[`${key}_${cat}`] ?? table[`${key}_other`] ?? table[key];
	}
	return table[key];
}

export function format(template: string, vars: Vars | undefined, tag: string): string {
	if (!vars) return template;
	return template.replace(/\{(\w+)\}/g, (m, name: string) => {
		const v = vars[name];
		if (v === undefined) return m;
		return typeof v === "number" ? v.toLocaleString(tag) : v;
	});
}

export function t(key: Key, vars?: Vars): string {
	const locale = currentLocale();
	const count = typeof vars?.count === "number" ? vars.count : undefined;
	const local = locale ? pick(LOCALES[locale] as Table, key, count, locale) : undefined;
	if (local !== undefined) return format(local, vars, locale as string);
	return format(pick(en as Table, key, count, "en-US") ?? key, vars, "en-US");
}

/** The label for a sync log entry kind; unknown kinds show as they are. */
export const logKindLabel = (kind: string): string => (has(`logKind_${kind}`) ? t(`logKind_${kind}` as Key) : kind);

/** True when `key` is a catalogue key (used for dynamic keys such as log kinds). */
export const has = (key: string): boolean => key in en;

/** Registered locale tables, for tests. */
export const locales = LOCALES;
export const source: Table = en as Table;
