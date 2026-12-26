import { Modal, Setting, type App } from "obsidian";
import { t } from "../i18n";

/** A two-button question; resolves true only for the OK button (closing it is a no). */
export class ChoiceModal extends Modal {
	private answered = false;

	constructor(
		app: App,
		private readonly opts: { title: string; body: string; ok: string; cancel: string; warning?: boolean },
		private readonly resolve: (yes: boolean) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.opts.title);
		this.contentEl.createEl("p", { text: this.opts.body });
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(this.opts.cancel).onClick(() => this.answer(false)))
			.addButton((b) => {
				b.setButtonText(this.opts.ok).onClick(() => this.answer(true));
				if (this.opts.warning) b.setWarning();
				else b.setCta();
			});
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.answered) this.resolve(false);
	}

	private answer(yes: boolean): void {
		this.answered = true;
		this.resolve(yes);
		this.close();
	}
}

export function ask(app: App, opts: { title?: string; body: string; ok: string; cancel?: string; warning?: boolean }): Promise<boolean> {
	return new Promise((resolve) => {
		new ChoiceModal(app, { title: opts.title ?? t("confirmTitle"), body: opts.body, ok: opts.ok, cancel: opts.cancel ?? t("confirmCancel"), warning: opts.warning }, resolve).open();
	});
}
