import type { App } from "obsidian";
import { ask } from "./confirm-modal";
import { t } from "../i18n";

/**
 * Asked before a sync that would delete many files (the engine decides when). Continue lets the
 * deletes run; Skip deletes (or closing the dialog) syncs everything else and deletes nothing.
 */
export function confirmDeletes(app: App, count: number): Promise<boolean> {
	return ask(app, { title: t("deleteTitle"), body: t("deleteBody", { count }), ok: t("deleteContinue"), cancel: t("deleteSkip"), warning: true });
}
