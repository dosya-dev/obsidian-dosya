import { Platform } from "obsidian";

export interface DosyaSettings {
	apiKey: string;
	baseUrl: string;
	workspaceId: string | null;
	rootFolderId: string | null;
	/** The vault folder's path on dosya, for display ("Obsidian/My vault"). */
	rootFolderPath: string;
	/** Goes into conflict copy names. */
	device: string;
	autoSync: boolean;
	intervalMin: number;
	debounceSec: number;
	syncConfigDir: boolean;
	excludePatterns: string[];
	showStatusBar: boolean;
	offloadEnabled: boolean;
	offloadThresholdMb: number;
	offloadPublic: boolean;
}

type PlatformFlags = Pick<typeof Platform, "isIosApp" | "isAndroidApp" | "isTablet" | "isMacOS" | "isWin">;

/** "iPhone", "iPad", "Android", "Mac", "Windows" or "Linux". */
export function defaultDevice(p: PlatformFlags = Platform): string {
	if (p.isIosApp) return p.isTablet ? "iPad" : "iPhone";
	if (p.isAndroidApp) return "Android";
	if (p.isMacOS) return "Mac";
	if (p.isWin) return "Windows";
	return "Linux";
}

export const DEFAULT_SETTINGS: DosyaSettings = {
	apiKey: "",
	baseUrl: "https://api.dosya.dev",
	workspaceId: null,
	rootFolderId: null,
	rootFolderPath: "",
	device: "",
	autoSync: true,
	intervalMin: 5,
	debounceSec: 10,
	syncConfigDir: false,
	excludePatterns: [],
	showStatusBar: true,
	offloadEnabled: false,
	offloadThresholdMb: 5,
	offloadPublic: false,
};

const clampInt = (v: unknown, min: number, max: number, dflt: number) => {
	if (v === "" || v === null || v === undefined) return dflt;
	const x = typeof v === "number" ? v : Number(v);
	return Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : dflt;
};

/** Minutes between scheduled syncs: 1 to 1440 (a day). Far above that, setInterval's 2^31 ms limit overflows into a hot loop. */
export const INTERVAL_MIN = { min: 1, max: 1440 };
/** Seconds to wait after the last edit: 2 to 600. */
export const DEBOUNCE_SEC = { min: 2, max: 600 };

export const clampInterval = (v: unknown): number => clampInt(v, INTERVAL_MIN.min, INTERVAL_MIN.max, DEFAULT_SETTINGS.intervalMin);
export const clampDebounce = (v: unknown): number => clampInt(v, DEBOUNCE_SEC.min, DEBOUNCE_SEC.max, DEFAULT_SETTINGS.debounceSec);

/** Saved data merged over the defaults, with numbers kept in a sane range. */
export function loadSettings(raw: unknown): DosyaSettings {
	const saved = raw && typeof raw === "object" ? (raw as Partial<DosyaSettings>) : {};
	const s: DosyaSettings = { ...DEFAULT_SETTINGS, ...saved };
	s.intervalMin = clampInterval(s.intervalMin);
	s.debounceSec = clampDebounce(s.debounceSec);
	s.offloadThresholdMb = clampInt(s.offloadThresholdMb, 1, 10_000, DEFAULT_SETTINGS.offloadThresholdMb);
	s.excludePatterns = Array.isArray(s.excludePatterns) ? s.excludePatterns.filter((p) => typeof p === "string") : [];
	if (typeof s.device !== "string" || !s.device.trim()) s.device = defaultDevice();
	return s;
}
