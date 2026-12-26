/** How long a fetched download URL is reused (the URL itself is asked for with a longer life). */
export const URL_CACHE_MS = 10 * 60_000;

/** Download URLs by file id, reused for 10 minutes; one request per id at a time; failures are not kept. */
export class UrlCache {
	private entries = new Map<string, { at: number; url: Promise<string> }>();

	constructor(private readonly fetchUrl: (fileId: string) => Promise<string>, private readonly now: () => number = Date.now) {}

	get(fileId: string): Promise<string> {
		const hit = this.entries.get(fileId);
		if (hit && this.now() - hit.at <= URL_CACHE_MS) return hit.url;
		const url = this.fetchUrl(fileId);
		const entry = { at: this.now(), url };
		this.entries.set(fileId, entry);
		url.catch(() => {
			if (this.entries.get(fileId) === entry) this.entries.delete(fileId);
		});
		return url;
	}

	clear(): void {
		this.entries.clear();
	}
}

export type MediaKind = "img" | "video" | "audio" | "file";

const KINDS: Record<string, MediaKind> = {};
for (const e of ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"]) KINDS[e] = "img";
for (const e of ["mp4", "webm", "mov", "m4v", "ogv", "mkv"]) KINDS[e] = "video";
for (const e of ["mp3", "wav", "m4a", "ogg", "oga", "flac", "aac", "opus"]) KINDS[e] = "audio";

export function mediaKind(name: string): MediaKind {
	const dot = name.lastIndexOf(".");
	if (dot < 0) return "file";
	return Object.prototype.hasOwnProperty.call(KINDS, name.slice(dot + 1).toLowerCase()) ? KINDS[name.slice(dot + 1).toLowerCase()] : "file";
}
