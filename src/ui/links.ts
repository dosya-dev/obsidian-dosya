export const UTM_SOURCE = "obsidian-plugin";

/** `url` with `utm_source=obsidian-plugin`, added to (or replacing it in) any existing query. */
export function withUtm(url: string): string {
	const u = new URL(url);
	u.searchParams.set("utm_source", UTM_SOURCE);
	return u.toString();
}

/** The account card's links: the only places the plugin points at sign-up or upgrade. */
export const LINKS = {
	/** apps/web/src/router.tsx `/integrations/obsidian`: creates a key with the access the plugin needs. */
	createKey: withUtm("https://app.dosya.dev/integrations/obsidian"),
	/** apps/web/src/router.tsx `/sign-up` (the marketing site links the same page). */
	signUp: withUtm("https://app.dosya.dev/sign-up"),
	/** apps/web/src/router.tsx `/billing`. */
	upgrade: withUtm("https://app.dosya.dev/billing"),
} as const;
