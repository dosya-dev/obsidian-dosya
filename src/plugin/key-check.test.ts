import { describe, expect, it } from "vitest";
import { ApiError } from "../api/errors";
import { NetworkError } from "../api/network-error";
import { keyProblem } from "./key-check";
import { t } from "../i18n";

describe("keyProblem", () => {
	it("401 → invalid key", () => {
		expect(keyProblem(new ApiError(401, "Invalid API key"))).toBe(t("keyInvalid"));
	});
	it("403 anchored → folder-limited key", () => {
		expect(keyProblem(new ApiError(403, "This API key is anchored at a folder and can only be used over WebDAV or the S3 gateway"))).toBe(t("keyAnchored"));
	});
	it("403 surface → needs API access", () => {
		expect(keyProblem(new ApiError(403, "This API key is not permitted to use the api surface"))).toBe(t("keyNoApiSurface"));
	});
	it("network → offline message", () => {
		expect(keyProblem(new NetworkError(new Error("x")))).toBe(t("keyOffline"));
	});
	it("other errors → generic", () => {
		expect(keyProblem(new ApiError(500, "x"))).toBe(t("keyCheckFailed"));
	});
});
