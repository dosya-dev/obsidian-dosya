import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { ApiError } from "./errors";

export type RequestUrlFn = (p: RequestUrlParam) => Promise<RequestUrlResponse>;

const NULL_BODY = new Set([204, 205, 304]);

function headersToRecord(h: HeadersInit | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (!h) return out;
	if (typeof Headers !== "undefined" && h instanceof Headers) {
		h.forEach((v, k) => { out[k] = v; });
	} else if (Array.isArray(h)) {
		for (const [k, v] of h) out[k] = v;
	} else {
		Object.assign(out, h as Record<string, string>);
	}
	return out;
}

async function bodyToRequestBody(body: unknown): Promise<string | ArrayBuffer | undefined> {
	if (body === undefined || body === null) return undefined;
	if (typeof body === "string") return body;
	if (body instanceof ArrayBuffer) return body;
	if (ArrayBuffer.isView(body)) {
		const v = body as ArrayBufferView;
		return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer;
	}
	if (typeof Blob !== "undefined" && body instanceof Blob) return body.arrayBuffer();
	if (body instanceof URLSearchParams) return body.toString();
	throw new Error("makeFetch: unsupported request body type");
}

/** A `fetch` over Obsidian's `requestUrl` (no CORS, works on mobile). Never throws on HTTP status. */
export function makeFetch(requestUrl: RequestUrlFn): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		const headers = headersToRecord(init?.headers);
		const body = await bodyToRequestBody(init?.body);
		const r = await requestUrl({ url, method: init?.method ?? "GET", headers, body, throw: false });
		const status = r.status;
		const resHeaders = new Headers();
		for (const [k, v] of Object.entries(r.headers ?? {})) {
			try { resHeaders.set(k, v); } catch { /* ignore an unrepresentable header */ }
		}
		const payload = NULL_BODY.has(status) ? null : r.arrayBuffer;
		return new Response(payload, { status, headers: resHeaders });
	}) as typeof fetch;
}

const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

/** Longest wait the client will sit through; a server asking for more is surfaced to the caller. */
export const MAX_RETRY_WAIT_SECONDS = 60;

/** `Retry-After` as seconds: delta-seconds or an HTTP-date (relative to `now`). Empty or invalid is absent. */
export function parseRetryAfter(v: string | undefined | null, now: number = Date.now()): number | undefined {
	const t = v?.trim();
	if (!t) return undefined;
	if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
	const ms = Date.parse(t);
	if (!Number.isFinite(ms)) return undefined;
	return Math.max(0, Math.ceil((ms - now) / 1000));
}

/**
 * Total time one call may spend waiting out 429s that carry a `Retry-After`. A per-key
 * requests-per-minute limit answers with short waits (a second or two as its window slides),
 * and with several transfers sharing the key one call can lose that race many times in a row.
 */
export const MAX_TOTAL_429_WAIT_SECONDS = 300;

/**
 * Retries 429 and 5xx `ApiError`s; 409 and other 4xx fail at once.
 * A 429 with `Retry-After` is retried for as long as the waits add up to at most
 * `MAX_TOTAL_429_WAIT_SECONDS`; any other retry counts toward `max` (default 5).
 * `only429` is for non-idempotent requests: a 5xx may have committed, so only a 429 is retried.
 * A `Retry-After` above 60 s is not waited out: the error is thrown with `retryAfter` set.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: { max?: number; only429?: boolean } = {}): Promise<T> {
	const max = opts.max ?? 5;
	let attempt = 0;
	let waited429 = 0;
	for (;;) {
		try {
			return await fn();
		} catch (e) {
			const retryable = e instanceof ApiError && (e.status === 429 || (!opts.only429 && e.status >= 500));
			if (!retryable) throw e;
			const ra = (e as ApiError).retryAfter;
			if (ra !== undefined && ra > MAX_RETRY_WAIT_SECONDS) throw e;
			if ((e as ApiError).status === 429 && ra !== undefined) {
				// At least a second: a "Retry-After: 0" must still use up the budget, never hot-loop.
				const wait = Math.max(ra, 1);
				if (waited429 + wait > MAX_TOTAL_429_WAIT_SECONDS) throw e;
				waited429 += wait;
				await sleep(wait * 1000);
				continue;
			}
			if (attempt >= max) throw e;
			const base = 2 ** attempt * 500;
			attempt++;
			await sleep(ra !== undefined ? ra * 1000 : base + Math.random() * base * 0.2);
		}
	}
}
