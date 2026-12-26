import type { LogEvent } from "../sync/run";

/** The last `max` sync log events, newest last, with change listeners for the log view. */
export class SyncLog {
	private items: LogEvent[] = [];
	private listeners = new Set<() => void>();
	constructor(private readonly max = 500) {}

	add(e: LogEvent): void {
		this.items.push(e);
		if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
		this.emit();
	}
	entries(): readonly LogEvent[] {
		return this.items;
	}
	clear(): void {
		this.items = [];
		this.emit();
	}
	onChange(cb: () => void): () => void {
		this.listeners.add(cb);
		return () => this.listeners.delete(cb);
	}
	private emit(): void {
		for (const cb of [...this.listeners]) cb();
	}
}

/** Paths that ended a run in conflict (both versions kept), until the user clears the list. */
export class ConflictList {
	private paths: string[] = [];
	private listeners = new Set<() => void>();

	add(paths: readonly string[]): void {
		let changed = false;
		for (const p of paths) {
			if (!this.paths.includes(p)) {
				this.paths.push(p);
				changed = true;
			}
		}
		if (changed) this.emit();
	}
	list(): readonly string[] {
		return this.paths;
	}
	clear(): void {
		this.paths = [];
		this.emit();
	}
	onChange(cb: () => void): () => void {
		this.listeners.add(cb);
		return () => this.listeners.delete(cb);
	}
	private emit(): void {
		for (const cb of [...this.listeners]) cb();
	}
}
