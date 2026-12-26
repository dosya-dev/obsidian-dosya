import { ApiError } from "../api/errors";
import type { SyncApi } from "./exec-context";
import { baseName, parentOf } from "./exec-context";
import { delRec, setRec } from "./records";
import type { StateStore } from "./state";
import type { VaultPath } from "./types";

/** Vault folder path → dosya folder id, creating missing folders (each at most once) on demand. */
export class RemoteFolders {
	private pending = new Map<VaultPath, Promise<string>>();

	constructor(
		private readonly api: SyncApi,
		private readonly workspaceId: string,
		private readonly state: StateStore,
		/** Root is "". */
		readonly ids: Map<VaultPath, string>,
	) {}

	ensure(dir: VaultPath): Promise<string> {
		const have = this.ids.get(dir);
		if (have !== undefined) return Promise.resolve(have);
		if (dir === "") return Promise.reject(new Error("The vault folder on dosya is unknown"));
		const inFlight = this.pending.get(dir);
		if (inFlight) return inFlight;
		const p = (async () => {
			const parentId = await this.ensure(parentOf(dir));
			const name = baseName(dir);
			let id: string;
			try {
				id = await this.api.createFolder(this.workspaceId, name, parentId);
			} catch (e) {
				// A 409 means another client created it at the same moment: find-or-create again, once.
				if (!(e instanceof ApiError) || e.status !== 409) throw e;
				id = await this.api.createFolder(this.workspaceId, name, parentId);
			}
			this.ids.set(dir, id);
			this.state.update((s) => setRec(s.remoteFolders, id, { id, name, parent_id: parentId }));
			return id;
		})();
		this.pending.set(dir, p);
		p.then(
			() => this.pending.delete(dir),
			() => this.pending.delete(dir),
		);
		return p;
	}

	/** Forget a folder that was removed on dosya. */
	forget(dir: VaultPath, id: string): void {
		this.ids.delete(dir);
		this.state.update((s) => delRec(s.remoteFolders, id));
	}
}
