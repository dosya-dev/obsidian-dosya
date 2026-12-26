import type { SyncController } from "../sync/controller";
import { t } from "../i18n";

export type StatusView = { configured: boolean; blocked: boolean };

/** The status bar text for the controller's state. */
export function statusText(c: Pick<SyncController, "state" | "progress" | "conflictCount">, v: StatusView): string {
	if (v.blocked) return t("statusBlocked");
	if (!v.configured) return t("statusNotSetUp");
	switch (c.state) {
		case "syncing":
			return c.progress && c.progress.total > 0 ? t("statusSyncingOf", { done: c.progress.done, total: c.progress.total }) : t("statusSyncing");
		case "offline":
			return t("statusOffline");
		case "conflicts":
			return t("statusConflicts", { count: c.conflictCount });
		case "error":
			return t("statusError");
		default:
			return t("statusSynced");
	}
}

/** Keeps a status bar item in step with the controller; a click opens the log. */
export class StatusBar {
	constructor(
		private readonly el: HTMLElement,
		private readonly controller: SyncController,
		private readonly view: () => StatusView & { visible: boolean },
		onClick: () => void,
	) {
		el.addClass("dosya-status");
		el.setAttribute("aria-label", t("statusTooltip"));
		el.addEventListener("click", onClick);
		this.render();
	}

	render(): void {
		const v = this.view();
		this.el.toggle(v.visible);
		this.el.setText(statusText(this.controller, v));
		this.el.toggleClass("mod-clickable", true);
	}
}
