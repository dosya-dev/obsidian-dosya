import picomatch from "picomatch";
import type { VaultPath } from "./types";

export interface ExcludeOpts {
	configDir: string;
	syncConfigDir: boolean;
	patterns: string[];
}

/** An excluder; `prunesDir` names folders whose whole subtree it excludes, so a walk can skip them. */
export type Excluder = ((p: VaultPath) => boolean) & { prunesDir?: (dir: VaultPath) => boolean };

export function makeExcluder(opts: ExcludeOpts): Excluder {
	const cfg = opts.configDir.replace(/^\/+|\/+$/g, "");
	const always = new Set([`${cfg}/workspace.json`, `${cfg}/workspace-mobile.json`, ]);
	const alwaysGlobs = picomatch([".trash/**", ".git/**", "**/.DS_Store"], { dot: true });
	const user = opts.patterns.filter((p) => p.trim() !== "");
	const userMatch = user.length ? picomatch(user, { dot: true }) : () => false;
	const ex: Excluder = (p) => {
		if (p.startsWith(`${cfg}/plugins/dosya/`) || always.has(p) || alwaysGlobs(p)) return true;
		if (!opts.syncConfigDir && (p === cfg || p.startsWith(`${cfg}/`))) return true;
		return userMatch(p);
	};
	// Only the prefix rules: a user glob can exclude some of a folder's files and not others.
	ex.prunesDir = (d) => d === `${cfg}/plugins/dosya` || d === ".trash" || d === ".git" || (!opts.syncConfigDir && d === cfg);
	return ex;
}
