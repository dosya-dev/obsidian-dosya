// Minimal stubs vitest aliases `obsidian` to. Grow only as tests need it.
export class Plugin {
	app: unknown;
	manifest: unknown;
	constructor(app?: unknown, manifest?: unknown) {
		this.app = app;
		this.manifest = manifest;
	}
	async loadData(): Promise<unknown> {
		return null;
	}
	async saveData(_data: unknown): Promise<void> {}
}
export class Notice {
	constructor(public message: string, public timeout?: number) {}
}
export class TFile {}
export class TFolder {}
export const Platform = { isDesktopApp: false, isMobile: true, isIosApp: false, isAndroidApp: false, isTablet: false, isMacOS: false, isWin: false, isLinux: false };
export function normalizePath(p: string): string {
	return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
}
export async function requestUrl(_req: unknown): Promise<never> {
	throw new Error("requestUrl is not mocked in this test");
}
