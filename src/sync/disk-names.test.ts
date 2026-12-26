import { describe, expect, it } from "vitest";
import { DiskNames } from "./disk-names";

const D = (s: string) => s.normalize("NFD");

describe("DiskNames", () => {
	it("maps only names that are not NFC, and resolves children through a recorded folder", () => {
		const n = new DiskNames();
		expect(n.record(D("Çay"))).toBe("Çay");
		expect(n.record(`${D("Çay")}/${D("Öğle.md")}`)).toBe("Çay/Öğle.md");
		expect(n.record("plain.md")).toBe("plain.md");
		expect(n.resolve("Çay/Öğle.md")).toBe(`${D("Çay")}/${D("Öğle.md")}`);
		expect(n.resolve("Çay/new.md")).toBe(`${D("Çay")}/new.md`);
		expect(n.resolve("plain.md")).toBe("plain.md");
		expect(n.resolve("other/x.md")).toBe("other/x.md");
	});
	it("moved carries entries under a renamed folder; forget drops a subtree", () => {
		const n = new DiskNames();
		n.record(D("Çay"));
		n.record(`${D("Çay")}/${D("Öğle.md")}`);
		n.moved("Çay", "Tea", "Tea");
		expect(n.resolve("Tea/Öğle.md")).toBe(`Tea/${D("Öğle.md")}`);
		expect(n.resolve("Çay/Öğle.md")).toBe("Çay/Öğle.md");
		n.forget("Tea");
		expect(n.resolve("Tea/Öğle.md")).toBe("Tea/Öğle.md");
	});
});
