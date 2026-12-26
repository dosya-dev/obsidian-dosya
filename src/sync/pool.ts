/**
 * Run `fn` over `items`, at most `limit` at once, never two items sharing a key at once.
 * `fn` should catch its own per-item failures; a rejection aborts the pool: nothing new
 * starts, the running items finish, then the pool rejects with the first error.
 * `stop()` true: nothing new starts and the pool resolves once the running items settle.
 * `opts.solo`: items it marks go through a lane of one slot (inside `limit`): at most one of them
 * runs at a time, while the other slots keep taking the rest.
 */
export async function runPool<T>(
	items: T[],
	limit: number,
	keyOf: (t: T) => string,
	fn: (t: T) => Promise<void>,
	stop?: () => boolean,
	opts: { solo?: (t: T) => boolean } = {},
): Promise<void> {
	const pending = items.slice();
	const busy = new Set<string>();
	let active = 0;
	let soloActive = false;
	let failure: { error: unknown } | null = null;
	await new Promise<void>((resolve) => {
		const pump = (): void => {
			if (failure || stop?.()) pending.length = 0;
			if (pending.length === 0 && active === 0) {
				resolve();
				return;
			}
			for (let i = 0; i < pending.length && active < limit; ) {
				const key = keyOf(pending[i]);
				const solo = opts.solo?.(pending[i]) ?? false;
				if (busy.has(key) || (solo && soloActive)) {
					i++;
					continue;
				}
				const [item] = pending.splice(i, 1);
				busy.add(key);
				active++;
				if (solo) soloActive = true;
				Promise.resolve()
					.then(() => fn(item))
					.catch((error: unknown) => {
						failure ??= { error };
					})
					.finally(() => {
						busy.delete(key);
						if (solo) soloActive = false;
						active--;
						pump();
					});
			}
		};
		pump();
	});
	if (failure) throw (failure as { error: unknown }).error;
}
