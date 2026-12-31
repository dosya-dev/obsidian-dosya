import { plan } from "../sync/plan";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/errors";
import type { ShareLinkInfo } from "../api/types";
import type { SyncState } from "../sync/state";
import { t } from "../i18n";
import {
	ensureRemote, recordUploaded, resolveOnce, expiryDays, expiryOptions, findLinkForTarget, folderIdByPath, keepExpiry, linksForVault, passwordProblem, shareErrorMessage,
	type EnsureDeps,
} from "./share";

const FREE = { max_active_links: 5, max_expiry_days: 7 };

function state(): SyncState {
	return {
		v: 1, workspaceId: "ws", rootFolderId: "root", watermark: null, lastFullAt: null,
		base: { "a.md": { path: "a.md", fileId: "f-a", version: 1, hash: null, size: 1, localMtime: 0 } },
		remoteCache: {},
		remoteSkipped: {},
		pendingRenames: [],
		remoteFolders: {
			d1: { id: "d1", name: "Projects", parent_id: "root" },
			d2: { id: "d2", name: "Sub", parent_id: "d1" },
			other: { id: "other", name: "Else", parent_id: "elsewhere" },
		},
	};
}

class Fake {
	uploads: any[] = [];
	folders: { name: string; parent: string | null }[] = [];
	taken = new Set<string>();
	createFolder = async (_ws: string, name: string, parent: string | null) => {
		this.folders.push({ name, parent });
		return `new:${parent ?? "-"}/${name}`;
	};
	upload = async (p: any) => {
		this.uploads.push(p);
		if (this.taken.has(`${p.folderId}|${p.fileName}`)) throw new ApiError(409, "exists");
		return { fileId: `up:${p.fileName}`, version: 1 };
	};
}

function deps(f: Fake, root: boolean): EnsureDeps {
	return { api: f as any, workspaceId: "ws", state: root ? state() : null, rootFolderId: root ? "root" : null, vaultName: "Vault", read: async () => ({ data: new ArrayBuffer(3), mtime: 5 }) };
}

describe("expiryOptions", () => {
	it("free limits disable never and 30 with note", () => {
		const o = expiryOptions(FREE);
		expect(o.map((x) => x.days)).toEqual([null, 1, 7, 30]);
		expect(o.filter((x) => x.disabled).map((x) => x.days)).toEqual([null, 30]);
		expect(o.find((x) => x.days === 30)!.note).toBe("Free plan: links last up to 7 days");
		expect(o.find((x) => x.days === 7)!.disabled).toBe(false);
	});
	it("paid limits disable nothing", () => {
		expect(expiryOptions({ max_active_links: null, max_expiry_days: null }).every((x) => !x.disabled)).toBe(true);
	});
	it("undefined limits disable nothing", () => {
		expect(expiryOptions(undefined).every((x) => !x.disabled && x.note === undefined)).toBe(true);
	});
	it("a choice made before the limits arrive is kept when the plan allows it", () => {
		expect(keepExpiry(expiryOptions(FREE), 1)).toBe(1);
		expect(keepExpiry(expiryOptions({ max_active_links: null, max_expiry_days: null }), null)).toBe(null);
		expect(keepExpiry(expiryOptions(FREE), 30)).toBe(7);
		expect(keepExpiry(expiryOptions(FREE), null)).toBe(7);
	});
	it("never is sent as 0 days", () => {
		expect(expiryDays(null)).toBe(0);
		expect(expiryDays(7)).toBe(7);
	});
});

describe("ensureRemote", () => {
	it("uses base fileId for a synced note", async () => {
		const f = new Fake();
		expect(await ensureRemote("a.md", deps(f, true))).toEqual({ kind: "file", id: "f-a" });
		expect(f.uploads).toHaveLength(0);
	});
	it("uploads an unsynced note into its folder under the vault root, create-only", async () => {
		const f = new Fake();
		const r = await ensureRemote("Projects/Sub/n.md", deps(f, true));
		expect(r).toMatchObject({ kind: "file", id: "up:n.md", uploaded: { version: 1, size: 3, mtime: 5 } });
		expect(f.folders).toEqual([]);
		expect(f.uploads[0]).toMatchObject({ folderId: "d2", fileName: "n.md", expectedVersion: 0 });
	});
	it("creates missing folders under the vault root", async () => {
		const f = new Fake();
		await ensureRemote("Projects/New/n.md", deps(f, true));
		expect(f.folders).toEqual([{ name: "New", parent: "d1" }]);
		expect(f.uploads[0].folderId).toBe("new:d1/New");
	});
	it("a name that exists on dosya under the vault root asks to sync first", async () => {
		const f = new Fake();
		f.taken.add("root|n.md");
		await expect(ensureRemote("n.md", deps(f, true))).rejects.toThrow(t("shareSyncFirstFile"));
	});
	it('uploads unsynced note to "Obsidian/Shared from Vault"', async () => {
		const f = new Fake();
		const r = await ensureRemote("Deep/n.md", deps(f, false));
		expect(r).toEqual({ kind: "file", id: "up:n.md" }); // fallback upload: nothing to record
		expect(f.folders).toEqual([{ name: "Obsidian", parent: null }, { name: "Shared from Vault", parent: "new:-/Obsidian" }]);
		expect(f.uploads[0]).toMatchObject({ fileName: "n.md", expectedVersion: 0, folderId: "new:new:-/Obsidian/Shared from Vault" });
	});
	it("suffixes (2), (3) when the name exists, up to 10 tries", async () => {
		const f = new Fake();
		const dir = "new:new:-/Obsidian/Shared from Vault";
		f.taken.add(`${dir}|n.md`).add(`${dir}|n (2).md`);
		const r = await ensureRemote("n.md", deps(f, false));
		expect(r.id).toBe("up:n (3).md");
		const g = new Fake();
		for (let i = 1; i <= 10; i++) g.taken.add(`${dir}|${i === 1 ? "n.md" : `n (${i}).md`}`);
		await expect(ensureRemote("n.md", deps(g, false))).rejects.toThrow(t("shareNameTaken"));
		expect(g.uploads).toHaveLength(10);
	});
});

describe("folders", () => {
	it("resolves vault folder paths through remoteFolders under the root", () => {
		const s = state();
		expect(folderIdByPath(s, "root", "")).toBe("root");
		expect(folderIdByPath(s, "root", "Projects/Sub")).toBe("d2");
		expect(folderIdByPath(s, "root", "Nope")).toBeNull();
		expect(folderIdByPath(s, "root", "Else")).toBeNull();
	});
});

describe("password and errors", () => {
	it("needs 8 characters when given", () => {
		expect(passwordProblem("")).toBeNull();
		expect(passwordProblem("1234567")).toBe(t("sharePasswordShort"));
		expect(passwordProblem("12345678")).toBeNull();
		expect(passwordProblem("   1234   ")).toBe(t("sharePasswordShort"));
		for (const typed of [" ", " ".repeat(8), "\t", "\u00a0".repeat(8), "\ufeff", `\u200b${" ".repeat(8)}\u200b`]) {
			expect(passwordProblem(typed), JSON.stringify(typed)).toBe(t("sharePasswordShort"));
		}
	});
	it("maps the active-link cap refusal to the server message plus the hint", () => {
		const e = new ApiError(403, "The free plan allows 5 active share links at a time.", { code: "share_free_link_limit" });
		expect(shareErrorMessage(e)).toBe(`The free plan allows 5 active share links at a time. ${t("shareRevokeHint")}`);
		expect(shareErrorMessage(new ApiError(400, "Nope"))).toBe("Nope");
	});
});

const link = (o: Partial<ShareLinkInfo>): ShareLinkInfo => ({ id: "l", url: "u", expiresAt: null, status: "active", isFolder: false, targetId: "f-a", name: "a.md", ...o });

describe("shared links of the vault", () => {
	it("keeps links to synced files and vault folders, drops revoked, newest first", () => {
		const links = [
			link({ id: "old", sharedAt: 10 }),
			link({ id: "new", sharedAt: 30, isFolder: true, targetId: "d2" }),
			link({ id: "foreign", targetId: "zzz", sharedAt: 40 }),
			link({ id: "foreignFolder", isFolder: true, targetId: "other", sharedAt: 41 }),
			link({ id: "rev", status: "revoked", sharedAt: 50 }),
			link({ id: "exp", status: "expired", sharedAt: 51 }),
			link({ id: "rootfolder", isFolder: true, targetId: "root", sharedAt: 20 }),
		];
		expect(linksForVault(links, state(), "root").map((l) => l.id)).toEqual(["new", "rootfolder", "old"]);
	});
	it("finds the newest active link for a target", () => {
		const links = [link({ id: "a", sharedAt: 1 }), link({ id: "b", sharedAt: 9 }), link({ id: "c", sharedAt: 99, status: "revoked" })];
		expect(findLinkForTarget(links, "file", "f-a")?.id).toBe("b");
		expect(findLinkForTarget(links, "folder", "f-a")).toBeUndefined();
	});
});

describe("recording an uploaded note", () => {
	it("is linked by the next plan even while dosya's hash is pending, and its link shows in the list", async () => {
		const f = new Fake();
		const st = state();
		const d = { ...deps(f, true), state: st };
		const r = await ensureRemote("Projects/n.md", d);
		const { mtime, ...u } = r.uploaded!;
		recordUploaded(st, "Projects/n.md", { fileId: r.id, ...u, localMtime: mtime });
		expect(st.base["Projects/n.md"]).toMatchObject({ fileId: "up:n.md", version: 1, size: 3, localMtime: 5 });
		const out = plan({
			local: new Map([["Projects/n.md", { path: "Projects/n.md", size: 3, mtime: 5 }]]),
			remote: new Map([["Projects/n.md", { path: "Projects/n.md", fileId: "up:n.md", version: 1, size: 3, hash: null, updatedAt: 1 }]]),
			base: new Map(Object.entries(st.base)), firstSync: false, remoteTruncated: false, localRenames: [],
		});
		expect(out.actions.filter((a) => a.kind === "conflict" || a.kind === "upload" || a.kind === "download")).toEqual([]);
		expect(linksForVault([link({ targetId: "up:n.md" })], st, "root")).toHaveLength(1);
		expect(findLinkForTarget([link({ targetId: "up:n.md" })], "file", st.base["Projects/n.md"].fileId)).toBeDefined();
	});
});

describe("retrying a failed share", () => {
	it("uploads the note once when createShare fails with the cap and is submitted again", async () => {
		const f = new Fake();
		const resolve = resolveOnce(() => ensureRemote("n.md", deps(f, false)));
		let calls = 0;
		const create = async () => {
			if (++calls === 1) throw new ApiError(403, "cap", { code: "share_free_link_limit" });
		};
		const submit = async () => { const t = await resolve(); await create(); return t; };
		await expect(submit()).rejects.toThrow();
		expect((await submit()).id).toBe("up:n.md");
		expect(f.uploads).toHaveLength(1);
	});
});

describe("an edit during the upload", () => {
  it("records the mtime from before the read, so the next scan sees the change", async () => {
    const f = new Fake();
    const st = state();
    const r = await ensureRemote("Projects/n.md", { ...deps(f, true), state: st }); // read at mtime 5
    const { mtime, ...u } = r.uploaded!;
    recordUploaded(st, "Projects/n.md", { fileId: r.id, ...u, localMtime: mtime });
    expect(st.base["Projects/n.md"].localMtime).toBe(5);
    // The note was edited (same size) after the read: mtime 9, different hash.
    const out = plan({
      local: new Map([["Projects/n.md", { path: "Projects/n.md", size: 3, mtime: 9, hash: "different" }]]),
      remote: new Map([["Projects/n.md", { path: "Projects/n.md", fileId: "up:n.md", version: 1, size: 3, hash: null, updatedAt: 1 }]]),
      base: new Map(Object.entries(st.base)), firstSync: false, remoteTruncated: false, localRenames: [],
    });
    expect(out.actions.filter((a) => "path" in a && a.path === "Projects/n.md").map((a) => a.kind)).toEqual(["upload"]);
  });
});

describe("share password is sent as typed", () => {
	it("keeps spaces around a password; only an empty field means none", async () => {
		const { passwordOption } = await import("./share");
		expect(passwordOption("  secret pass  ")).toEqual({ password: "  secret pass  " });
		// Were the check in front ever left out, the server still refuses this one.
		expect(passwordOption("   ")).toEqual({ password: "   " });
		expect(passwordOption("")).toEqual({});
	});
});
