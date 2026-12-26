/** Server row shapes returned by GET /api/sync/snapshot. */
export interface SnapshotFile {
	id: string;
	name: string;
	size_bytes: number;
	mime_type?: string | null;
	folder_id: string | null;
	updated_at: number;
	current_version: number;
	/** Only with `hashes=1`: SHA-256 of the current bytes, null until computed. */
	content_hash?: string | null;
	hash_status?: string;
	/** Only with `hashes=1`: no hash yet, one is expected soon. */
	hash_pending?: boolean;
}

export interface SnapshotFolder {
	id: string;
	name: string;
	parent_id: string | null;
	file_count?: number;
}

export interface Me {
	user: { id: string; email: string; name: string };
	/** The effective plan's display name (GET /api/me `user.plan.name`). */
	plan: string | null;
	/** The effective plan's id (`user.plan.id`). */
	planId: string | null;
	/** GET /api/me carries no storage figures today; present only if the server adds them. */
	storage?: { used: number; total: number };
	share_limits?: { max_active_links: number | null; max_expiry_days: number | null };
}

export interface ShareLinkInfo {
	id: string;
	url: string;
	expiresAt: number | null;
	status: string;
	isFolder: boolean;
	targetId: string | null;
	name: string;
	/** Unix seconds the link was made (`shared_at`), when the server sends it. */
	sharedAt?: number;
}

export interface SnapshotResult {
	files: SnapshotFile[];
	folders: SnapshotFolder[];
	deleted?: { files: string[]; folders: string[]; truncated?: boolean };
	/** Locked folders whose subtrees were left out: never read their absence as a deletion. */
	withheldFolderIds: string[];
	truncated: boolean;
	/** Unix seconds from the first page's `Date` header. */
	serverTime: number;
	/** True when the header was missing or unparsable and the device clock was used. */
	serverTimeFromClient?: boolean;
}

export interface WorkspaceInfo {
	id: string;
	name: string;
	/** Bytes used and the total this workspace can use (GET /api/workspaces `storage`). */
	storage?: { used: number; total: number };
}

export interface FolderChild {
	id: string;
	name: string;
	hasChildren: boolean;
}
