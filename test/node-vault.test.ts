import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeVault } from "./node-vault";

const NFD_DIR = "Çalışma".normalize("NFD");
const NFD_FILE = "Ünite Öğrenme.md".normalize("NFD");
const nfc = (s: string) => s.normalize("NFC");
const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
/** Every path argument the spy saw, relative to the vault root. */
const relArgs = (spy: { mock: { calls: unknown[][] } }, root: string) =>
	spy.mock.calls.flatMap((c) => c.filter((x): x is string => typeof x === "string" && x.startsWith(root)).map((x) => path.relative(root, x)));

describe("NodeVault with names stored on disk as NFD", () => {
	let root: string;
	let v: NodeVault;
	beforeEach(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "dosya-nfd-"));
		// Written with fs directly, as another app (or a Linux disk) would hold them.
		await fs.mkdir(path.join(root, NFD_DIR));
		await fs.writeFile(path.join(root, NFD_DIR, NFD_FILE), "hello");
		v = new NodeVault(root);
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		await fs.rm(root, { recursive: true, force: true });
	});

	it("lists the NFC path", async () => {
		expect((await v.list()).map((f) => f.path)).toEqual([`${nfc(NFD_DIR)}/${nfc(NFD_FILE)}`]);
	});

	it("read and write of the NFC path go to the NFD name on disk", async () => {
		await v.list();
		const p = `${nfc(NFD_DIR)}/${nfc(NFD_FILE)}`;
		const read = vi.spyOn(fs, "readFile");
		expect(new TextDecoder().decode(await v.read(p))).toBe("hello");
		expect(relArgs(read, root)).toEqual([`${NFD_DIR}/${NFD_FILE}`]);
		const write = vi.spyOn(fs, "writeFile");
		await v.write(p, buf("edited"));
		expect(relArgs(write, root)).toEqual([`${NFD_DIR}/${NFD_FILE}`]);
		// Still one file, under its original on-disk name.
		expect(await fs.readdir(path.join(root, NFD_DIR))).toEqual([NFD_FILE]);
		expect(await fs.readFile(path.join(root, NFD_DIR, NFD_FILE), "utf8")).toBe("edited");
	});

	it("a new file in an NFD folder keeps the folder's name and gets an NFC name of its own", async () => {
		await v.list();
		const write = vi.spyOn(fs, "writeFile");
		await v.write(`${nfc(NFD_DIR)}/${nfc("Yeni Ödev.md")}`, buf("new"));
		expect(relArgs(write, root)).toEqual([`${NFD_DIR}/${nfc("Yeni Ödev.md")}`]);
		expect(new TextDecoder().decode(await v.read(`${nfc(NFD_DIR)}/${nfc("Yeni Ödev.md")}`))).toBe("new");
	});

	it("rename moves the NFD source; the renamed file is then reached by its new path", async () => {
		await v.list();
		const rename = vi.spyOn(fs, "rename");
		await v.rename(`${nfc(NFD_DIR)}/${nfc(NFD_FILE)}`, `${nfc(NFD_DIR)}/Renamed.md`);
		expect(relArgs(rename, root)).toEqual([`${NFD_DIR}/${NFD_FILE}`, `${NFD_DIR}/Renamed.md`]);
		expect(new TextDecoder().decode(await v.read(`${nfc(NFD_DIR)}/Renamed.md`))).toBe("hello");
		expect((await v.list()).map((f) => f.path)).toEqual([`${nfc(NFD_DIR)}/Renamed.md`]);
	});

	it("renaming the NFD folder carries the files inside it", async () => {
		await v.list();
		const rename = vi.spyOn(fs, "rename");
		await v.rename(nfc(NFD_DIR), "Work");
		expect(relArgs(rename, root)).toEqual([NFD_DIR, "Work"]);
		expect(new TextDecoder().decode(await v.read(`Work/${nfc(NFD_FILE)}`))).toBe("hello");
	});

	it("trash and rmdir use the NFD names", async () => {
		await v.list();
		const rename = vi.spyOn(fs, "rename");
		await v.trash(`${nfc(NFD_DIR)}/${nfc(NFD_FILE)}`);
		expect(relArgs(rename, root)[0]).toBe(`${NFD_DIR}/${NFD_FILE}`);
		const rmdir = vi.spyOn(fs, "rmdir");
		await v.rmdir(nfc(NFD_DIR));
		expect(relArgs(rmdir, root)).toEqual([NFD_DIR]);
		expect(await fs.readdir(root)).toEqual([".trash"]);
	});
});
