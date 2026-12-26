// Two sync engines on the same files can lose changes: find out whether the dosya desktop app
// already syncs a folder that contains this vault, or a folder inside it.
import { Platform } from "obsidian";

function norm(p: string, caseInsensitive: boolean): string {
	let s = p.normalize("NFC").replace(/\\/g, "/").replace(/\/+/g, "/");
	if (s.length > 1) s = s.replace(/\/+$/, "");
	return caseInsensitive ? s.toLowerCase() : s;
}

export type Overlap = {
	root: string;
	/** "contains": the pair root is the vault folder or holds it; "inside": the pair root is a folder inside the vault. */
	kind: "contains" | "inside";
};

/**
 * A desktop sync pair that shares files with the vault: one whose root is the vault folder,
 * contains it, or lies inside it. Compares case-insensitively on macOS and Windows (their
 * default file systems), and as NFC so a decomposed macOS name matches.
 */
export function findDesktopOverlap(vaultAbsPath: string, pairRoots: string[], opts: { caseInsensitive?: boolean } = {}): Overlap | null {
	const ci = opts.caseInsensitive ?? (Platform.isMacOS || Platform.isWin);
	const vault = norm(vaultAbsPath, ci);
	if (!vault) return null;
	let inside: Overlap | null = null;
	for (const root of pairRoots) {
		if (typeof root !== "string") continue;
		const r = norm(root, ci);
		// An empty or bare-root pair is a broken entry, not "the whole disk".
		if (!r || r === "/" || /^[a-z]:$/i.test(r)) continue;
		if (vault === r || vault.startsWith(`${r}/`)) return { root, kind: "contains" };
		if (!inside && r.startsWith(`${vault}/`)) inside = { root, kind: "inside" };
	}
	return inside;
}

/** The overlapping pair root (see findDesktopOverlap), or null. */
export function desktopOverlap(vaultAbsPath: string, pairRoots: string[], opts: { caseInsensitive?: boolean } = {}): string | null {
	return findDesktopOverlap(vaultAbsPath, pairRoots, opts)?.root ?? null;
}

/** The desktop app's productName (apps/desktop/electron-builder.yml), which names its userData folder. */
const PRODUCT_NAME = "dosya";
/** apps/desktop/src/main/sync/config-file.ts: `<userData>/sync/sync-config.json`, `{ pairs: [{ localPath }] }`. */
const CONFIG_TAIL = `${PRODUCT_NAME}/sync/sync-config.json`;

/** Where the desktop app's sync config can live on this platform, most likely first. */
export function desktopConfigCandidates(platform: string, home: string, env: Record<string, string | undefined>): string[] {
	// Not the Mac App Store build's sandbox container: reading another app's container makes
	// macOS ask the user to let Obsidian "access data from other apps".
	if (platform === "darwin") return [`${home}/Library/Application Support/${CONFIG_TAIL}`];
	if (platform === "win32") {
		const appData = env.APPDATA || `${home}\\AppData\\Roaming`;
		return [`${appData}/${CONFIG_TAIL}`];
	}
	const xdg = env.XDG_CONFIG_HOME || `${home}/.config`;
	// The Snap build keeps its own config under ~/snap/<name>/current.
	return [`${xdg}/${CONFIG_TAIL}`, `${home}/snap/${PRODUCT_NAME}/current/.config/${CONFIG_TAIL}`];
}

export interface PairRootDeps {
	isDesktop: boolean;
	platform: string;
	home: string;
	env: Record<string, string | undefined>;
	readFile: (path: string) => Promise<string>;
}

function nodeDeps(): PairRootDeps | null {
	if (!Platform.isDesktopApp) return null;
	// Node modules exist only in the desktop app; never import them at the top level.
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	const fs = require("fs") as typeof import("fs");
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	const os = require("os") as typeof import("os");
	return {
		isDesktop: true,
		platform: process.platform,
		home: os.homedir(),
		env: process.env,
		readFile: (p) => fs.promises.readFile(p, "utf8"),
	};
}

/** Every `localPath` the desktop app syncs, from each config found. Any error reads as none. */
export async function readDesktopPairRoots(deps?: PairRootDeps): Promise<string[]> {
	try {
		const d = deps ?? nodeDeps();
		if (!d || !d.isDesktop) return [];
		const roots: string[] = [];
		for (const file of desktopConfigCandidates(d.platform, d.home, d.env)) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(await d.readFile(file));
			} catch {
				continue;
			}
			const pairs = (parsed as { pairs?: unknown })?.pairs;
			if (!Array.isArray(pairs)) continue;
			for (const p of pairs) {
				const lp = (p as { localPath?: unknown })?.localPath;
				if (typeof lp === "string" && lp) roots.push(lp);
			}
		}
		return roots;
	} catch {
		return [];
	}
}
