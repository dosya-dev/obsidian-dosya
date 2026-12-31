import { Modal, Notice, Setting, type App } from "obsidian";
import type { ExpiryOption } from "../share/share";
import { defaultExpiry, keepExpiry, resolveOnce, expiryDays, expiryOptions, passwordOption, passwordProblem, shareErrorMessage } from "../share/share";
import type { Me } from "../api/types";
import { t } from "../i18n";

export interface ShareModalHost {
	/** The id of what is shared (uploading a note first when it is not on dosya yet). */
	resolveTarget(): Promise<{ kind: "file" | "folder"; id: string }>;
	limits(): Promise<Me["share_limits"] | undefined>;
	create(target: { kind: "file" | "folder"; id: string }, opts: { expiresInDays: number; password?: string }): Promise<{ url: string }>;
}

export class ShareModal extends Modal {
	private options: ExpiryOption[] = expiryOptions(undefined);
	private days: number | null = null;
	private password = "";
	private busy = false;
	/** Resolved once: a retry after a failed create must not upload the note again. */
	private readonly resolveTarget = resolveOnce(() => this.host.resolveTarget());

	constructor(app: App, private readonly title: string, private readonly host: ShareModalHost) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.title);
		this.days = defaultExpiry(this.options);
		this.draw();
		// Plan limits decide which expiry choices are open; the modal works with all open until they arrive.
		void this.host.limits().then((l) => {
			this.options = expiryOptions(l);
			this.days = keepExpiry(this.options, this.days);
			this.draw();
		}, () => {});
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private draw(): void {
		const el = this.contentEl;
		el.empty();
		new Setting(el).setName(t("shareExpiryName")).addDropdown((d) => {
			this.options.forEach((o, i) => {
				d.addOption(String(i), o.note && o.disabled ? `${o.label} (${o.note})` : o.label);
				if (o.disabled) (d.selectEl.options[i] as HTMLOptionElement).disabled = true;
			});
			d.setValue(String(Math.max(0, this.options.findIndex((o) => o.days === this.days))));
			d.onChange((v) => { this.days = this.options[Number(v)]?.days ?? null; });
		});
		new Setting(el).setName(t("sharePasswordName")).setDesc(t("sharePasswordDesc")).addText((t) => {
			t.inputEl.type = "password";
			t.setValue(this.password).onChange((v) => { this.password = v; });
		});
		new Setting(el).addButton((b) => b.setButtonText(this.busy ? t("shareCreating") : t("shareCreate")).setCta().setDisabled(this.busy).onClick(() => void this.submit()));
	}

	private async submit(): Promise<void> {
		const bad = passwordProblem(this.password);
		if (bad) { new Notice(bad); return; }
		this.busy = true;
		this.draw();
		try {
			const target = await this.resolveTarget();
			const { url } = await this.host.create(target, { expiresInDays: expiryDays(this.days), ...passwordOption(this.password) });
			try {
				await navigator.clipboard.writeText(url);
				new Notice(t("shareCopied"));
			} catch {
				new Notice(t("shareCreatedNoCopy", { url }), 15_000);
			}
			this.close();
		} catch (e) {
			new Notice(t("shareFailed", { msg: shareErrorMessage(e) }), 10_000);
			this.busy = false;
			this.draw();
		}
	}
}
