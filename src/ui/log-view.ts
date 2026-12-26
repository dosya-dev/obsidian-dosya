import { ItemView, type WorkspaceLeaf } from "obsidian";
import type { SyncLog } from "../plugin/sync-log";
import { t, logKindLabel } from "../i18n";

export const LOG_VIEW = "dosya-sync-log";

export class LogView extends ItemView {
	private off: (() => void) | null = null;

	constructor(leaf: WorkspaceLeaf, private readonly log: SyncLog) {
		super(leaf);
	}

	getViewType(): string {
		return LOG_VIEW;
	}
	getDisplayText(): string {
		return t("logTitle");
	}
	getIcon(): string {
		return "list";
	}

	async onOpen(): Promise<void> {
		this.off = this.log.onChange(() => this.render());
		this.render();
	}

	async onClose(): Promise<void> {
		this.off?.();
		this.off = null;
	}

	private render(): void {
		const el = this.contentEl;
		el.empty();
		el.addClass("dosya-log");
		const head = el.createDiv({ cls: "dosya-view-head" });
		head.createEl("h4", { text: t("logTitle") });
		head.createEl("button", { text: t("logClear") }).addEventListener("click", () => this.log.clear());
		const entries = this.log.entries();
		if (entries.length === 0) {
			el.createEl("p", { text: t("logEmpty"), cls: "dosya-muted" });
			return;
		}
		const list = el.createEl("ul", { cls: "dosya-log-list" });
		for (let i = entries.length - 1; i >= 0; i--) {
			const e = entries[i];
			const li = list.createEl("li", { cls: `dosya-log-${e.kind}` });
			li.createSpan({ cls: "dosya-log-time", text: new Date(e.at).toLocaleTimeString() });
			li.createSpan({ cls: "dosya-log-kind", text: logKindLabel(e.kind) });
			if (e.path) li.createSpan({ cls: "dosya-log-path", text: e.path });
			if (e.detail) li.createSpan({ cls: "dosya-log-detail", text: e.detail });
		}
	}
}
