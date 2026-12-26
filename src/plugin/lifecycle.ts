// Hand-over between plugin instances. Obsidian does not wait for onunload's promise, so on a
// reload (or disable then enable) the new instance can load while the old one's run is still
// settling its last transfers and saving their bases. The old instance publishes that work
// here; the new one waits for it (bounded) before it reads the state file. If the wait times
// out, the old instance is marked superseded and must not write the state file again.
// Each vault window has its own `window`.

const KEY = "__dosyaObsidianActiveRun";
export const HANDOVER_WAIT_MS = 10_000;

type Handover = { done: Promise<void>; superseded: boolean };
type Holder = Record<string, Handover | undefined>;

function holder(): Holder {
	return globalThis as unknown as Holder;
}

/** Waits for `p`, but at most `ms`. Resolves true when `p` settled in time. Never rejects. */
export function settleWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		const t = setTimeout(() => resolve(false), ms);
		p.then(
			() => { clearTimeout(t); resolve(true); },
			() => { clearTimeout(t); resolve(true); },
		);
	});
}

/**
 * Called from onunload with the work still settling (the run, then its final state save).
 * Returns `superseded()`: true once a new instance stopped waiting and owns the state file.
 */
export function publishActiveRun(p: Promise<unknown>): { superseded: () => boolean } {
	const h = holder();
	const entry: Handover = { done: p.then(() => {}, () => {}), superseded: false };
	h[KEY] = entry;
	void entry.done.then(() => {
		if (h[KEY] === entry) delete h[KEY];
	});
	return { superseded: () => entry.superseded };
}

/** Called by a new instance before it loads the state file. */
export async function waitForPreviousRun(ms: number = HANDOVER_WAIT_MS): Promise<void> {
	const h = holder();
	const prev = h[KEY];
	if (!prev) return;
	if (!(await settleWithin(prev.done, ms))) {
		prev.superseded = true;
		if (h[KEY] === prev) delete h[KEY];
	}
}
