import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const readme = readFileSync(resolve(root, "README.md"), "utf8");
/** The first README line that starts with `start`: each paragraph and list item is one line. */
const lineStarting = (start: string): string => readme.split("\n").find((l) => l.startsWith(start)) ?? "";
/** The API's trash sweep. Only the monorepo has it; the plugin's own repository does not. */
const purgeTrash = resolve(root, "../api/src/lib/retention/rules.ts");

describe("README", () => {
	it("has the required disclosure word for word", () => {
		expect(readme).toContain("Needs a dosya account (free plan available). Notes and files you sync, share or offload are sent to dosya's servers. Some features need a paid plan.");
	});

	it("says what it reads of the desktop app, and where it connects, truthfully", () => {
		expect(readme).toContain("On a computer, the plugin reads the dosya desktop app's sync settings file, if it finds one, to avoid syncing the same folder twice. It never changes that file.");
		expect(readme).toContain("open its settings");
		expect(readme).not.toMatch(/never work on the same files/);
		expect(readme).not.toMatch(/only to dosya's servers \(`api\.dosya\.dev`\)/);
		expect(readme).toMatch(/file storage links/);
	});

	it("limits the desktop check to the app's sync folders, and names the places it does not check", () => {
		// src/sync/desktop-overlap.ts compares the vault with the folders in the desktop app's
		// sync-config.json only. The Finder location and the Windows drive are not in that file.
		const overlap = lineStarting("On a computer, the plugin checks");
		expect(overlap).toContain("the sync folders you set up in the dosya desktop app");
		expect(overlap).toContain("the dosya.dev location in Finder");
		expect(overlap).toContain("the dosya drive in File Explorer");
		expect(readme).not.toMatch(/checks whether the dosya desktop app already syncs/);
	});

	it("says how long deleted files can be restored from the trash on dosya", () => {
		const trash = lineStarting("- **Deletes go to the trash.**");
		expect(trash).toContain("for 7 days on Free and 30 days on paid plans");
		expect(trash).toContain("we ask first when a sync would delete a lot of files");
		expect(readme).not.toMatch(/nothing is purged/i);
	});

	it.skipIf(!existsSync(purgeTrash))("quotes the same trash retention days the API purges after", () => {
		const src = readFileSync(purgeTrash, "utf8");
		const days = (name: string): number => {
			const m = src.match(new RegExp(String.raw`\b${name}\s*=\s*(\d+)\b`));
			expect(m, `${name} in retention/rules.ts`).not.toBeNull();
			return Number(m![1]);
		};
		expect(lineStarting("- **Deletes go to the trash.**")).toContain(
			`for ${days("TRASH_RETENTION_DAYS_FREE")} days on Free and ${days("TRASH_RETENTION_DAYS_PAID")} days on paid plans`,
		);
	});

	it("install by hand names the files the release uploads, from the repo the sync pushes to", () => {
		const step = lineStarting("If you can't find dosya under **Browse**");
		const release = readFileSync(resolve(root, ".github/workflows/release.yml"), "utf8");
		const uploaded = release.match(/gh release create "\$TAG" ([^\\\n]+)/)?.[1].trim().split(/\s+/) ?? [];
		expect(uploaded.length).toBeGreaterThan(0);
		for (const f of uploaded) expect(step, f).toContain(`\`${f}\``);
		expect(step).toContain("https://github.com/dosya-dev/obsidian-dosya/releases/latest");
		const sync = resolve(root, "../../.github/workflows/sync-public-repos.yml");
		if (existsSync(sync)) {
			const target = readFileSync(sync, "utf8").match(/source-directory: 'apps\/obsidian'[\s\S]*?destination-repository-name: '([^']+)'/)?.[1];
			expect(target).toBe("obsidian-dosya");
		}
	});

	it("tags every dosya.dev link with utm_source=obsidian-plugin", () => {
		const urls = readme.match(/https?:\/\/[^\s)<>"']*dosya\.dev[^\s)<>"']*/g) ?? [];
		expect(urls.length).toBeGreaterThan(0);
		for (const u of urls) expect(u, u).toContain("utm_source=obsidian-plugin");
	});

	it("links the marketing page at /integration/obsidian/ and the in-app key page", () => {
		expect(readme).toContain("https://dosya.dev/integration/obsidian/?utm_source=obsidian-plugin");
		expect(readme).toContain("https://app.dosya.dev/integrations/obsidian?utm_source=obsidian-plugin");
		// dosya.dev marketing integration pages are singular (/integration/); the app and the help center use /integrations/.
		expect(readme).not.toMatch(/https?:\/\/(www\.)?dosya\.dev\/integrations\//);
	});

	it("never names the infrastructure or implies an Obsidian affiliation", () => {
		expect(readme).not.toMatch(/cloudflare/i);
		expect(readme).not.toMatch(/official obsidian/i);
	});

	it("does not advertise public offload links yet", () => {
		expect(readme).not.toMatch(/public (offload|link)/i);
	});

	it("references the screenshots, which are captured during the manual pass", () => {
		for (const f of ["sync.gif", "share.png", "settings.png"]) expect(readme).toContain(`docs/screenshots/${f}`);
		expect(existsSync(resolve(root, "docs/screenshots/README.md"))).toBe(true);
	});

	it("ships a release workflow that publishes exactly the three release files", () => {
		const wf = readFileSync(resolve(root, ".github/workflows/release.yml"), "utf8");
		expect(wf).toContain("main.js manifest.json styles.css");
		expect(wf).toContain("contents: write");
		expect(wf).not.toMatch(/uses: [^@\s]+@(v\d|main|master)\b/);
	});

	it("has a manual test checklist, with the phone checks", () => {
		expect(existsSync(resolve(root, "docs/MANUAL-TEST.md"))).toBe(true);
		const m = readFileSync(resolve(root, "docs/MANUAL-TEST.md"), "utf8");
		for (const want of ["Share a note on Phone", "Offload a 20 MB video on Phone", "300 MB upload on Phone"]) expect(m).toContain(want);
	});
});
