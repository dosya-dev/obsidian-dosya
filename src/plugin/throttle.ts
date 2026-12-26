// Pure timing rules for the plugin's notices and triggers (no obsidian import).

/** True at most once per `windowMs`. */
export class Throttle {
	private last: number | null = null;
	constructor(private readonly windowMs: number) {}

	take(now: number): boolean {
		if (this.last !== null && now - this.last < this.windowMs) return false;
		this.last = now;
		return true;
	}
}

/** A run's conflicts or errors are shown at most this often on automatic runs (mobile has no status bar). */
export const RUN_NOTICE_EVERY_MS = 10 * 60_000;
/** The "resume" trigger (the app comes back to the front) runs a sync at most this often. */
export const RESUME_EVERY_MS = 60_000;

export type RunNotice = { kind: "conflicts" | "errors"; count: number };

/** Which notices to show after a run: always after a manual sync, else once per 10 minutes per kind. */
export class RunNotices {
	private readonly gate = { conflicts: new Throttle(RUN_NOTICE_EVERY_MS), errors: new Throttle(RUN_NOTICE_EVERY_MS) };

	after(out: { conflicts: unknown[]; errors: unknown[] }, manual: boolean, now: number): RunNotice[] {
		const res: RunNotice[] = [];
		const counts = { conflicts: out.conflicts.length, errors: out.errors.length };
		for (const kind of ["conflicts", "errors"] as const) {
			if (counts[kind] === 0) continue;
			const allowed = this.gate[kind].take(now);
			if (allowed || manual) res.push({ kind, count: counts[kind] });
		}
		return res;
	}
}
