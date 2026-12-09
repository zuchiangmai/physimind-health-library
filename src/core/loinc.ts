/**
 * Pinned LOINC extract (third_party/loinc/loinc.json): only the codes we use, each with
 * its LONG_COMMON_NAME and STATUS from the LOINC Table Core of the pinned release.
 * LOINC licence §10.3: extracted information always travels with the code AND a LOINC
 * display name; §10.1: the notice in third_party/loinc/NOTICE.
 */
export const LOINC_PATH = "third_party/loinc/loinc.json";

export interface LoincEntry {
  code: string;
  name: string;
  status: string;
}

export interface LoincExtract {
  version: string;
  codes: LoincEntry[];
}

export function parseLoincExtract(text: string): LoincExtract {
  const data = JSON.parse(text) as LoincExtract;
  if (typeof data.version !== "string" || !/^\d+\.\d+$/.test(data.version) || !Array.isArray(data.codes)) throw new Error("bad LOINC extract");
  for (const c of data.codes) {
    if (typeof c.code !== "string" || typeof c.name !== "string" || !c.name || typeof c.status !== "string") throw new Error(`bad LOINC row ${JSON.stringify(c).slice(0, 80)}`);
  }
  return data;
}

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, commas and newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Add codes from LoincTableCore.csv. Refuses codes that carry third-party content
 * (EXTERNAL_COPYRIGHT_NOTICE) and deprecated codes.
 */
export function addLoincCodes(extract: LoincExtract, codes: string[], csvText: string): LoincExtract {
  const rows = parseCsv(csvText.replace(/^﻿/, ""));
  const header = rows[0] ?? [];
  const col = (n: string) => {
    const i = header.indexOf(n);
    if (i < 0) throw new Error(`LOINC table has no ${n} column`);
    return i;
  };
  const iNum = col("LOINC_NUM");
  const iName = col("LONG_COMMON_NAME");
  const iExt = col("EXTERNAL_COPYRIGHT_NOTICE");
  const iStatus = col("STATUS");
  const byCode = new Map(rows.slice(1).map((r) => [r[iNum], r]));
  const out = new Map(extract.codes.map((c) => [c.code, c]));
  for (const code of codes) {
    const r = byCode.get(code);
    if (!r) throw new Error(`LOINC code ${code} not found`);
    if ((r[iExt] ?? "").trim()) throw new Error(`LOINC code ${code} carries third-party content (EXTERNAL_COPYRIGHT_NOTICE); not allowed`);
    if (r[iStatus] === "DEPRECATED") throw new Error(`LOINC code ${code} is deprecated`);
    out.set(code, { code, name: r[iName]!, status: r[iStatus]! });
  }
  return { version: extract.version, codes: [...out.values()].sort((a, b) => a.code.localeCompare(b.code)) };
}
