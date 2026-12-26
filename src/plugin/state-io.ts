import type { StateIo } from "../sync/state";

/** The parts of Obsidian's DataAdapter the state file needs. */
export type StateAdapter = {
	exists(p: string): Promise<boolean>;
	read(p: string): Promise<string>;
	write(p: string, data: string): Promise<void>;
	remove(p: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	mkdir(p: string): Promise<void>;
};

export const STATE_FILE = "sync-state.json";

/**
 * The sync state file in `dir` (the plugin folder), written atomically: the JSON goes to
 * `sync-state.json.tmp` first, and only once that write succeeded is the target removed and the
 * tmp renamed over it (the adapter's rename fails on some platforms when the target exists).
 * A crash between remove and rename leaves only the tmp, which `read` then uses.
 */
export function makeStateIo(adapter: StateAdapter, dir: string): StateIo {
	const target = `${dir}/${STATE_FILE}`;
	const tmp = `${target}.tmp`;
	return {
		async read() {
			if (await adapter.exists(target)) return adapter.read(target);
			if (await adapter.exists(tmp)) return adapter.read(tmp);
			return null;
		},
		async write(s) {
			if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
			await adapter.write(tmp, s);
			if (await adapter.exists(target)) await adapter.remove(target);
			await adapter.rename(tmp, target);
		},
	};
}
