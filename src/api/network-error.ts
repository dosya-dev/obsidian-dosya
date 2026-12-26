import type { RequestUrlFn } from "./http";

/** dosya's servers could not be reached: `requestUrl` threw (it never throws on an HTTP status with `throw: false`). */
export class NetworkError extends Error {
	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause));
		this.name = "NetworkError";
		(this as { cause?: unknown }).cause = cause;
	}
}

/** True when `e`, or an error it wraps (`cause`), is a NetworkError. */
export function isNetworkError(e: unknown): boolean {
	for (let cur: unknown = e, depth = 0; cur && depth < 5; depth++) {
		if (cur instanceof NetworkError) return true;
		cur = (cur as { cause?: unknown }).cause;
	}
	return false;
}

/** Wraps `requestUrl` so a transport failure surfaces as NetworkError. */
export function markNetworkErrors(requestUrl: RequestUrlFn): RequestUrlFn {
	return async (p) => {
		try {
			return await requestUrl(p);
		} catch (e) {
			throw new NetworkError(e);
		}
	};
}
