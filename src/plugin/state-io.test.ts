import { describe, expect, it } from "vitest";
import { makeStateIo, type StateAdapter } from "./state-io";

function fakeAdapter(opts: { renameFailsIfExists?: boolean; failWrite?: boolean } = {}) {
	const files = new Map<string, string>();
	const dirs = new Set<string>();
	const ops: string[] = [];
	const a: StateAdapter = {
		exists: async (p) => files.has(p) || dirs.has(p),
		read: async (p) => { const v = files.get(p); if (v === undefined) throw new Error("ENOENT " + p); return v; },
		write: async (p, d) => { ops.push("write " + p); if (opts.failWrite) throw new Error("disk full"); files.set(p, d); },
		remove: async (p) => { ops.push("remove " + p); files.delete(p); },
		rename: async (f, t) => {
			ops.push(`rename ${f} ${t}`);
			if (opts.renameFailsIfExists !== false && files.has(t)) throw new Error("exists");
			const v = files.get(f)!; files.delete(f); files.set(t, v);
		},
		mkdir: async (p) => { dirs.add(p); },
	};
	return { a, files, ops };
}
const DIR = ".obsidian/plugins/dosya";
const T = `${DIR}/sync-state.json`;

describe("state io", () => {
	it("missing → null", async () => {
		const { a } = fakeAdapter();
		expect(await makeStateIo(a, DIR).read()).toBeNull();
	});
	it("writes tmp then replaces the target", async () => {
		const { a, files, ops } = fakeAdapter();
		const io = makeStateIo(a, DIR);
		await io.write("one");
		await io.write("two");
		expect(files.get(T)).toBe("two");
		expect(files.has(`${T}.tmp`)).toBe(false);
		expect(ops.slice(-3)).toEqual([`write ${T}.tmp`, `remove ${T}`, `rename ${T}.tmp ${T}`]);
		expect(await io.read()).toBe("two");
	});
	it("a failed tmp write leaves the target untouched", async () => {
		const { a, files } = fakeAdapter({ failWrite: true });
		files.set(T, "old");
		await expect(makeStateIo(a, DIR).write("new")).rejects.toThrow("disk full");
		expect(files.get(T)).toBe("old");
	});
	it("target missing but tmp present (killed between remove and rename) → tmp", async () => {
		const { a, files } = fakeAdapter();
		files.set(`${T}.tmp`, "saved");
		expect(await makeStateIo(a, DIR).read()).toBe("saved");
	});
	it("both present → target (tmp may be half written)", async () => {
		const { a, files } = fakeAdapter();
		files.set(T, "good");
		files.set(`${T}.tmp`, "half");
		expect(await makeStateIo(a, DIR).read()).toBe("good");
	});
});
