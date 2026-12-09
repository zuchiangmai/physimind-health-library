/**
 * Pinned WHO ICD-11 extract (third_party/icd11/icd11.json). Rows are copied
 * verbatim from WHO's Simple Tabulation files; we never edit a WHO title.
 */
export interface IcdEntry {
  code: string;
  chapter: string;
  /** WHO linearization URI, verbatim (http://id.who.int/icd/release/11/mms/<id>). */
  uri: string;
  who: { en: string; zh: string };
}

export interface IcdChapter {
  id: string;
  uri: string;
  who: { en: string; zh: string };
}

export interface IcdExtract {
  release: string;
  chapters: IcdChapter[];
  codes: IcdEntry[];
}

export const ICD_PATH = "third_party/icd11/icd11.json";
export const ICD_NOTICE_PATH = "third_party/icd11/NOTICE";
export const LOINC_NOTICE_PATH = "third_party/loinc/NOTICE";

/** Chapters public topics may use (owner decision: 01–22). */
export function chapterAllowed(chapter: string): boolean {
  return /^(0[1-9]|1[0-9]|2[0-2])$/.test(chapter);
}

const URI = /^http:\/\/id\.who\.int\/icd\/release\/11\/mms\/(\d+)$/;

export function browserLink(release: string, uri: string, lang: "en" | "zh"): string {
  const m = URI.exec(uri);
  if (!m) throw new Error(`not a WHO MMS URI: ${uri}`);
  return `https://icd.who.int/browse/${release}/mms/${lang}#${m[1]}`;
}

export function parseExtract(text: string): IcdExtract {
  const data = JSON.parse(text) as IcdExtract;
  if (!/^\d{4}-\d{2}$/.test(data.release)) throw new Error("bad release");
  for (const row of [...data.chapters, ...data.codes]) {
    if (!URI.test(row.uri) || typeof row.who?.en !== "string" || typeof row.who?.zh !== "string") {
      throw new Error(`bad extract row ${JSON.stringify(row).slice(0, 80)}`);
    }
  }
  return data;
}

// ---- Simple Tabulation parsing (used by `phl icd11 add`) ----

interface TabRow {
  uri: string;
  code: string;
  title: string;
  titleEn: string;
  kind: string;
  chapter: string;
}

function unquote(s: string): string {
  let t = s;
  if (t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1).replace(/""/g, '"');
  // The tabulation prefixes titles with "- " per depth level; that is layout, not title text.
  return t.replace(/^(- )+/, "");
}

export function parseTabulation(text: string): TabRow[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const header = lines[0]!.split("\t");
  const col = (name: string) => header.indexOf(name);
  const iUri = col("Linearization URI");
  const iCode = col("Code");
  const iTitle = col("Title");
  const iTitleEn = col("TitleEN");
  const iKind = col("ClassKind");
  const iChapter = col("ChapterNo");
  if ([iUri, iCode, iTitle, iKind, iChapter].some((i) => i < 0)) throw new Error("unexpected tabulation header");
  const rows: TabRow[] = [];
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const f = line.split("\t");
    rows.push({
      uri: f[iUri] ?? "",
      code: f[iCode] ?? "",
      title: unquote(f[iTitle] ?? ""),
      titleEn: unquote(f[iTitleEn >= 0 ? iTitleEn : iTitle] ?? ""),
      kind: f[iKind] ?? "",
      chapter: f[iChapter] ?? "",
    });
  }
  return rows;
}

/** Add codes (and their chapters) to an extract from the en and zh tabulation files. */
export function addCodes(extract: IcdExtract, codes: string[], en: TabRow[], zh: TabRow[]): IcdExtract {
  const zhByUri = new Map(zh.map((r) => [r.uri, r]));
  const chapters = new Map(extract.chapters.map((c) => [c.id, c]));
  const entries = new Map(extract.codes.map((c) => [c.code, c]));
  const zhOf = (r: TabRow): string => {
    const z = zhByUri.get(r.uri);
    if (!z || z.titleEn !== r.title) throw new Error(`no matching zh row for ${r.uri}`);
    return z.title;
  };
  for (const code of codes) {
    const row = en.find((r) => r.code === code);
    if (!row) throw new Error(`code ${code} not found in the tabulation`);
    entries.set(code, { code, chapter: row.chapter, uri: row.uri, who: { en: row.title, zh: zhOf(row) } });
    if (!chapters.has(row.chapter)) {
      const ch = en.find((r) => r.kind === "chapter" && r.chapter === row.chapter);
      if (!ch) throw new Error(`chapter ${row.chapter} not found`);
      chapters.set(row.chapter, { id: row.chapter, uri: ch.uri, who: { en: ch.title, zh: zhOf(ch) } });
    }
  }
  return {
    release: extract.release,
    chapters: [...chapters.values()].sort((a, b) => a.id.localeCompare(b.id)),
    codes: [...entries.values()].sort((a, b) => a.code.localeCompare(b.code)),
  };
}
