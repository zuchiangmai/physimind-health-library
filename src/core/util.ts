import { createHash } from "node:crypto";

export const FORMAT = 1;
export const LANGS = ["en", "zh-Hans"] as const;
export type Lang = (typeof LANGS)[number];

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Lowercased language tag used in library ids and directory names. */
export function langDir(lang: Lang): string {
  return lang.toLowerCase();
}

export function langFromDir(dir: string): Lang | undefined {
  return LANGS.find((l) => langDir(l) === dir);
}

/**
 * Deterministic JSON. Objects must be constructed with keys in the order the
 * format defines; `undefined` members are dropped. No whitespace, no trailing newline.
 */
export function canonicalJson(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), "utf8");
}

export const HEX64 = /^[0-9a-f]{64}$/;
export const HEX40 = /^[0-9a-f]{40}$/;
export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const PACK_ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
export const TOPIC_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** True if `s` is a real calendar date in YYYY-MM-DD form. */
export function isDate(s: unknown): s is string {
  if (typeof s !== "string" || !DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function isoSeconds(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function dateToIso(date: string): string {
  return `${date}T00:00:00Z`;
}

/** LOINC code with a valid mod-10 check digit, e.g. 14933-6. */
export function isLoinc(code: string): boolean {
  const m = /^([0-9]{1,7})-([0-9])$/.exec(code);
  if (!m) return false;
  const digits = m[1]!.split("").reverse().map(Number);
  let sum = 0;
  digits.forEach((d, i) => {
    if (i % 2 === 0) {
      const x = d * 2;
      sum += x > 9 ? x - 9 : x;
    } else sum += d;
  });
  return (10 - (sum % 10)) % 10 === Number(m[2]);
}
