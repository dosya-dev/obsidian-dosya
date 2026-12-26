import { describe, it, expect, vi } from "vitest";
import { DosyaApi } from "./dosya-api";
import { ApiError } from "./errors";
import type { RequestUrlFn } from "./http";

interface Call { url: string; method?: string; headers?: Record<string, string>; body?: any }
function fake(handler: (c: Call) => { status?: number; json?: unknown; headers?: Record<string, string> }) {
	const calls: Call[] = [];
	const fn: RequestUrlFn = async (p: any) => {
		calls.push(p);
		const r = handler(p);
		const text = r.json === undefined ? "" : JSON.stringify(r.json);
		return { status: r.status ?? 200, headers: r.headers ?? {}, text, json: r.json, arrayBuffer: new TextEncoder().encode(text).buffer } as any;
	};
	return { fn, calls };
}
const mk = (handler: Parameters<typeof fake>[0]) => {
	const f = fake(handler);
	const api = new DosyaApi({ baseUrl: "https://api.dosya.dev/", apiKey: "dos_test", requestUrl: f.fn });
	return { api, ...f };
};
const file = (id: string) => ({ id, name: id + ".md", size_bytes: 1, folder_id: null, updated_at: 1, current_version: 1 });

describe("snapshot", () => {
	it("pages until no cursor, folders from first page, sends hashes/limit", async () => {
		const { api, calls } = mk((c) => {
			const u = new URL(c.url);
			if (!u.searchParams.get("cursor")) return { json: { ok: true, files: [file("a")], folders: [{ id: "f", name: "F", parent_id: null }], hasMore: true, nextCursor: "a", withheld_folder_ids: ["L"] }, headers: { date: "Sun, 20 Dec 2026 00:00:00 GMT" } };
			return { json: { ok: true, files: [file("b")], folders: [], hasMore: false, nextCursor: null } };
		});
		const r = await api.snapshot("ws", "root", { since: 50 });
		expect(r.files.map((f) => f.id)).toEqual(["a", "b"]);
		expect(r.folders.map((f) => f.id)).toEqual(["f"]);
		expect(r.withheldFolderIds).toEqual(["L"]);
		expect(r.truncated).toBe(false);
		expect(calls).toHaveLength(2);
		const u0 = new URL(calls[0].url);
		expect(u0.pathname).toBe("/api/sync/snapshot");
		expect(u0.searchParams.get("hashes")).toBe("1");
		expect(u0.searchParams.get("limit")).toBe("5000");
		expect(u0.searchParams.get("workspace_id")).toBe("ws");
		expect(u0.searchParams.get("folder_id")).toBe("root");
		expect(u0.searchParams.get("since")).toBe("50");
		expect(new URL(calls[1].url).searchParams.get("cursor")).toBe("a");
		expect(calls[0].headers!.Authorization).toBe("Bearer dos_test");
	});
	it("hasMore without cursor → truncated", async () => {
		const { api } = mk(() => ({ json: { ok: true, files: [file("a")], folders: [], hasMore: true, nextCursor: null } }));
		const r = await api.snapshot("ws", null, {});
		expect(r.truncated).toBe(true);
		expect(r.withheldFolderIds).toEqual([]);
	});
	it("deleted.truncated → truncated, deleted passed through", async () => {
		const { api } = mk(() => ({ json: { ok: true, files: [], folders: [], hasMore: false, deleted: { files: ["x"], folders: [], truncated: true } } }));
		const r = await api.snapshot("ws", null, { since: 5 });
		expect(r.truncated).toBe(true);
		expect(r.deleted).toEqual({ files: ["x"], folders: [], truncated: true });
	});
	it("serverTime from Date header", async () => {
		const { api } = mk(() => ({ json: { ok: true, files: [], folders: [], hasMore: false }, headers: { Date: "Sun, 20 Dec 2026 01:02:03 GMT" } }));
		const r = await api.snapshot("ws", null, {});
		expect(r.serverTime).toBe(Date.UTC(2026, 11, 20, 1, 2, 3) / 1000);
		expect(r.serverTimeFromClient).toBeUndefined();
	});
	it("serverTime falls back to client clock when Date missing", async () => {
		const { api } = mk(() => ({ json: { ok: true, files: [], folders: [], hasMore: false } }));
		const before = Math.floor(Date.now() / 1000);
		const r = await api.snapshot("ws", null, {});
		expect(r.serverTimeFromClient).toBe(true);
		expect(r.serverTime).toBeGreaterThanOrEqual(before);
	});
});

describe("requests", () => {
	it("deleteFile sends trash_only=1", async () => {
		const { api, calls } = mk(() => ({ json: { ok: true } }));
		await api.deleteFile("f 1");
		expect(calls[0].method).toBe("DELETE");
		expect(calls[0].url).toBe("https://api.dosya.dev/api/files/f%201?trash_only=1");
	});
	it("deleteFolder sends trash_only=1 and if_empty=1", async () => {
		const { api, calls } = mk(() => ({ json: { ok: true } }));
		expect(await api.deleteFolder("d1")).toBe(true);
		expect(calls[0].method).toBe("DELETE");
		expect(calls[0].url).toBe("https://api.dosya.dev/api/folders/d1?trash_only=1&if_empty=1");
	});
	it("deleteFolder: the server's not-empty refusal is a no-op", async () => {
		const { api } = mk(() => ({ status: 409, json: { ok: false, error: "Folder is not empty" } }));
		expect(await api.deleteFolder("d1")).toBe(false);
	});
	it("moveFolder sends parent_id; createFolder returns id", async () => {
		const { api, calls } = mk((c) => (c.method === "POST" ? { status: 201, json: { ok: true, folder: { id: "new" } } } : { json: { ok: true } }));
		expect(await api.createFolder("ws", "N", "p")).toBe("new");
		expect(JSON.parse(calls[0].body)).toEqual({ workspace_id: "ws", name: "N", parent_id: "p" });
		expect(calls[0].headers!["Content-Type"]).toBe("application/json");
		await api.moveFolder("d1", null);
		expect(calls[1].url).toBe("https://api.dosya.dev/api/folders/d1/move");
		expect(JSON.parse(calls[1].body)).toEqual({ parent_id: null });
	});
	it("non-2xx → ApiError with code, retryAfter, currentVersion", async () => {
		const { api } = mk(() => ({ status: 409, json: { ok: false, error: "version_conflict", current_version: 7 }, headers: { "retry-after": "2" } }));
		await expect(api.renameFile("f", "x")).rejects.toMatchObject({ status: 409, code: "version_conflict", currentVersion: 7, retryAfter: 2 });
	});
	it("retries 503 then succeeds", async () => {
		vi.useFakeTimers();
		let n = 0;
		const { api } = mk(() => (n++ === 0 ? { status: 503, json: { ok: false, error: "x" }, headers: { "retry-after": "1" } } : { json: { ok: true, workspaces: [{ id: "w", name: "W", extra: 1 }] } }));
		const p = api.workspaces();
		await vi.advanceTimersByTimeAsync(1100);
		await expect(p).resolves.toEqual([{ id: "w", name: "W" }]);
		vi.useRealTimers();
	});
	it("me maps the real response; share_limits optional", async () => {
		const { api } = mk(() => ({ json: { ok: true, user: { id: "u", email: "e@x", name: "N", plan: { id: "pro", name: "Pro" } }, share_limits: { max_active_links: 5, max_expiry_days: null } } }));
		expect(await api.me()).toEqual({ user: { id: "u", email: "e@x", name: "N" }, plan: "Pro", planId: "pro", share_limits: { max_active_links: 5, max_expiry_days: null } });
		const b = mk(() => ({ json: { ok: true, user: { id: "u", email: "e", name: "N" } } }));
		expect((await b.api.me()).plan).toBeNull();
	});
	it("createShare posts expires_in_days/password to files|folders", async () => {
		const { api, calls } = mk(() => ({ status: 201, json: { ok: true, link: { id: "L", url: "https://s/x", expires_at: 99 } } }));
		expect(await api.createShare("file", "f1", { expiresInDays: 7, password: "pw" })).toEqual({ id: "L", url: "https://s/x", expiresAt: 99 });
		expect(calls[0].url).toBe("https://api.dosya.dev/api/files/f1/share");
		expect(JSON.parse(calls[0].body)).toEqual({ expires_in_days: 7, password: "pw" });
		await api.createShare("folder", "d1", {});
		expect(calls[1].url).toBe("https://api.dosya.dev/api/folders/d1/share");
	});
	it("revokeShare / listShares", async () => {
		const { api, calls } = mk((c) => (c.url.includes("/revoke") ? { json: { ok: true } } : { json: { ok: true, links: [{ link_id: "L", url: "u", expires_at: null, status: "active", is_folder: false, file_id: "f", folder_id: null, display_name: "a.md", shared_at: 50 }] } }));
		expect(await api.listShares("ws")).toEqual([{ id: "L", url: "u", expiresAt: null, status: "active", isFolder: false, targetId: "f", name: "a.md", sharedAt: 50 }]);
		expect(calls[0].url).toBe("https://api.dosya.dev/api/shares?workspace_id=ws");
		await api.revokeShare("L");
		expect(calls[1].method).toBe("POST");
		expect(calls[1].url).toBe("https://api.dosya.dev/api/shares/L/revoke");
	});
});

describe("error handling, retries, paging and planId", () => {
	it("error code falls back to error_code then snake_case error; prose error gives no code", async () => {
		const a = mk(() => ({ status: 400, json: { ok: false, error_code: "bad_thing", error: "Bad thing happened" } }));
		await expect(a.api.renameFile("f", "x")).rejects.toMatchObject({ code: "bad_thing" });
		const b = mk(() => ({ status: 403, json: { ok: false, error: "folder_locked" } }));
		await expect(b.api.renameFile("f", "x")).rejects.toMatchObject({ code: "folder_locked" });
		const c = mk(() => ({ status: 400, json: { ok: false, error: "Name is required" } }));
		await expect(c.api.renameFile("f", "x")).rejects.toMatchObject({ status: 400, code: undefined });
	});
	it("createShare 503 is not retried", async () => {
		const { api, calls } = mk(() => ({ status: 503, json: { ok: false, error: "down" } }));
		await expect(api.createShare("file", "f", {})).rejects.toMatchObject({ status: 503 });
		expect(calls).toHaveLength(1);
	});
	it("createFolder 503 is not retried", async () => {
		const { api, calls } = mk(() => ({ status: 503, json: { ok: false, error: "down" } }));
		await expect(api.createFolder("ws", "n", null)).rejects.toMatchObject({ status: 503 });
		expect(calls).toHaveLength(1);
	});
	it("createShare 429 is retried", async () => {
		vi.useFakeTimers();
		let n = 0;
		const { api, calls } = mk(() => (n++ === 0 ? { status: 429, json: { ok: false, error: "slow" }, headers: { "retry-after": "1" } } : { status: 201, json: { ok: true, link: { id: "L", url: "u", expires_at: null } } }));
		const p = api.createShare("file", "f", {});
		await vi.advanceTimersByTimeAsync(1100);
		await expect(p).resolves.toMatchObject({ id: "L" });
		expect(calls).toHaveLength(2);
		vi.useRealTimers();
	});
	it("revokeShare 409 (already revoked) resolves", async () => {
		const { api } = mk(() => ({ status: 409, json: { ok: false, error: "already_revoked" } }));
		await expect(api.revokeShare("L")).resolves.toBeUndefined();
	});
	it("snapshot stops on a repeated cursor and marks truncated", async () => {
		const { api, calls } = mk(() => ({ json: { ok: true, files: [file("a")], folders: [], hasMore: true, nextCursor: "same" } }));
		const r = await api.snapshot("ws", null, {});
		expect(r.truncated).toBe(true);
		expect(calls).toHaveLength(2);
	});
	it("me exposes planId", async () => {
		const { api } = mk(() => ({ json: { ok: true, user: { id: "u", email: "e", name: "N", plan: { id: "pro", name: "Pro" } } } }));
		expect(await api.me()).toMatchObject({ plan: "Pro", planId: "pro" });
	});
});

describe("upload / download via SDK", () => {
	it("upload 409 version_conflict → ApiError.currentVersion", async () => {
		const { api, calls } = mk((c) => {
			if (c.url.includes("/api/upload/")) return { status: 409, json: { ok: false, error: "version_conflict", current_version: 4 } };
			return { json: {} };
		});
		const err = await api.upload({ workspaceId: "ws", folderId: "f", fileName: "a.md", body: new TextEncoder().encode("hi").buffer, fileId: "x", expectedVersion: 3 }).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.status).toBe(409);
		expect(err.code).toBe("version_conflict");
		expect(err.currentVersion).toBe(4);
		expect(calls.length).toBe(1);
		expect(JSON.stringify(calls[0].body ?? "") + calls[0].url).toContain("3");
	});
	it("a 429 on the bytes PUT retries that PUT on the same session, not a fresh init", async () => {
		vi.useFakeTimers();
		try {
			let puts = 0;
			const { api, calls } = mk((c) => {
				const u = new URL(c.url);
				if (u.pathname === "/api/upload/init") return { status: 201, json: { ok: true, session_id: "s1", resumable: null } };
				if (u.pathname === "/api/upload/s1" && c.method === "PUT") {
					puts++;
					if (puts <= 8) return { status: 429, json: { ok: false, error: "This API key has exceeded its requests-per-minute limit" }, headers: { "Retry-After": "2" } };
					return { status: 201, json: { ok: true, file: { id: "F1", name: "a.md", version: 1 } } };
				}
				return { status: 404, json: { ok: false, error: "nope" } };
			});
			const p = api.upload({ workspaceId: "ws", folderId: "f", fileName: "a.md", body: new TextEncoder().encode("hi").buffer });
			await vi.advanceTimersByTimeAsync(60_000);
			await expect(p).resolves.toEqual({ fileId: "F1", version: 1 });
			expect(calls.filter((c) => new URL(c.url).pathname === "/api/upload/init")).toHaveLength(1);
			expect(puts).toBe(9);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("folder picker and account card calls", () => {
	it("childFolders lists direct children of a folder", async () => {
		const { api, calls } = mk(() => ({ json: { ok: true, folders: [{ id: "c", name: "Notes", parent_id: "p", file_count: 2, has_children: 1 }, { id: "d", name: "Empty", parent_id: "p", has_children: 0 }] } }));
		const r = await api.childFolders("ws 1", "p");
		expect(r).toEqual([{ id: "c", name: "Notes", hasChildren: true }, { id: "d", name: "Empty", hasChildren: false }]);
		const u = new URL(calls[0].url);
		expect(u.pathname).toBe("/api/folders/children");
		expect(u.searchParams.get("workspace_id")).toBe("ws 1");
		expect(u.searchParams.get("parent_id")).toBe("p");
	});
	it("childFolders at the workspace root sends no parent_id", async () => {
		const { api, calls } = mk(() => ({ json: { ok: true, folders: [] } }));
		expect(await api.childFolders("ws", null)).toEqual([]);
		expect(new URL(calls[0].url).searchParams.has("parent_id")).toBe(false);
	});
	it("workspaces carries storage used/total when the server sends it", async () => {
		const { api } = mk(() => ({ json: { workspaces: [{ id: "a", name: "A", storage: { used: 5, total: 100, free: 95 } }, { id: "b", name: "B" }] } }));
		expect(await api.workspaces()).toEqual([{ id: "a", name: "A", storage: { used: 5, total: 100 } }, { id: "b", name: "B" }]);
	});
});

describe("offloading calls", () => {
	it("moveFile sends a name only when renaming in the same call", async () => {
		const { api, calls } = mk(() => ({ json: { ok: true } }));
		await api.moveFile("f1", "d1");
		await api.moveFile("f1", "d2", "a (2).png");
		expect(JSON.parse(calls[0].body)).toEqual({ folder_id: "d1" });
		expect(JSON.parse(calls[1].body)).toEqual({ folder_id: "d2", name: "a (2).png" });
		expect(new URL(calls[1].url).pathname).toBe("/api/files/f1/move");
	});
	it("fileInfo reads GET /api/files/:id", async () => {
		const { api, calls } = mk(() => ({ json: { ok: true, file: { id: "f1", name: "a.png", current_version: 4, size_bytes: 9, content_hash: "h", folder_id: "d" } } }));
		expect(await api.fileInfo("f1")).toEqual({ id: "f1", name: "a.png", version: 4, size: 9, hash: "h", folderId: "d" });
		expect(calls[0].method).toBe("GET");
		expect(new URL(calls[0].url).pathname).toBe("/api/files/f1");
	});
	it("downloadUrl passes ttl", async () => {
		const { api, calls } = mk(() => ({ json: { url: "https://r2/x", size: 1 } }));
		expect(await api.downloadUrl("f1", 900)).toBe("https://r2/x");
		const u = new URL(calls[0].url);
		expect(u.pathname).toBe("/api/files/f1/download-url");
		expect(u.searchParams.get("ttl")).toBe("900");
	});
});

describe("upload pacing", () => {
	it("sends one multipart part at a time", async () => {
		const { api } = mk(() => ({ status: 500 }));
		const client = (api as unknown as { uploadClient(): { upload: { file: (p: unknown) => Promise<unknown> } } }).uploadClient();
		const spy = vi.spyOn(client.upload, "file").mockResolvedValue({ file: { id: "f1", version: 1 } } as never);
		await api.upload({ workspaceId: "ws", folderId: "f", fileName: "a.md", body: new ArrayBuffer(1) });
		expect(spy.mock.calls[0][0]).toMatchObject({ concurrency: 1 });
	});
});
