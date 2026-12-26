// When to sync: edits debounce, everything else runs now, and only one run happens at a time.
import { isNetworkError } from "../api/network-error";
import type { SyncOutcome } from "./run";

export type SyncTrigger = "startup" | "interval" | "edit" | "manual" | "resume";
export type ControllerState = "idle" | "syncing" | "offline" | "error" | "conflicts";

export interface Timers {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

export interface ControllerOpts {
	/** Quiet time after the last edit before a run (read on every edit, so a settings change applies). */
	debounceMs?: () => number;
}

const DEFAULT_DEBOUNCE_MS = 10_000;

export class SyncController {
	state: ControllerState = "idle";
	progress: { done: number; total: number } | null = null;
	conflictCount = 0;
	lastOutcome: SyncOutcome | null = null;
	lastError: unknown = null;
	lastTrigger: SyncTrigger | null = null;

	private running = false;
	private current: Promise<void> | null = null;
	private paused = 0;
	private cancelled = false;
	private followUp = false;
	private editTimer: unknown = null;
	private disposed = false;
	private listeners = new Set<() => void>();
	private readonly debounceMs: () => number;

	constructor(private readonly runner: () => Promise<SyncOutcome>, private readonly timers: Timers, opts: ControllerOpts = {}) {
		this.debounceMs = opts.debounceMs ?? (() => DEFAULT_DEBOUNCE_MS);
	}

	request(trigger: SyncTrigger): void {
		if (this.disposed) return;
		if (trigger === "edit") {
			this.clearEditTimer();
			this.editTimer = this.timers.setTimeout(() => {
				this.editTimer = null;
				this.start("edit");
			}, Math.max(0, this.debounceMs()));
			return;
		}
		// A run now covers any edit still waiting.
		this.clearEditTimer();
		this.start(trigger);
	}

	/** Called by the runner's progress callback. */
	reportProgress(done: number, total: number): void {
		if (!this.running) return;
		this.progress = { done, total };
		this.emit();
	}

	onChange(cb: () => void): () => void {
		this.listeners.add(cb);
		return () => this.listeners.delete(cb);
	}

	get isRunning(): boolean {
		return this.running;
	}

	/** True once `cancel()` was called: the runner checks it between actions and stops. */
	isCancelled(): boolean {
		return this.cancelled;
	}

	/** Resolves when no run is in flight. */
	idle(): Promise<void> {
		return this.current ?? Promise.resolve();
	}

	/**
	 * Waits for the run in flight, then holds every new run until `resume()`. Requests made
	 * meanwhile become one run after resume. Pauses nest.
	 */
	async pause(): Promise<void> {
		this.paused++;
		while (this.current) await this.current;
	}

	resume(): void {
		if (this.paused === 0) return;
		this.paused--;
		if (this.paused === 0 && this.followUp && !this.disposed) {
			this.followUp = false;
			this.start("manual");
		}
	}

	/** Stops future runs and asks the one in flight to stop after its current actions. */
	cancel(): void {
		this.cancelled = true;
		this.dispose();
	}

	dispose(): void {
		this.disposed = true;
		this.clearEditTimer();
		this.listeners.clear();
	}

	private start(trigger: SyncTrigger): void {
		if (this.disposed) return;
		if (this.running || this.paused > 0) {
			this.followUp = true;
			return;
		}
		const p = this.run(trigger);
		this.current = p;
		void p.finally(() => {
			if (this.current === p) this.current = null;
		});
	}

	private async run(trigger: SyncTrigger): Promise<void> {
		this.running = true;
		this.lastTrigger = trigger;
		this.state = "syncing";
		this.progress = null;
		this.emit();
		try {
			const out = await this.runner();
			this.lastOutcome = out;
			this.lastError = null;
			this.conflictCount = out.conflicts.length;
			this.state = out.errors.length > 0 ? "error" : out.conflicts.length > 0 ? "conflicts" : "idle";
		} catch (e) {
			this.lastError = e;
			this.state = isNetworkError(e) ? "offline" : "error";
		}
		this.progress = null;
		const again = this.followUp && !this.disposed && this.paused === 0;
		if (again) this.followUp = false;
		// Still "running" through emit when a follow-up is due, so a listener's request joins it.
		this.running = again;
		this.emit();
		// The follow-up is chained onto this run's promise, so idle() and pause() wait for it too.
		if (again) await this.run("manual");
	}

	private clearEditTimer(): void {
		if (this.editTimer !== null) {
			this.timers.clearTimeout(this.editTimer);
			this.editTimer = null;
		}
	}

	private emit(): void {
		for (const cb of [...this.listeners]) {
			try {
				cb();
			} catch {
				// A broken listener must not stop the others or the controller.
			}
		}
	}
}
