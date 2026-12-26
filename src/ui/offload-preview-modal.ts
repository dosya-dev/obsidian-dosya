import { Modal, Setting, type App } from "obsidian";
import { formatBytes } from "./format";
import { t } from "../i18n";

export interface OffloadPreviewOpts {
	items: { path: string; size: number }[];
	thresholdMb: number;
	/** Runs the batch; `progress` updates the modal. Resolves once every item was tried. */
	run: (progress: (done: number, total: number) => void) => Promise<void>;
}

/** The files a batch would offload, their total size, and a confirm; then progress until done. */
export class OffloadPreviewModal extends Modal {
	private running = false;

	constructor(app: App, private readonly opts: OffloadPreviewOpts) {
		super(app);
	}

	onOpen(): void {
		const { items, thresholdMb } = this.opts;
		this.titleEl.setText(t("offloadPreviewTitle"));
		const c = this.contentEl;
		if (items.length === 0) {
			c.createEl("p", { text: t("offloadPreviewEmpty", { mb: thresholdMb }) });
			new Setting(c).addButton((b) => b.setButtonText(t("offloadPreviewClose")).onClick(() => this.close()));
			return;
		}
		const total = items.reduce((a, f) => a + f.size, 0);
		c.createEl("p", { text: t("offloadPreviewBody", { count: items.length, total: formatBytes(total), mb: thresholdMb }) });
		const list = c.createEl("ul", { cls: "dosya-offload-list" });
		for (const f of items) {
			const li = list.createEl("li");
			li.createSpan({ text: f.path, cls: "dosya-offload-path" });
			li.createSpan({ text: formatBytes(f.size), cls: "dosya-muted" });
		}
		const status = c.createEl("p", { cls: "dosya-muted" });
		new Setting(c)
			.addButton((b) => b.setButtonText(t("confirmCancel")).onClick(() => this.close()))
			.addButton((b) => b.setButtonText(t("offloadPreviewStart")).setCta().onClick(async () => {
				if (this.running) return;
				this.running = true;
				b.setDisabled(true);
				status.setText(t("offloadProgress", { done: 0, total: items.length }));
				try {
					await this.opts.run((done, n) => status.setText(t("offloadProgress", { done, total: n })));
				} finally {
					this.running = false;
					this.close();
				}
			}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
