import type { VaultPath } from "./types";

/** NFC, "/" separators, no leading or trailing "/", "." and ".." segments refused. */
export function normalizePath(p: string): VaultPath {
	const parts = p
		.normalize("NFC")
		.replace(/\\/g, "/")
		.split("/")
		.filter((s) => s !== "");
	for (const s of parts) {
		if (s === "." || s === "..") throw new Error(`Invalid path segment "${s}" in "${p}"`);
	}
	return parts.join("/");
}

/** False for names a device cannot store: `/ : ? * " < > | \`, control characters, trailing dot or space. */
export function isStorableName(name: string): boolean {
	if (name === "") return false;
	// eslint-disable-next-line no-control-regex
	if (/[/:?*"<>|\\\u0000-\u001f\u007f]/.test(name)) return false;
	return !/[. ]$/.test(name);
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** `<stem> (conflict <device> YYYY-MM-DD HH-mm)<ext>`, in the local time of `at`. */
export function conflictName(path: VaultPath, device: string, at: Date): VaultPath {
	device = Array.from(device, (c) => (c === "/" || !isStorableName(c === "." || c === " " ? "x" : c) ? "-" : c)).join("").trim() || "device";
	const slash = path.lastIndexOf("/");
	const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
	const name = path.slice(slash + 1);
	const dot = name.lastIndexOf(".");
	const hasExt = dot > 0;
	const stem = hasExt ? name.slice(0, dot) : name;
	const ext = hasExt ? name.slice(dot) : "";
	const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}`;
	return `${dir}${stem} (conflict ${device} ${stamp})${ext}`;
}
