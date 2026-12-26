import { describe, expect, it } from "vitest";
import { clampDebounce, clampInterval, DEFAULT_SETTINGS, defaultDevice, loadSettings } from "./settings";

const flags = { isIosApp: false, isAndroidApp: false, isTablet: false, isMacOS: false, isWin: false };

describe("settings", () => {
	it("defaults match the plan", () => {
		expect(DEFAULT_SETTINGS).toMatchObject({ baseUrl: "https://api.dosya.dev", intervalMin: 5, debounceSec: 10, autoSync: true, syncConfigDir: false, showStatusBar: true, offloadThresholdMb: 5 });
	});
	it("device name from the platform", () => {
		expect(defaultDevice({ ...flags, isIosApp: true })).toBe("iPhone");
		expect(defaultDevice({ ...flags, isIosApp: true, isTablet: true })).toBe("iPad");
		expect(defaultDevice({ ...flags, isAndroidApp: true })).toBe("Android");
		expect(defaultDevice({ ...flags, isMacOS: true })).toBe("Mac");
		expect(defaultDevice({ ...flags, isWin: true })).toBe("Windows");
		expect(defaultDevice(flags)).toBe("Linux");
	});
	it("loadSettings fills defaults, keeps the user's device and clamps numbers", () => {
		const s = loadSettings({ device: "Studio", intervalMin: 0, debounceSec: "abc", excludePatterns: ["a", 3] });
		expect(s.device).toBe("Studio");
		expect(s.intervalMin).toBe(1);
		expect(s.debounceSec).toBe(10);
		expect(s.excludePatterns).toEqual(["a"]);
		expect(loadSettings(null).device).toBe("Linux");
	});
	it("clamps interval to 1–1440 min and debounce to 2–600 s", () => {
		expect(clampInterval(0)).toBe(1);
		expect(clampInterval("40000")).toBe(1440);
		expect(clampInterval("7.4")).toBe(7);
		expect(clampInterval("x")).toBe(5);
		expect(clampInterval("")).toBe(5);
		expect(clampDebounce(1)).toBe(2);
		expect(clampDebounce(99999)).toBe(600);
		expect(clampDebounce("30")).toBe(30);
		expect(loadSettings({ intervalMin: 1e9, debounceSec: 0 })).toMatchObject({ intervalMin: 1440, debounceSec: 2 });
	});
});
