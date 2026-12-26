import { Modal, Setting, type App } from "obsidian";
import type { FolderChild } from "../api/types";
import { t } from "../i18n";

export type PickedFolder = { id: string; path: string };
type Crumb = { id: string; name: string };

/**
 * Browses a workspace's folders one level at a time (GET /api/folders/children) and resolves
 * the folder chosen, or null when closed. The workspace root itself cannot be the vault folder.
 */
export class FolderPickerModal extends Modal {
	private trail: Crumb[] = [];
	private picked = false;
	private loadSeq = 0;

	constructor(
		app: App,
		private readonly list: (parentId: string | null) => Promise<FolderChild[]>,
		private readonly resolve: (f: PickedFolder | null) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(t("pickerTitle"));
		void this.show();
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.picked) this.resolve(null);
	}

	private path(): string {
		return this.trail.map((c) => c.name).join("/");
	}

	private async show(): Promise<void> {
		const seq = ++this.loadSeq;
		const el = this.contentEl;
		el.empty();
		el.addClass("dosya-picker");
		el.createEl("p", { cls: "dosya-picker-path", text: this.trail.length ? this.path() : t("pickerRoot") });

		const actions = new Setting(el);
		if (this.trail.length) {
			actions.addButton((b) => b.setButtonText(t("pickerUp")).onClick(() => {
				this.trail.pop();
				void this.show();
			}));
			actions.addButton((b) => b.setButtonText(t("pickerChoose")).setCta().onClick(() => {
				const cur = this.trail[this.trail.length - 1];
				this.picked = true;
				this.resolve({ id: cur.id, path: this.path() });
				this.close();
			}));
		}

		const body = el.createDiv({ cls: "dosya-picker-list" });
		body.createEl("p", { text: t("pickerLoading"), cls: "dosya-muted" });
		let rows: FolderChild[];
		try {
			const parent = this.trail.length ? this.trail[this.trail.length - 1].id : null;
			rows = await this.list(parent);
		} catch {
			if (seq !== this.loadSeq) return;
			body.empty();
			body.createEl("p", { text: t("pickerFailed"), cls: "dosya-error" });
			return;
		}
		if (seq !== this.loadSeq) return;
		body.empty();
		if (rows.length === 0) {
			body.createEl("p", { text: t("pickerEmpty"), cls: "dosya-muted" });
			return;
		}
		const ul = body.createEl("ul");
		for (const f of [...rows].sort((a, b) => a.name.localeCompare(b.name))) {
			const a = ul.createEl("li").createEl("a", { text: f.hasChildren ? `${f.name} ›` : f.name, href: "#" });
			a.addEventListener("click", (ev) => {
				ev.preventDefault();
				this.trail.push({ id: f.id, name: f.name });
				void this.show();
			});
		}
	}
}

export function pickFolder(app: App, list: (parentId: string | null) => Promise<FolderChild[]>): Promise<PickedFolder | null> {
	return new Promise((resolve) => new FolderPickerModal(app, list, resolve).open());
}
