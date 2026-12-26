/** A non-2xx answer from the dosya API (or the SDK). */
export class ApiError extends Error {
	status: number;
	/** The body's machine-readable `code`, when the answer was JSON and had one. */
	code?: string;
	/** Seconds from a `Retry-After` header. */
	retryAfter?: number;
	/** From a 409 `version_conflict` body: the file's current version on dosya. */
	currentVersion?: number;

	constructor(status: number, message: string, extra: { code?: string; retryAfter?: number; currentVersion?: number } = {}) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.code = extra.code;
		this.retryAfter = extra.retryAfter;
		this.currentVersion = extra.currentVersion;
	}
}
