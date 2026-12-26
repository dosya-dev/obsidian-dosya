/** 1536 -> "1.5 KB". */
export function formatBytes(b: number): string {
	const units = ["B", "KB", "MB", "GB", "TB", "PB"];
	let i = 0;
	let v = b;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
