// Records loaded from the state file are untrusted plain objects: a vault can hold files
// named "constructor" or "__proto__". Read only own properties and write with
// defineProperty, so no key ever reaches (or replaces) Object.prototype.

const own = (rec: object, key: string): boolean => Object.prototype.hasOwnProperty.call(rec, key);

export function getRec<V>(rec: Record<string, V>, key: string): V | undefined {
	return own(rec, key) ? rec[key] : undefined;
}

export function setRec<V>(rec: Record<string, V>, key: string, value: V): void {
	Object.defineProperty(rec, key, { value, writable: true, enumerable: true, configurable: true });
}

export function delRec<V>(rec: Record<string, V>, key: string): void {
	if (own(rec, key)) delete rec[key];
}

export function recordToMap<V>(rec: Record<string, V>): Map<string, V> {
	const out = new Map<string, V>();
	for (const k of Object.keys(rec)) out.set(k, rec[k]);
	return out;
}

/** A plain object with own properties for every entry (Object.fromEntries defines, never assigns). */
export function mapToRecord<V>(m: Map<string, V>): Record<string, V> {
	return Object.fromEntries(m) as Record<string, V>;
}
