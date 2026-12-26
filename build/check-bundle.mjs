// npm run check:bundle: the built main.js must have no regex lookbehind (iOS < 16.4).
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { findLookbehinds } from "./lookbehind-free.mjs";

const file = fileURLToPath(new URL("../main.js", import.meta.url));
const found = findLookbehinds(await readFile(file, "utf8"));
if (found.length > 0) {
	console.error(`main.js has ${found.length} regex lookbehind(s): ${found.join(" ")}`);
	process.exit(1);
}
console.log("main.js: no regex lookbehind");
