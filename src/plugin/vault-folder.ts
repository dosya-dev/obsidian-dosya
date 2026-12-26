import type { DosyaApi } from "../api/dosya-api";
import { REMOTE_PARENT_FOLDER } from "../i18n/en";

/**
 * The default vault folder, `Obsidian/<vault name>`, found or created on dosya
 * (POST /api/folders is find-or-create, so running it twice lands on the same folder).
 */
export async function ensureDefaultFolder(api: Pick<DosyaApi, "createFolder">, workspaceId: string, vaultName: string): Promise<{ id: string; path: string }> {
	const parent = REMOTE_PARENT_FOLDER;
	const name = vaultName.trim() || "Vault";
	const parentId = await api.createFolder(workspaceId, parent, null);
	const id = await api.createFolder(workspaceId, name, parentId);
	return { id, path: `${parent}/${name}` };
}
