import { ItemView, TFile, type WorkspaceLeaf } from "obsidian";
import type { ConflictList } from "../plugin/sync-log";
import { t } from "../i18n";

export const CONFLICTS_VIEW = "dosya-sync-conflicts";

export class ConflictsView extends ItemView {
	private off: (() => void) | null = null;

	constructor(leaf: WorkspaceLeaf, private readonly conflicts: ConflictList) {
		super(leaf);
	}

	getViewType(): string {
		return CONFLICTS_VIEW;
	}
	getDisplayText(): string {
		return t("conflictsTitle");
	}
	getIcon(): string {
		return "git-compare";
	}

	async onOpen(): Promise<void> {
		this.off = this.conflicts.onChange(() => this.render());
		this.render();
	}

	async onClose(): Promise<void> {
		this.off?.();
		this.off = null;
	}

	private render(): void {
		const el = this.contentEl;
		el.empty();
		el.addClass("dosya-conflicts");
		const head = el.createDiv({ cls: "dosya-view-head" });
		head.createEl("h4", { text: t("conflictsTitle") });
		head.createEl("button", { text: t("conflictsClear") }).addEventListener("click", () => this.conflicts.clear());
		const paths = this.conflicts.list();
		if (paths.length === 0) {
			el.createEl("p", { text: t("conflictsEmpty"), cls: "dosya-muted" });
			return;
		}
		el.createEl("p", { text: t("conflictsHelp"), cls: "dosya-muted" });
		const list = el.createEl("ul");
		for (const p of paths) {
			const a = list.createEl("li").createEl("a", { text: p, href: "#" });
			a.addEventListener("click", (ev) => {
				ev.preventDefault();
				const f = this.app.vault.getAbstractFileByPath(p);
				if (f instanceof TFile) void this.app.workspace.getLeaf(false).openFile(f);
			});
		}
	}
}
