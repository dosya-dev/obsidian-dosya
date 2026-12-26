// One sync run: list dosya, scan the vault, plan, confirm mass deletes, execute, and save
// the watermark only when the run got to the end.
import { type ExecContext, type LogEvent, type SyncApi } from "./exec-context";
import { execute } from "./executor";
import type { Excluder } from "./excludes";
import { scanLocal, type LocalVault } from "./local";
import { plan } from "./plan";
import { getRec, recordToMap } from "./records";
import { RemoteFolders } from "./remote-folders";
import { appliedEntries, liveRenames, removeHints } from "./rename-hints";
import { loadRemote, OFFLOAD_FOLDER } from "./remote-picture";
import type { StateStore } from "./state";
import type { Action, RemoteEntry, VaultPath } from "./types";

export type { LogEvent, SyncApi } from "./exec-context";

export type SyncOutcome = { status: "ok" | "partial" | "cancelled"; conflicts: VaultPath[]; errors: { path: VaultPath; message: string }[] };

export interface SyncDeps {
	api: SyncApi;
	vault: LocalVault;
	state: StateStore;
	excluder: Excluder;
	device: string;
	localRenames: { from: VaultPath; to: VaultPath }[];
	confirmDeletes: (count: number) => Promise<boolean>;
	log: (e: LogEvent) => void;
	progress: (done: number, total: number) => void;
	now: () => Date;
	/** Saves the editor of an open note before the engine writes over it (see ExecContext.saveOpen). */
	saveOpen?: (p: VaultPath) => Promise<void>;
	/** Phones: transfers of files over this many bytes run one at a time (see ExecContext). */
	soloTransferBytes?: number;
	/** Checked between actions: once true no new action starts, the bases so far are saved, the watermark is not, and the run returns "cancelled". */
	isCancelled?: () => boolean;
}

/** Seconds of overlap between one poll's server time and the next poll's `since`. */
export const WATERMARK_OVERLAP_S = 2;

const isDelete = (a: Action) => a.kind === "deleteRemote" || a.kind === "trashLocal";

export async function runSync(deps: SyncDeps): Promise<SyncOutcome> {
	const cancelled = (): boolean => deps.isCancelled?.() ?? false;
	const stopped = (): SyncOutcome => ({ status: "cancelled", conflicts: [], errors: [] });
	const st = deps.state.current();
	if (!st) throw new Error("No sync state loaded; reset it with the workspace and vault folder first");
	const at = () => deps.now().getTime();
	const excluded = (p: VaultPath) => p === OFFLOAD_FOLDER || p.startsWith(`${OFFLOAD_FOLDER}/`) || deps.excluder(p);

	const pic = await loadRemote(deps.api, deps.state, Math.floor(at() / 1000));
	if (pic.serverTimeFromClient) deps.log({ at: at(), kind: "error", path: "", detail: "server time unavailable, using device clock" });
	// One skip line per path per run, whichever side saw it first.
	const skipLogged = new Set<VaultPath>();
	const logSkip = (path: VaultPath, reason: string) => {
		if (skipLogged.has(path)) return;
		skipLogged.add(path);
		deps.log({ at: at(), kind: "skip", path, detail: reason });
	};
	for (const s of pic.skipped) logSkip(s.path, s.reason);

	const remote = new Map<VaultPath, RemoteEntry>();
	const hiddenRemote = new Set<VaultPath>(pic.skipped.map((s) => s.path));
	for (const [p, r] of pic.entries) {
		if (excluded(p)) hiddenRemote.add(p);
		else remote.set(p, r);
	}
	const base = recordToMap(st.base);
	// A path the listing could not show is unknown, not deleted: never trash, drop or delete it.
	// That covers a skipped path itself and a based file whose id now sits at a skipped path.
	const skippedIds = new Set(pic.skipped.flatMap((s) => (s.fileId ? [s.fileId] : [])));
	const held = new Set<VaultPath>(pic.skipped.map((s) => s.path).filter((p) => !remote.has(p)));
	for (const b of base.values()) if (skippedIds.has(b.fileId)) held.add(b.path);
	const skipDir = deps.excluder.prunesDir;
	const local = await scanLocal(deps.vault, base, excluded, remote, {
		onUnstorable: (p) => logSkip(p, "invalid-name"),
		...(skipDir ? { skipDir: (d: VaultPath) => d === OFFLOAD_FOLDER || skipDir(d) } : {}),
	});
	// Queued renames that can no longer apply (already applied, or obsolete) go now; a hint whose
	// `from` still has a base always stays. See rename-hints.ts.
	const renames = liveRenames(deps.localRenames, (p) => base.has(p), (p) => local.has(p));
	if (renames.length < deps.localRenames.length) {
		const kept = new Set(renames);
		const stale = deps.localRenames.filter((r) => !kept.has(r));
		deps.state.update((s) => removeHints(s.pendingRenames, stale));
	}
	const planned = plan({
		local,
		remote,
		base,
		firstSync: st.watermark === null,
		remoteTruncated: pic.incomplete,
		localRenames: renames,
		held,
	});

	// A file whose mtime moved (git, iCloud, a touch) but whose bytes still match the base:
	// keep its new mtime, or every later scan hashes it again.
	const touched = [...local.values()].filter((l) => {
		const b = base.get(l.path);
		return b && b.hash !== null && l.hash === b.hash && l.size === b.size && l.mtime !== b.localMtime;
	});
	if (touched.length > 0) {
		deps.state.update((s) => {
			for (const l of touched) {
				const b = getRec(s.base, l.path);
				if (b && b.hash === l.hash) b.localMtime = l.mtime;
			}
		});
	}

	if (cancelled()) return stopped();
	let actions = planned.actions;
	let declined = false;
	if (planned.needsDeleteConfirmation && planned.deleteCount > 0 && !(await deps.confirmDeletes(planned.deleteCount))) {
		declined = true;
		actions = actions.filter((a) => !isDelete(a));
	}

	if (cancelled()) return stopped();
	const ctx: ExecContext = {
		api: deps.api,
		vault: deps.vault,
		state: deps.state,
		workspaceId: st.workspaceId,
		device: deps.device,
		now: deps.now,
		log: deps.log,
		progress: deps.progress,
		local,
		remote,
		hiddenRemote,
		folders: new RemoteFolders(deps.api, st.workspaceId, deps.state, pic.folderIds),
		conflicts: [],
		errors: [],
		isCancelled: cancelled,
		// An applied rename's hints are used up whatever the run's final status: a later run must
		// never try them again (a stale A→B would swallow the next B→C).
		onRenamed: (from, to) => {
			const used = appliedEntries(renames, from, to);
			if (used.length > 0) deps.state.update((s) => removeHints(s.pendingRenames, used));
		},
	};
	if (deps.soloTransferBytes !== undefined) ctx.soloTransferBytes = deps.soloTransferBytes;
	if (deps.saveOpen) ctx.saveOpen = deps.saveOpen;
	try {
		await execute(actions, ctx);
	} finally {
		// Keep completed actions' base even when the run is aborted or cancelled: execute has let
		// the in-flight actions settle, so every base recorded so far is saved here. Without it the
		// next run would see those files as changed on both sides and make conflict copies.
		await deps.state.flush().catch(() => {});
	}
	if (cancelled()) return { status: "cancelled", conflicts: ctx.conflicts, errors: ctx.errors };

	deps.state.update((s) => void (s.watermark = pic.serverTime - WATERMARK_OVERLAP_S));
	await deps.state.flush();
	return {
		status: declined || ctx.errors.length > 0 ? "partial" : "ok",
		conflicts: ctx.conflicts,
		errors: ctx.errors,
	};
}
