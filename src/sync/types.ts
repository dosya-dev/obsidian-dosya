export type VaultPath = string; // vault-relative, "/" separators, NFC, no leading "/"

export interface BaseEntry {
	path: VaultPath;
	fileId: string;
	version: number;
	hash: string | null;
	size: number;
	localMtime: number;
}

export interface LocalEntry {
	path: VaultPath;
	size: number;
	mtime: number;
	hash?: string;
}

export interface RemoteEntry {
	path: VaultPath;
	fileId: string;
	version: number;
	size: number;
	hash: string | null;
	updatedAt: number;
}

export type Action =
	| { kind: "upload"; path: VaultPath; fileId: string | null; expectedVersion: number | null }
	| { kind: "download"; path: VaultPath; fileId: string; version: number }
	| { kind: "deleteRemote"; path: VaultPath; fileId: string }
	| { kind: "trashLocal"; path: VaultPath }
	| { kind: "conflict"; path: VaultPath; fileId: string; remoteVersion: number }
	| { kind: "renameRemote"; from: VaultPath; to: VaultPath; fileId: string }
	| { kind: "renameLocal"; from: VaultPath; to: VaultPath }
	| { kind: "linkBase"; path: VaultPath; fileId: string; version: number; hash: string | null; size: number }
	| { kind: "dropBase"; path: VaultPath }
	| { kind: "skip"; path: VaultPath; reason: "case-clash" | "invalid-name" | "excluded" };

export interface PlanInput {
	local: Map<VaultPath, LocalEntry>;
	remote: Map<VaultPath, RemoteEntry>;
	base: Map<VaultPath, BaseEntry>;
	firstSync: boolean;
	remoteTruncated: boolean;
	localRenames: { from: VaultPath; to: VaultPath }[];
	/**
	 * Paths the remote listing could not show (a name a device cannot store, a duplicate) or
	 * whose based file id now sits at such a path: unknown, not deleted. Never trashed, dropped
	 * or deleted; a local edit still uploads against the base version.
	 */
	held?: Set<VaultPath>;
}

export interface PlanResult {
	actions: Action[];
	deleteCount: number;
	needsDeleteConfirmation: boolean;
}
