import { ItemView, Notice, type WorkspaceLeaf } from "obsidian";
import type { ShareLinkInfo } from "../api/types";
import { shareErrorMessage } from "../share/share";
import { t } from "../i18n";

export const SHARED_VIEW = "dosya-shared-links";

export interface SharedLinksHost {
	list(): Promise<ShareLinkInfo[]>;
	revoke(id: string): Promise<void>;
}

async function copyOrShow(url: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(url);
		new Notice(t("shareCopied"));
	} catch {
		new Notice(t("shareCreatedNoCopy", { url }), 15_000);
	}
}

export class SharedLinksView extends ItemView {
	constructor(leaf: WorkspaceLeaf, private readonly host: SharedLinksHost) {
		super(leaf);
	}

	getViewType(): string { return SHARED_VIEW; }
	getDisplayText(): string { return t("sharedTitle"); }
	getIcon(): string { return "link"; }

	async onOpen(): Promise<void> {
		await this.refresh();
	}

	async refresh(): Promise<void> {
		this.draw(null, t("sharedLoading"));
		try {
			this.draw(await this.host.list());
		} catch (e) {
			this.draw([], t("sharedFailed", { msg: shareErrorMessage(e) }));
		}
	}

	private draw(links: ShareLinkInfo[] | null, message?: string): void {
		const el = this.contentEl;
		el.empty();
		el.addClass("dosya-shared");
		const head = el.createDiv({ cls: "dosya-view-head" });
		head.createEl("h4", { text: t("sharedTitle") });
		head.createEl("button", { text: t("sharedRefresh") }).addEventListener("click", () => void this.refresh());
		if (message) el.createEl("p", { text: message, cls: "dosya-muted" });
		if (links === null) return;
		if (links.length === 0 && !message) {
			el.createEl("p", { text: t("sharedEmpty"), cls: "dosya-muted" });
			return;
		}
		const list = el.createEl("ul", { cls: "dosya-shared-list" });
		for (const l of links) {
			const li = list.createEl("li");
			const info = li.createDiv({ cls: "dosya-shared-info" });
			info.createDiv({ cls: "dosya-shared-name", text: l.isFolder ? `${l.name} (${t("sharedFolderTag")})` : l.name });
			info.createDiv({ cls: "dosya-muted", text: l.expiresAt === null ? t("sharedNever") : t("sharedExpires", { date: new Date(l.expiresAt * 1000).toLocaleDateString() }) });
			const btns = li.createDiv({ cls: "dosya-shared-buttons" });
			btns.createEl("button", { text: t("sharedCopy") }).addEventListener("click", () => {
				void copyOrShow(l.url);
			});
			btns.createEl("button", { text: t("sharedRevoke"), cls: "mod-warning" }).addEventListener("click", () => {
				void this.host.revoke(l.id).then(() => { new Notice(t("sharedRevoked")); return this.refresh(); }, (e) => new Notice(t("shareFailed", { msg: shareErrorMessage(e) })));
			});
		}
	}
}
