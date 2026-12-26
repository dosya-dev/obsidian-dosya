import { describe, expect, it, vi } from "vitest";
import { TFile, type App } from "obsidian";
import { ObsidianVault } from "./obsidian-vault";

function fakeApp(trashOption: unknown, hasConfig = true) {
	const file = new TFile();
	const vault: Record<string, unknown> = {
		adapter: { trashLocal: vi.fn(async () => {}) },
		getAbstractFileByPath: (p: string) => (p === "note.md" ? file : null),
		trash: vi.fn(async () => {}),
	};
	if (hasConfig) vault.getConfig = (k: string) => (k === "trashOption" ? trashOption : undefined);
	const fileManager = { trashFile: vi.fn(async () => {}) };
	return { app: { vault, fileManager } as unknown as App, vault, fileManager, file };
}

describe("ObsidianVault.trash", () => {
	it.each([
		["system", true],
		["local", false],
		["none", false],
		[undefined, false],
		["something-new", false],
	])("trashOption %s → vault.trash(file, %s), never fileManager.trashFile", async (opt, system) => {
		const { app, vault, fileManager, file } = fakeApp(opt);
		await new ObsidianVault(app).trash("note.md");
		expect(vault.trash).toHaveBeenCalledWith(file, system);
		expect(fileManager.trashFile).not.toHaveBeenCalled();
	});

	it("without getConfig uses the local .trash", async () => {
		const { app, vault, file } = fakeApp(undefined, false);
		await new ObsidianVault(app).trash("note.md");
		expect(vault.trash).toHaveBeenCalledWith(file, false);
	});

	it("a path that is not a TFile goes to adapter.trashLocal", async () => {
		const { app, vault } = fakeApp("system");
		await new ObsidianVault(app).trash("Folder");
		expect((vault.adapter as { trashLocal: ReturnType<typeof vi.fn> }).trashLocal).toHaveBeenCalledWith("Folder");
		expect(vault.trash).not.toHaveBeenCalled();
	});
});

describe("ObsidianVault with names stored on disk as NFD", () => {
	const dir = "Çalışma".normalize("NFD");
	const file = `${dir}/${"Ödev.md".normalize("NFD")}`;
	const nfcFile = file.normalize("NFC");
	function nfdApp() {
		const tfile = new TFile();
		const adapter = {
			list: vi.fn(async (d: string) => (d === "" ? { files: [], folders: [dir] } : d === dir ? { files: [file], folders: [] } : { files: [], folders: [] })),
			stat: vi.fn(async () => ({ type: "file", size: 5, mtime: 1 })),
			exists: vi.fn(async (p: string) => p === dir || p === file),
			mkdir: vi.fn(async () => {}),
			readBinary: vi.fn(async () => new ArrayBuffer(5)),
			writeBinary: vi.fn(async () => {}),
			rename: vi.fn(async () => {}),
			rmdir: vi.fn(async () => {}),
			trashLocal: vi.fn(async () => {}),
		};
		const vault = {
			adapter,
			getAbstractFileByPath: vi.fn((p: string) => (p === file ? tfile : null)),
			trash: vi.fn(async () => {}),
			rename: vi.fn(async () => {}),
			getConfig: () => "local",
		};
		const fileManager = { renameFile: vi.fn(async () => {}) };
		return { v: new ObsidianVault({ vault, fileManager } as unknown as App), adapter, vault, fileManager, tfile };
	}

	it("lists NFC paths and reaches the NFD names for read, write, rename, trash and rmdir", async () => {
		const { v, adapter, vault, fileManager, tfile } = nfdApp();
		expect((await v.list()).map((f) => f.path)).toEqual([nfcFile]);
		await v.read(nfcFile);
		expect(adapter.readBinary).toHaveBeenCalledWith(file);
		await v.write(nfcFile, new ArrayBuffer(1));
		expect(adapter.writeBinary).toHaveBeenCalledWith(file, expect.any(ArrayBuffer));
		expect(adapter.mkdir).not.toHaveBeenCalled();
		await v.write(`${dir.normalize("NFC")}/new.md`, new ArrayBuffer(1));
		expect(adapter.writeBinary).toHaveBeenLastCalledWith(`${dir}/new.md`, expect.any(ArrayBuffer));
		await v.trash(nfcFile);
		expect(vault.getAbstractFileByPath).toHaveBeenLastCalledWith(file);
		expect(vault.trash).toHaveBeenCalledWith(tfile, false);
		await v.rmdir(dir.normalize("NFC"));
		expect(adapter.rmdir).toHaveBeenCalledWith(dir, false);
		expect(fileManager.renameFile).not.toHaveBeenCalled();
		expect(vault.rename).not.toHaveBeenCalled();
	});

	it("rename passes the NFD source to vault.rename, never fileManager.renameFile (no link rewriting)", async () => {
		const { v, vault, fileManager, tfile } = nfdApp();
		await v.list();
		await v.rename(nfcFile, `${dir.normalize("NFC")}/Renamed.md`);
		expect(vault.rename).toHaveBeenCalledWith(tfile, `${dir}/Renamed.md`);
		expect(fileManager.renameFile).not.toHaveBeenCalled();
	});

	it("a case-only rename still goes in two steps through vault.rename", async () => {
		const { v, vault, fileManager, tfile } = nfdApp();
		vault.getAbstractFileByPath.mockImplementation(() => tfile);
		await v.list();
		const upper = `${dir.normalize("NFC")}/ÖDEV.md`;
		await v.rename(nfcFile, upper);
		expect(vault.rename).toHaveBeenCalledTimes(2);
		expect((vault.rename.mock.calls[0] as unknown[])[1]).toMatch(/\.dosya-tmp-/);
		expect((vault.rename.mock.calls[1] as unknown[])[1]).toBe(`${dir}/${"ÖDEV.md".normalize("NFC")}`);
		expect(fileManager.renameFile).not.toHaveBeenCalled();
	});
});
