import { ApiError } from "../api/errors";
import { isNetworkError } from "../api/network-error";
import { t } from "../i18n";

/** What to tell the user when checking a key with GET /api/me failed. */
export function keyProblem(e: unknown): string {
	if (isNetworkError(e)) return t("keyOffline");
	if (e instanceof ApiError) {
		if (e.status === 401) return t("keyInvalid");
		if (e.status === 403) {
			// apps/api/src/middleware.ts: a folder-anchored key is refused on REST, and a key whose
			// surfaces leave out "api" is refused with "not permitted to use the api surface".
			if (/anchored at a folder/i.test(e.message)) return t("keyAnchored");
			if (/surface/i.test(e.message)) return t("keyNoApiSurface");
		}
	}
	return t("keyCheckFailed");
}
