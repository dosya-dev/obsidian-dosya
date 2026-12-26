// One sync run with the plugin's current settings: the engine's dependencies, built fresh each time.
import type { DosyaApi } from "../api/dosya-api";
import type { DosyaSettings } from "../settings";
import { makeExcluder } from "../sync/excludes";
import type { LocalVault } from "../sync/local";
import { runSync, type LogEvent, type SyncOutcome } from "../sync/run";
import type { StateStore } from "../sync/state";
import type { RenameQueue } from "./renames";

export interface RunnerHost {
	settings: DosyaSettings;
	configDir: string;
	state: StateStore;
	vault: LocalVault;
	renames: RenameQueue;
	api: () => DosyaApi;
	confirmDeletes: (count: number) => Promise<boolean>;
	log: (e: LogEvent) => void;
	progress: (done: number, total: number) => void;
	onConflicts: (paths: string[]) => void;
	isCancelled: () => boolean;
	/** Saves an open note's editor to disk (no-op when it is not open). */
	saveOpen?: (path: string) => Promise<void>;
	/** Obsidian mobile: big transfers go one at a time (memory). */
	isMobile: boolean;
}

/** On phones, files over this size are transferred one at a time. */
export const MOBILE_SOLO_BYTES = 50 * 1024 * 1024;

export async function runOnce(h: RunnerHost): Promise<SyncOutcome> {
	const s = h.settings;
	if (!s.apiKey || !s.workspaceId || !s.rootFolderId) throw new Error("The plugin is not set up yet");
	const cur = h.state.current();
	// A new workspace or vault folder (or a first run) starts from a clean comparison.
	if (!cur || cur.workspaceId !== s.workspaceId || cur.rootFolderId !== s.rootFolderId) {
		h.state.reset({ workspaceId: s.workspaceId, rootFolderId: s.rootFolderId });
	}
	const renames = h.renames.snapshot();
	try {
		const out = await runSync({
			api: h.api(),
			vault: h.vault,
			state: h.state,
			excluder: makeExcluder({ configDir: h.configDir, syncConfigDir: s.syncConfigDir, patterns: s.excludePatterns }),
			device: s.device,
			localRenames: renames,
			confirmDeletes: h.confirmDeletes,
			log: h.log,
			progress: h.progress,
			now: () => new Date(),
			isCancelled: h.isCancelled,
			...(h.isMobile ? { soloTransferBytes: MOBILE_SOLO_BYTES } : {}),
			...(h.saveOpen ? { saveOpen: h.saveOpen } : {}),
		});
		// Applied renames left the queue during the run. Only a run that got to the end settled
		// the rest; a cancelled or partial run keeps them, so a rename never turns into a delete
		// plus a new upload.
		if (out.status === "ok") h.renames.commit(renames);
		if (out.conflicts.length) h.onConflicts(out.conflicts);
		return out;
	} catch (e) {
		h.log({ at: Date.now(), kind: "error", path: "", detail: e instanceof Error ? e.message : String(e) });
		throw e;
	}
}
