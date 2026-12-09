import { Issues } from "./issues.ts";
import { displayProblems } from "./text.ts";
import { isDate, isLoinc, LANGS } from "./util.ts";

export interface Frontmatter {
  title: string;
  author: string;
  updated: string;
  lang: string;
  topics: string[];
  metrics: string[];
  audience: string[];
}

export interface ParsedFile {
  fm?: Frontmatter;
  /** Line number (1-based) of the first body line. */
  bodyStart: number;
  body: string;
}

const KNOWN = new Set(["title", "author", "updated", "lang", "topics", "metrics", "audience"]);
const LISTS = new Set(["topics", "metrics", "audience"]);
const MAX_VALUE = 120;
const MAX_ITEMS = 16;
const MAX_ITEM = 40;

function parseList(v: string): string[] | undefined {
  let s = v.trim();
  if (s.startsWith("[")) {
    if (!s.endsWith("]")) return undefined;
    s = s.slice(1, -1);
  }
  if (s.trim() === "") return [];
  const items = s.split(",").map((x) => x.trim());
  if (items.some((x) => x === "" || /[\[\]]/.test(x))) return undefined;
  return items;
}

function checkDisplay(issues: Issues, path: string, line: number, key: string, value: string, max: number): void {
  for (const p of displayProblems(value, { max })) issues.error("fm.chars", path, `${key} ${p}`, line);
}

/**
 * content-spec.md §4. `today` is the reference date for "not in the future"
 * (the publishing commit's date, so validation is reproducible).
 */
export function parseFrontmatter(
  text: string,
  path: string,
  issues: Issues,
  opts: { lang: string; today: string },
): ParsedFile {
  const lines = text.split("\n");
  if (lines[0] !== "---") {
    issues.error("fm.present", path, "file must start with a '---' frontmatter line", 1);
    return { bodyStart: 1, body: text };
  }
  const end = lines.indexOf("---", 1);
  if (end < 0) {
    issues.error("fm.present", path, "frontmatter block is not closed with '---'", 1);
    return { bodyStart: 1, body: text };
  }
  const values = new Map<string, { value: string; line: number }>();
  let broken = false;
  for (let i = 1; i < end; i++) {
    const line = lines[i]!;
    const ln = i + 1;
    if (line.startsWith("#")) {
      issues.error("fm.present", path, "comments are not allowed in frontmatter", ln);
      broken = true;
      continue;
    }
    const m = /^([a-z0-9_]+):(?: (.*))?$/.exec(line);
    if (!m) {
      issues.error("fm.present", path, "expected 'key: value'", ln);
      broken = true;
      continue;
    }
    const key = m[1]!;
    const value = (m[2] ?? "").trim();
    if (values.has(key)) {
      issues.error("fm.present", path, `duplicate key '${key}'`, ln);
      broken = true;
      continue;
    }
    if (value.length > MAX_VALUE) issues.error("fm.required", path, `${key} is longer than ${MAX_VALUE} characters`, ln);
    if (key === "icd11" || key === "icd10") {
      issues.error("fm.icd", path, "ICD codes belong in library.json topics, not in frontmatter", ln);
    } else if (!KNOWN.has(key)) {
      issues.warn("fm.unknown", path, `unknown frontmatter key '${key}'`, ln);
    }
    values.set(key, { value, line: ln });
  }
  const bodyStart = end + 2;
  const body = lines.slice(end + 1).join("\n");
  if (broken) return { bodyStart, body };

  const get = (k: string) => values.get(k);
  const lists: Record<string, string[]> = { topics: [], metrics: [], audience: [] };
  for (const k of LISTS) {
    const v = get(k);
    if (!v) continue;
    const items = parseList(v.value);
    if (!items) {
      issues.error("fm.required", path, `${k} is not a valid list`, v.line);
      continue;
    }
    if (items.length > MAX_ITEMS) issues.error("fm.required", path, `${k} has more than ${MAX_ITEMS} items`, v.line);
    lists[k] = items;
  }
  let ok = true;
  for (const k of ["title", "author", "updated", "lang", "topics"]) {
    if (!get(k) || get(k)!.value === "") {
      issues.error("fm.required", path, `missing required key '${k}'`);
      ok = false;
    }
  }
  const title = get("title");
  if (title) checkDisplay(issues, path, title.line, "title", title.value, MAX_VALUE);
  const author = get("author");
  if (author && author.value) checkDisplay(issues, path, author.line, "author", author.value, 80);
  const updated = get("updated");
  if (updated && updated.value) {
    if (!isDate(updated.value)) {
      issues.error("fm.required", path, "updated must be a date YYYY-MM-DD", updated.line);
      ok = false;
    } else if (updated.value > opts.today) {
      issues.error("fm.required", path, "updated is in the future", updated.line);
    }
  }
  const lang = get("lang");
  if (lang && lang.value) {
    if (!(LANGS as readonly string[]).includes(lang.value)) {
      issues.error("fm.required", path, `lang must be one of ${LANGS.join(", ")}`, lang.line);
    } else if (lang.value !== opts.lang) {
      issues.error("fm.lang", path, `lang '${lang.value}' does not match the library lang '${opts.lang}'`, lang.line);
    }
  }
  const topicsLine = get("topics")?.line;
  if (get("topics") && lists.topics!.length === 0) {
    issues.error("fm.required", path, "topics must have at least one item", topicsLine);
    ok = false;
  }
  for (const k of ["topics", "audience"]) {
    const line = get(k)?.line;
    for (const item of lists[k]!) {
      checkDisplay(issues, path, line ?? 0, k, item, MAX_ITEM);
    }
  }
  for (const code of lists.metrics!) {
    if (!isLoinc(code)) issues.error("fm.loinc", path, `'${code}' is not a valid LOINC code`, get("metrics")?.line);
  }
  if (!ok) return { bodyStart, body };
  return {
    bodyStart,
    body,
    fm: {
      title: title!.value,
      author: get("author")!.value,
      updated: updated!.value,
      lang: lang!.value,
      topics: lists.topics!,
      metrics: lists.metrics!,
      audience: lists.audience!,
    },
  };
}
