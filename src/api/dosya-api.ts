import { DosyaApiError, DosyaClient } from "dosyadev";
import { ApiError } from "./errors";
import { makeFetch, MAX_RETRY_WAIT_SECONDS, parseRetryAfter, withRetry, type RequestUrlFn } from "./http";
import type { FolderChild, Me, ShareLinkInfo, SnapshotFile, SnapshotFolder, SnapshotResult, WorkspaceInfo } from "./types";

interface JsonResult<T> { data: T; headers: Record<string, string> }

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
	if (!headers) return undefined;
	const want = name.toLowerCase();
	for (const k of Object.keys(headers)) if (k.toLowerCase() === want) return headers[k];
	return undefined;
}

/** SDK retries within one upload session (Retry-After waits for 429, backoff for 5xx). */
export const UPLOAD_SESSION_RETRIES = 10;

const CODE_TOKEN = /^[a-z][a-z0-9_]*$/;

/** The machine code of an error body: `code`, `error_code`, or `error` when it is a snake_case token. */
function bodyCode(b: any): string | undefined {
	for (const v of [b?.code, b?.error_code, b?.error]) {
		if (typeof v === "string" && CODE_TOKEN.test(v)) return v;
	}
	return undefined;
}

function toApiError(e: unknown): unknown {
	if (e instanceof DosyaApiError) {
		const d = e.details ?? {};
		const nested = d.details as Record<string, unknown> | undefined;
		const cv = d.current_version ?? d.currentVersion ?? nested?.current_version;
		return new ApiError(e.status, e.errorMessage || e.message, {
			code: e.code ?? (typeof d.code === "string" ? d.code : undefined),
			retryAfter: e.retryAfter,
			currentVersion: typeof cv === "number" ? cv : undefined,
		});
	}
	return e;
}

export class DosyaApi {
	private readonly baseUrl: string;
	private readonly apiKey: string;
	private readonly requestUrl: RequestUrlFn;
	private sdk?: DosyaClient;
	private uploader?: DosyaClient;

	constructor(opts: { baseUrl: string; apiKey: string; requestUrl: RequestUrlFn }) {
		this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
		this.apiKey = opts.apiKey;
		this.requestUrl = opts.requestUrl;
	}

	/** The SDK client, used only for download. Built lazily (it rejects keys not starting "dos_"). */
	private client(): DosyaClient {
		this.sdk ??= new DosyaClient({ apiKey: this.apiKey, baseUrl: this.baseUrl, fetch: makeFetch(this.requestUrl), retry: { maxRetries: 0 } });
		return this.sdk;
	}

	/**
	 * The SDK client for uploads. It retries inside one upload session: a 429 on the bytes PUT
	 * (a per-key requests-per-minute limit) is sent again on the same session after Retry-After.
	 * Without that, every refused PUT started a fresh init, and with four uploads sharing the
	 * key the inits used up the whole allowance: the PUTs starved (seen against the real API).
	 */
	private uploadClient(): DosyaClient {
		this.uploader ??= new DosyaClient({
			apiKey: this.apiKey,
			baseUrl: this.baseUrl,
			fetch: makeFetch(this.requestUrl),
			retry: { maxRetries: UPLOAD_SESSION_RETRIES, maxDelay: MAX_RETRY_WAIT_SECONDS * 1000 },
		});
		return this.uploader;
	}

	private async json<T>(method: string, path: string, body?: unknown, retry: "all" | "429-only" = "all"): Promise<JsonResult<T>> {
		return withRetry(async () => {
			const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" };
			let payload: string | undefined;
			if (body !== undefined) {
				headers["Content-Type"] = "application/json";
				payload = JSON.stringify(body);
			}
			const r = await this.requestUrl({ url: this.baseUrl + path, method, headers, body: payload, throw: false });
			let parsed: any;
			try { parsed = r.text ? JSON.parse(r.text) : undefined; } catch { parsed = undefined; }
			if (r.status < 200 || r.status >= 300) {
				const cv = parsed?.details?.current_version ?? parsed?.current_version;
				throw new ApiError(r.status, (typeof parsed?.error === "string" && parsed.error) || `HTTP ${r.status}`, {
					code: bodyCode(parsed),
					retryAfter: parseRetryAfter(header(r.headers, "retry-after")),
					currentVersion: r.status === 409 && typeof cv === "number" ? cv : undefined,
				});
			}
			return { data: (parsed ?? {}) as T, headers: r.headers ?? {} };
		}, { only429: retry === "429-only" });
	}

	async me(): Promise<Me> {
		const { data } = await this.json<any>("GET", "/api/me");
		const u = data.user ?? {};
		const me: Me = {
			user: { id: u.id, email: u.email, name: u.name },
			plan: typeof u.plan === "string" ? u.plan : u.plan?.name ?? null,
			planId: typeof u.plan === "string" ? u.plan : u.plan?.id ?? null,
		};
		const st = data.storage ?? u.storage;
		if (st && typeof st.used === "number" && typeof st.total === "number") me.storage = { used: st.used, total: st.total };
		const sl = data.share_limits ?? u.share_limits;
		if (sl) me.share_limits = sl;
		return me;
	}

	/** Workspaces the key can see; `storage` is the workspace's used/total bytes when the server sends it. */
	async workspaces(): Promise<WorkspaceInfo[]> {
		const { data } = await this.json<{ workspaces?: any[] }>("GET", "/api/workspaces");
		return (data.workspaces ?? []).map((w) => {
			const out: WorkspaceInfo = { id: w.id, name: w.name };
			const st = w.storage;
			if (st && typeof st.used === "number" && typeof st.total === "number") out.storage = { used: st.used, total: st.total };
			return out;
		});
	}

	/** Direct subfolders of `parentId` (the workspace root when null), for the folder picker. */
	async childFolders(workspaceId: string, parentId: string | null): Promise<FolderChild[]> {
		const q = new URLSearchParams({ workspace_id: workspaceId });
		if (parentId) q.set("parent_id", parentId);
		const { data } = await this.json<{ folders?: any[] }>("GET", `/api/folders/children?${q}`);
		return (data.folders ?? []).map((f) => ({ id: f.id, name: f.name, hasChildren: !!f.has_children }));
	}

	async snapshot(workspaceId: string, folderId: string | null, opts: { since?: number } = {}): Promise<SnapshotResult> {
		const files: SnapshotFile[] = [];
		let folders: SnapshotFolder[] = [];
		let deleted: SnapshotResult["deleted"];
		const withheld = new Set<string>();
		let truncated = false;
		let serverTime = 0;
		let fromClient = false;
		let cursor: string | undefined;
		let first = true;
		const seen = new Set<string>();
		do {
			const q = new URLSearchParams({ workspace_id: workspaceId, limit: "5000", hashes: "1" });
			if (folderId) q.set("folder_id", folderId);
			if (opts.since) q.set("since", String(opts.since));
			if (cursor) q.set("cursor", cursor);
			const { data, headers } = await this.json<any>("GET", `/api/sync/snapshot?${q}`);
			files.push(...(data.files ?? []));
			for (const id of data.withheld_folder_ids ?? []) withheld.add(id);
			if (first) {
				folders = data.folders ?? [];
				if (data.deleted) deleted = data.deleted;
				const ms = Date.parse(header(headers, "date") ?? "");
				if (Number.isFinite(ms)) serverTime = Math.floor(ms / 1000);
				else { serverTime = Math.floor(Date.now() / 1000); fromClient = true; }
				first = false;
			}
			if (data.deleted?.truncated) truncated = true;
			if (data.hasMore && !data.nextCursor) { truncated = true; break; }
			cursor = data.hasMore ? data.nextCursor ?? undefined : undefined;
			// A cursor we already used would loop forever: the listing is partial.
			if (cursor && seen.has(cursor)) { truncated = true; break; }
			if (cursor) seen.add(cursor);
		} while (cursor);
		if (deleted?.truncated) truncated = true;
		const out: SnapshotResult = { files, folders, withheldFolderIds: [...withheld], truncated, serverTime };
		if (deleted) out.deleted = deleted;
		if (fromClient) out.serverTimeFromClient = true;
		return out;
	}

	async createFolder(workspaceId: string, name: string, parentId: string | null): Promise<string> {
		const { data } = await this.json<{ folder?: { id: string }; id?: string }>("POST", "/api/folders", { workspace_id: workspaceId, name, parent_id: parentId }, "429-only");
		const id = data.folder?.id ?? data.id;
		if (!id) throw new Error(`Folder create for "${name}" returned no id`);
		return id;
	}

	async renameFile(id: string, name: string): Promise<void> {
		await this.json("PUT", `/api/files/${encodeURIComponent(id)}/rename`, { name });
	}
	/** With `name`, renames in the same update as the move (one call, so no half-done state). */
	async moveFile(id: string, folderId: string | null, name?: string): Promise<void> {
		const body: Record<string, unknown> = { folder_id: folderId };
		if (name !== undefined) body.name = name;
		await this.json("PUT", `/api/files/${encodeURIComponent(id)}/move`, body);
	}

	/** GET /api/files/:id: the row's name, current version, size, content hash and folder. */
	async fileInfo(id: string): Promise<{ id: string; name: string; version: number; size: number; hash: string | null; folderId: string | null }> {
		const { data } = await this.json<{ file?: any }>("GET", `/api/files/${encodeURIComponent(id)}`);
		const f = data.file;
		if (!f || typeof f.id !== "string") throw new Error(`No file in the answer for ${id}`);
		return {
			id: f.id,
			name: f.name,
			version: typeof f.current_version === "number" ? f.current_version : 1,
			size: typeof f.size_bytes === "number" ? f.size_bytes : 0,
			hash: typeof f.content_hash === "string" ? f.content_hash : null,
			folderId: f.folder_id ?? null,
		};
	}
	async deleteFile(id: string): Promise<void> {
		await this.json("DELETE", `/api/files/${encodeURIComponent(id)}?trash_only=1`);
	}
	async renameFolder(id: string, name: string): Promise<void> {
		await this.json("PUT", `/api/folders/${encodeURIComponent(id)}/rename`, { name });
	}
	async moveFolder(id: string, parentId: string | null): Promise<void> {
		await this.json("PUT", `/api/folders/${encodeURIComponent(id)}/move`, { parent_id: parentId });
	}
	/**
	 * Trashes the folder only when it is empty (`if_empty=1`): false when the server refused
	 * because something is in it (a file we have not seen yet), which is not an error.
	 */
	async deleteFolder(id: string): Promise<boolean> {
		try {
			await this.json("DELETE", `/api/folders/${encodeURIComponent(id)}?trash_only=1&if_empty=1`);
			return true;
		} catch (e) {
			if (e instanceof ApiError && e.status === 409) return false;
			throw e;
		}
	}

	/** The SDK retries inside the session (see uploadClient); only a 429 that outlasts it starts a new session. */
	async upload(p: { workspaceId: string; folderId: string; fileName: string; body: ArrayBuffer; fileId?: string; expectedVersion?: number }): Promise<{ fileId: string; version: number }> {
		return withRetry(async () => {
			try {
				const r = await this.uploadClient().upload.file({
					workspaceId: p.workspaceId,
					folderId: p.folderId,
					fileName: p.fileName,
					body: p.body,
					fileId: p.fileId,
					expectedVersion: p.expectedVersion,
					// One 10 MiB part in flight per upload: with four transfers at once, the SDK's
					// default of 3 meant 12 parts in memory, too much for a phone.
					concurrency: 1,
				});
				return { fileId: r.file.id, version: r.file.version };
			} catch (e) {
				throw toApiError(e);
			}
		}, { only429: true });
	}

	async download(fileId: string): Promise<ArrayBuffer> {
		return withRetry(async () => {
			try { return await this.client().download.arrayBuffer(fileId); } catch (e) { throw toApiError(e); }
		});
	}

	/** A short-lived URL for the bytes; `ttlSeconds` up to 3600 (the server's default is 300). */
	async downloadUrl(fileId: string, ttlSeconds?: number): Promise<string> {
		return withRetry(async () => {
			try { return (await this.client().download.getUrl(fileId, ttlSeconds ? { ttl: ttlSeconds } : {})).url; } catch (e) { throw toApiError(e); }
		});
	}

	async createShare(kind: "file" | "folder", id: string, opts: { expiresInDays?: number; password?: string }): Promise<{ id: string; url: string; expiresAt: number | null }> {
		const body: Record<string, unknown> = {};
		if (opts.expiresInDays !== undefined) body.expires_in_days = opts.expiresInDays;
		if (opts.password !== undefined) body.password = opts.password;
		const { data } = await this.json<{ link: { id: string; url: string; expires_at: number | null } }>("POST", `/api/${kind === "file" ? "files" : "folders"}/${encodeURIComponent(id)}/share`, body, "429-only");
		return { id: data.link.id, url: data.link.url, expiresAt: data.link.expires_at ?? null };
	}

	async listShares(workspaceId: string): Promise<ShareLinkInfo[]> {
		const { data } = await this.json<{ links?: any[] }>("GET", `/api/shares?workspace_id=${encodeURIComponent(workspaceId)}`);
		return (data.links ?? []).map((l) => ({
			...(typeof l.shared_at === "number" ? { sharedAt: l.shared_at } : {}),
			id: l.link_id,
			url: l.url,
			expiresAt: l.expires_at ?? null,
			status: l.status,
			isFolder: !!l.is_folder,
			targetId: (l.is_folder ? l.folder_id : l.file_id) ?? null,
			name: l.display_name,
		}));
	}

	async revokeShare(linkId: string): Promise<void> {
		try {
			await this.json("POST", `/api/shares/${encodeURIComponent(linkId)}/revoke`);
		} catch (e) {
			// 409: already revoked, which is the outcome the caller wanted.
			if (e instanceof ApiError && e.status === 409) return;
			throw e;
		}
	}
}
