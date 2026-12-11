import { parseFrontmatter, type Frontmatter } from "./frontmatter.ts";
import {
  browserLink,
  chapterAllowed,
  ICD_NOTICE_PATH,
  ICD_PATH,
  LOINC_NOTICE_PATH,
  parseExtract,
  type IcdEntry,
  type IcdExtract,
} from "./icd11.ts";
import { Issues } from "./issues.ts";
import { LOINC_PATH, parseLoincExtract, type LoincEntry, type LoincExtract } from "./loinc.ts";
import { checkMarkdown } from "./markdown.ts";
import { displayProblems } from "./text.ts";
import { normalizeMarkdown } from "./normalize.ts";
import type { History, SourceTree } from "./tree.ts";
import {
  canonicalJson,
  dateToIso,
  FORMAT,
  HEX64,
  isDate,
  isLoinc,
  isoSeconds,
  langDir,
  langFromDir,
  LANGS,
  sha256,
  SLUG,
  TOPIC_ID,
  type Lang,
} from "./util.ts";

export const TOPICS_PATH = "content/public/topics.json";
export const TOMBSTONE_DAYS = 30;
const MAX_FILE = 1024 * 1024;
const BUNDLE_HARD = 32 * 1024 * 1024;
const BUNDLE_TARGET = 16 * 1024 * 1024;
const MAX_LIB_FILES = 2000;
const MAX_TOPICS = 1000;
const MAX_PATH = 200;
const ROLES_EXPERT = ["dietitian", "coach", "advisor"];
const LICENSES_EXPERT = ["CC-BY-4.0", "CC-BY-NC-4.0"];
const CARE_HEADINGS: Record<Lang, { doctor: string; injury: string }> = {
  en: { doctor: "When to see a doctor", injury: "Seek care for an acute injury" },
  "zh-Hans": { doctor: "何时就医", injury: "急性损伤请及时就医" },
};

export interface BuildInput {
  tree: SourceTree;
  /** Present when publishing; absent for validation-only runs. */
  history?: History;
  repoUrl: string;
  /** Reference date for validation-only runs (YYYY-MM-DD). Ignored when history is set. */
  today?: string;
}

export interface PackSummary {
  id: string;
  version: number;
  status: "active" | "withdrawn";
  manifest?: string;
  bundle?: string;
  listed: boolean;
}

export interface BuildResult {
  issues: Issues;
  /** Content-addressed blobs (manifests and bundles): sha256 → bytes. */
  blobs: Map<string, Buffer>;
  /** /index body. Only set when there are no errors. */
  index?: Buffer;
  packs: PackSummary[];
  generated?: string;
}

interface Publisher {
  name: string;
  role: string;
}

interface TopicOut {
  id: string;
  title: string;
  icd11?: { code: string; uri: string; browser: string; who: { en: string; zh: string } };
  chapter?: string;
  metrics: string[];
  bytes: number;
}

interface PackEntry {
  id: string;
  kind: string;
  access: string;
  status: "active" | "withdrawn";
  title: string;
  description?: string;
  publisher: Publisher;
  reviewed: boolean;
  reviewer?: string;
  lang: Lang;
  license: string;
  version: number;
  updated: string;
  manifest?: { sha256: string; bytes: number };
  bundle?: { sha256: string; bytes: number };
  withdrawnFiles: string[];
  topics?: TopicOut[];
  withdrawnAt?: string;
  /** internal */
  _icdCodes: string[];
  _usesMetrics: boolean;
  _loinc: string[];
}

type Json = Record<string, unknown>;

function isObj(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Check a display string from JSON with the same character and label rules as Markdown
 * (content-spec.md §4, rule lib.chars). Reports each problem; returns true if clean.
 */
function textOk(issues: Issues, path: string, field: string, s: unknown, max: number, opts: { labelChars?: boolean } = {}): s is string {
  if (typeof s !== "string") {
    issues.error("lib.schema", path, `${field} must be a string`);
    return false;
  }
  const problems = displayProblems(s, { max, labelChars: opts.labelChars });
  for (const p of problems) issues.error("lib.chars", path, `${field} ${p}`);
  return problems.length === 0;
}

function parseJsonFile(tree: SourceTree, path: string, issues: Issues): unknown {
  const raw = tree.files.get(path);
  if (!raw) return undefined;
  const n = normalizeMarkdown(raw);
  if (!n.ok) {
    issues.error("enc.utf8", path, "not valid UTF-8");
    return undefined;
  }
  try {
    return JSON.parse(n.text);
  } catch (e) {
    issues.error("json.parse", path, `invalid JSON: ${(e as Error).message}`);
    return undefined;
  }
}

function checkKeys(obj: Json, allowed: string[], path: string, issues: Issues): void {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) issues.error("lib.schema", path, `unknown key '${k}'`);
}

interface LibLocation {
  dir: string;
  id: string;
  kind: "public" | "expert";
  lang?: Lang;
}

function findLibraries(tree: SourceTree, issues: Issues): LibLocation[] {
  const libs: LibLocation[] = [];
  const known = new Set<string>();
  for (const path of tree.files.keys()) {
    const parts = path.split("/");
    if (parts[0] !== "content") continue;
    if (parts.length === 2 && ["LICENSE", "README.md"].includes(parts[1]!)) continue;
    if (parts[1] === "templates" && parts.length === 3 && /^[a-z0-9-]+\.md$/.test(parts[2]!)) continue;
    if (path === TOPICS_PATH) continue;
    if (parts[1] === "public" && parts.length >= 4) {
      const dir = parts.slice(0, 3).join("/");
      if (!known.has(dir)) {
        known.add(dir);
        const lang = langFromDir(parts[2]!);
        if (!lang) issues.error("path.name", dir, `'${parts[2]}' is not a supported language directory (${LANGS.map(langDir).join(", ")})`);
        else libs.push({ dir, id: `public.${parts[2]}`, kind: "public", lang });
      }
      continue;
    }
    if (parts[1] === "experts" && parts.length >= 5) {
      const dir = parts.slice(0, 4).join("/");
      if (!known.has(dir)) {
        known.add(dir);
        if (!SLUG.test(parts[2]!) || !SLUG.test(parts[3]!)) issues.error("path.name", dir, "expert and library slugs must match [a-z0-9-]");
        else libs.push({ dir, id: `expert.${parts[2]}.${parts[3]}`, kind: "expert" });
      }
      continue;
    }
    issues.error("path.name", path, "file is outside the allowed content layout");
  }
  return libs.sort((a, b) => a.id.localeCompare(b.id));
}

interface TopicNames {
  [id: string]: { en: string; "zh-Hans": string; aka?: { en?: string[]; "zh-Hans"?: string[] } };
}

function loadTopicNames(tree: SourceTree, issues: Issues): TopicNames {
  const data = parseJsonFile(tree, TOPICS_PATH, issues);
  if (data === undefined) return {};
  if (!isObj(data)) {
    issues.error("icd.names", TOPICS_PATH, "must be an object keyed by topic id");
    return {};
  }
  const out: TopicNames = {};
  for (const [id, v] of Object.entries(data)) {
    if (!TOPIC_ID.test(id) || id.length > 64) {
      issues.error("icd.names", TOPICS_PATH, `bad topic id '${id}'`);
      continue;
    }
    if (!isObj(v)) {
      issues.error("icd.names", TOPICS_PATH, `${id}: must be an object`);
      continue;
    }
    checkKeys(v, ["en", "zh-Hans", "aka"], `${TOPICS_PATH} ${id}`, issues);
    let ok = true;
    for (const l of LANGS) {
      if (v[l] === undefined) {
        issues.error("icd.names", TOPICS_PATH, `${id}: missing '${l}' name`);
        ok = false;
      } else if (!textOk(issues, TOPICS_PATH, `${id}.${l}`, v[l], 120)) ok = false;
    }
    let aka: TopicNames[string]["aka"];
    if (v.aka !== undefined) {
      if (!isObj(v.aka)) {
        issues.error("icd.names", TOPICS_PATH, `${id}: aka must be an object`);
        ok = false;
      } else {
        checkKeys(v.aka, [...LANGS], `${TOPICS_PATH} ${id}.aka`, issues);
        aka = {};
        for (const l of LANGS) {
          const list = v.aka[l];
          if (list === undefined) continue;
          if (!Array.isArray(list) || list.length > 16 || !list.every((x, i) => textOk(issues, TOPICS_PATH, `${id}.aka.${l}[${i}]`, x, 120))) {
            issues.error("icd.names", TOPICS_PATH, `${id}: aka.${l} must be a list of at most 16 valid names`);
            ok = false;
          } else aka[l] = list as string[];
        }
      }
    }
    if (ok) out[id] = { en: v.en as string, "zh-Hans": v["zh-Hans"] as string, ...(aka ? { aka } : {}) };
  }
  return out;
}

function loadNotice(tree: SourceTree, path: string): string | undefined {
  const raw = tree.files.get(path);
  if (!raw) return undefined;
  const n = normalizeMarkdown(raw);
  if (!n.ok) return undefined;
  const text = n.text.trim().replace(/\s*\n\s*/g, " ");
  if (!text || /PLACEHOLDER/.test(text)) return undefined;
  return text;
}

interface WithdrawnEntry {
  sha256: string;
  path: string;
  reason: string;
  at: string;
}

function loadWithdrawn(tree: SourceTree, dir: string, issues: Issues): WithdrawnEntry[] {
  const path = `${dir}/withdrawn.json`;
  const data = parseJsonFile(tree, path, issues);
  if (data === undefined) return [];
  if (!Array.isArray(data)) {
    issues.error("lib.schema", path, "must be a list");
    return [];
  }
  const out: WithdrawnEntry[] = [];
  const seen = new Set<string>();
  data.forEach((e, i) => {
    if (!isObj(e) || typeof e.sha256 !== "string" || !HEX64.test(e.sha256) || typeof e.path !== "string" || !e.path ||
      typeof e.reason !== "string" || !e.reason || e.reason.length > 200 || !isDate(e.at)) {
      issues.error("lib.schema", path, `entry ${i}: needs sha256 (64 hex), path, reason (≤200 chars) and at (YYYY-MM-DD)`);
      return;
    }
    checkKeys(e, ["sha256", "path", "reason", "at"], `${path} entry ${i}`, issues);
    if (seen.has(e.sha256)) issues.error("lib.schema", path, `entry ${i}: duplicate hash`);
    seen.add(e.sha256);
    if (!/^[a-z0-9-]+\/[a-z0-9-]+\.md$/.test(e.path)) issues.error("lib.schema", path, `entry ${i}: path must look like <topic>/<name>.md`);
    if (!textOk(issues, path, `entry ${i} reason`, e.reason, 200, { labelChars: false })) return;
    out.push({ sha256: e.sha256, path: e.path, reason: e.reason, at: dateToIso(e.at as string) });
  });
  return out;
}

interface ReviewEntry {
  path: string;
  sha256: string;
  by: "owner" | "medical";
}

function loadReviews(tree: SourceTree, dir: string, issues: Issues): ReviewEntry[] {
  const path = `${dir}/reviews.json`;
  const data = parseJsonFile(tree, path, issues);
  if (data === undefined) return [];
  if (!Array.isArray(data)) {
    issues.error("lib.review", path, "must be a list");
    return [];
  }
  const out: ReviewEntry[] = [];
  data.forEach((e, i) => {
    if (!isObj(e) || typeof e.path !== "string" || typeof e.sha256 !== "string" || !HEX64.test(e.sha256) ||
      (e.by !== "owner" && e.by !== "medical") || !isDate(e.at)) {
      issues.error("lib.review", path, `entry ${i}: needs path, sha256, by (owner|medical) and at (YYYY-MM-DD)`);
      return;
    }
    checkKeys(e, ["path", "sha256", "by", "at"], `${path} entry ${i}`, issues);
    out.push({ path: e.path, sha256: e.sha256, by: e.by });
  });
  return out;
}

interface FileOut {
  path: string;
  sha256: string;
  bytes: number;
  topic: string;
  text: string;
  fm?: Frontmatter;
  headings: string[];
}

export function build(input: BuildInput): BuildResult {
  const { tree, history } = input;
  const issues = new Issues();
  const result: BuildResult = { issues, blobs: new Map(), packs: [] };
  const today = history ? isoSeconds(history.time).slice(0, 10) : (input.today ?? new Date().toISOString().slice(0, 10));

  for (const p of tree.badEntries) issues.error("path.mode", p, "symlinks, submodules and other non-regular files are not allowed");
  if (tree.tooLarge) {
    issues.error("size.tree", "content", `content tree too large: ${tree.tooLarge}`);
    return result;
  }

  let extract: IcdExtract | undefined;
  const extractRaw = tree.files.get(ICD_PATH);
  if (extractRaw) {
    try {
      extract = parseExtract(extractRaw.toString("utf8"));
    } catch (e) {
      issues.error("icd.extract", ICD_PATH, (e as Error).message);
    }
  }
  const icdByCode = new Map((extract?.codes ?? []).map((c) => [c.code, c]));
  const icdNotice = loadNotice(tree, ICD_NOTICE_PATH);
  let loincExtract: LoincExtract | undefined;
  const loincRaw = tree.files.get(LOINC_PATH);
  if (loincRaw) {
    try {
      loincExtract = parseLoincExtract(loincRaw.toString("utf8"));
    } catch (e) {
      issues.error("loinc.extract", LOINC_PATH, (e as Error).message);
    }
  }
  const loincByCode = new Map<string, LoincEntry>((loincExtract?.codes ?? []).map((c) => [c.code, c]));
  /** Map code -> {name, status} for the codes a document uses (licence §10.3). */
  const loincMap = (codes: Iterable<string>) => {
    const sorted = [...new Set(codes)].sort();
    if (!sorted.length || !loincExtract) return undefined;
    return { version: loincExtract.version, terms: Object.fromEntries(sorted.map((c) => [c, { name: loincByCode.get(c)!.name, status: loincByCode.get(c)!.status }])) };
  };
  const loincNotice = loadNotice(tree, LOINC_NOTICE_PATH);

  const libs = findLibraries(tree, issues);
  const hasPublic = libs.some((l) => l.kind === "public");
  const topicNames = hasPublic ? loadTopicNames(tree, issues) : {};
  if (hasPublic && !tree.files.has(TOPICS_PATH)) issues.error("icd.names", TOPICS_PATH, "missing");

  const entries: PackEntry[] = [];
  for (const loc of libs) {
    const before = issues.errors.length;
    const entry = buildLibrary(loc);
    if (entry && issues.errors.length === before) entries.push(entry);
  }

  function buildLibrary(loc: LibLocation): PackEntry | undefined {
    const libPath = `${loc.dir}/library.json`;
    const lib = parseJsonFile(tree, libPath, issues);
    if (lib === undefined) {
      if (!tree.files.has(libPath)) issues.error("lib.schema", libPath, "missing");
      return undefined;
    }
    if (!isObj(lib)) {
      issues.error("lib.schema", libPath, "must be an object");
      return undefined;
    }
    const isPublic = loc.kind === "public";
    checkKeys(lib, ["id", "kind", "access", "title", "description", "publisher", "lang", "license", "attribution", "topics", "consent", "status", "withdrawnAt", "reason"], libPath, issues);
    const bad = (rule: string, msg: string) => issues.error(rule, libPath, msg);
    if (lib.id !== loc.id) bad("lib.schema", `id must be '${loc.id}' (derived from the directory)`);
    if (lib.kind !== loc.kind) bad("lib.schema", `kind must be '${loc.kind}'`);
    if (lib.access !== "public") bad("lib.schema", "access must be 'public' (authorized libraries never live in this repo)");
    textOk(issues, libPath, "title", lib.title, 120);
    if (lib.description !== undefined) textOk(issues, libPath, "description", lib.description, 200, { labelChars: false });
    const pub = lib.publisher;
    if (!isObj(pub) || typeof pub.role !== "string") bad("lib.schema", "publisher needs name and role");
    else if (!textOk(issues, libPath, "publisher.name", pub.name, 80)) {
      // reported
    }
    else if (isPublic ? pub.role !== "team" : !ROLES_EXPERT.includes(pub.role)) bad("lib.schema", isPublic ? "publisher.role must be 'team'" : `publisher.role must be one of ${ROLES_EXPERT.join(", ")}`);
    const lang = lib.lang as Lang;
    if (!(LANGS as readonly string[]).includes(lib.lang as string)) bad("lib.schema", `lang must be one of ${LANGS.join(", ")}`);
    else if (loc.lang && loc.lang !== lang) bad("lib.schema", `lang must be '${loc.lang}' for this directory`);
    if (isPublic ? lib.license !== "CC-BY-4.0" : !LICENSES_EXPERT.includes(lib.license as string)) {
      bad("lib.license", isPublic ? "public disease libraries use CC-BY-4.0" : `expert libraries use ${LICENSES_EXPERT.join(" or ")} (ND licences are not allowed)`);
    }
    textOk(issues, libPath, "attribution", lib.attribution, 200);
    if (!isPublic) {
      if (!isObj(lib.consent) || !isDate(lib.consent.received) || (lib.consent.received as string) > today) bad("lib.consent", "expert libraries need consent.received (YYYY-MM-DD, not in the future)");
      else checkKeys(lib.consent, ["received"], `${libPath} consent`, issues);
      if (tree.files.has(`${loc.dir}/reviews.json`)) bad("lib.review", "expert libraries are never reviewed; remove reviews.json");
    } else if (lib.consent !== undefined) bad("lib.schema", "consent applies to expert libraries only");
    const status = lib.status ?? "active";
    if (status !== "active" && status !== "withdrawn") bad("lib.schema", "status must be 'active' or 'withdrawn'");
    if (status === "withdrawn") {
      if (!isDate(lib.withdrawnAt) || typeof lib.reason !== "string" || !lib.reason) bad("lib.schema", "a withdrawn library needs withdrawnAt (YYYY-MM-DD) and reason");
      else textOk(issues, libPath, "reason", lib.reason, 200, { labelChars: false });
    } else if (lib.withdrawnAt !== undefined || lib.reason !== undefined) bad("lib.schema", "withdrawnAt and reason are only for withdrawn libraries");
    if (issues.errors.some((i) => i.path === libPath)) return undefined;

    const publisher: Publisher = { name: (pub as Json).name as string, role: (pub as Json).role as string };
    const withdrawn = loadWithdrawn(tree, loc.dir, issues);
    const reviews = isPublic ? loadReviews(tree, loc.dir, issues) : [];
    const inputs = isPublic ? [loc.dir, TOPICS_PATH, "third_party"] : [loc.dir, "third_party"];
    const hist = history ? history.versionOf(inputs) : { version: 0, commit: "0".repeat(40), time: 0 };
    const base = {
      id: loc.id,
      kind: loc.kind,
      access: "public",
      title: lib.title as string,
      description: lib.description as string | undefined,
      publisher,
      lang,
      license: lib.license as string,
      version: hist.version,
      updated: isoSeconds(hist.time),
      withdrawnFiles: withdrawn.map((w) => w.sha256),
    };

    if (status === "withdrawn") {
      // Nothing of a withdrawn library is published, so nothing of it may stay unvalidated:
      // only its JSON files remain. Reinstating restores the content from git history.
      for (const path of tree.files.keys()) {
        if (path.startsWith(`${loc.dir}/`) && !["library.json", "withdrawn.json"].includes(path.slice(loc.dir.length + 1))) {
          issues.error("lib.withdrawn", path, "a withdrawn library keeps only library.json and withdrawn.json; delete its other files");
        }
      }
      return {
        ...base,
        status: "withdrawn",
        reviewed: false,
        withdrawnAt: lib.withdrawnAt as string,
        _icdCodes: [],
        _usesMetrics: false,
        _loinc: [],
      };
    }

    // ---- topics ----
    if (!Array.isArray(lib.topics) || lib.topics.length === 0) {
      bad("lib.schema", "topics must be a non-empty list");
      return undefined;
    }
    if (lib.topics.length > MAX_TOPICS) bad("size.topics", `more than ${MAX_TOPICS} topics`);
    const topicMeta = new Map<string, { icd?: IcdEntry; metrics: string[]; title: string }>();
    lib.topics.forEach((t, i) => {
      const where = `${libPath} topics[${i}]`;
      if (!isObj(t) || typeof t.id !== "string" || !TOPIC_ID.test(t.id) || t.id.length > 64) {
        issues.error("lib.schema", where, "topic needs an id matching [a-z0-9-] (≤64)");
        return;
      }
      checkKeys(t, isPublic ? ["id", "icd11", "metrics"] : ["id", "title", "icd11", "metrics"], where, issues);
      if (topicMeta.has(t.id)) issues.error("lib.schema", where, `duplicate topic '${t.id}'`);
      let icd: IcdEntry | undefined;
      if (t.icd11 !== undefined || isPublic) {
        if (typeof t.icd11 !== "string") issues.error("icd.known", where, "icd11 code is required for public topics");
        else {
          icd = icdByCode.get(t.icd11);
          if (!icd) issues.error("icd.known", where, `ICD-11 code '${t.icd11}' is not in the pinned extract (run 'phl icd11 add')`);
          else if (!chapterAllowed(icd.chapter)) issues.error("icd.known", where, `ICD-11 chapter ${icd.chapter} is not allowed (01–22 only)`);
          else if (/\bpoison|\btoxic effects?\b|harmful effects/i.test(icd.who.en)) issues.warn("icd.poison", where, "poisoning topics need the owner's explicit approval");
        }
      }
      const metrics = t.metrics === undefined ? [] : t.metrics;
      if (!Array.isArray(metrics) || !metrics.every((m) => typeof m === "string" && isLoinc(m))) issues.error("fm.loinc", where, "metrics must be valid LOINC codes");
      let title: string;
      if (isPublic) {
        const names = topicNames[t.id];
        if (!names) {
          issues.error("icd.names", where, `topic '${t.id}' has no names in ${TOPICS_PATH}`);
          title = t.id;
        } else title = names[lang];
      } else {
        textOk(issues, where, "title", t.title, 120);
        title = t.title as string;
      }
      topicMeta.set(t.id, { icd, metrics: metrics as string[], title });
    });

    // ---- files ----
    const files: FileOut[] = [];
    const special = new Set(["library.json", "withdrawn.json", "reviews.json"]);
    for (const [path, raw] of tree.files) {
      if (!path.startsWith(`${loc.dir}/`)) continue;
      const rel = path.slice(loc.dir.length + 1);
      if (special.has(rel)) continue;
      const parts = rel.split("/");
      if (parts.length !== 2 || !TOPIC_ID.test(parts[0]!) || !/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(parts[1]!) || rel.length > MAX_PATH) {
        issues.error("path.name", path, "expected <topic>/<name>.md with names in [a-z0-9-]");
        continue;
      }
      const topic = parts[0]!;
      if (!topicMeta.has(topic)) issues.error("topic.match", path, `directory '${topic}' is not listed in library.json topics`);
      const n = normalizeMarkdown(raw);
      if (!n.ok) {
        issues.error("enc.utf8", path, "not valid UTF-8");
        continue;
      }
      if (n.bytes.length > MAX_FILE) {
        issues.error("size.file", path, "file is larger than 1 MiB");
        continue;
      }
      const parsed = parseFrontmatter(n.text, path, issues, { lang, today });
      const md = checkMarkdown(n.text, parsed.body, parsed.bodyStart, path, issues);
      if (isPublic && parsed.fm && parsed.fm.author !== "PhysiMind Team") issues.error("fm.required", path, "author must be 'PhysiMind Team' in public libraries");
      files.push({ path: rel, sha256: sha256(n.bytes), bytes: n.bytes.length, topic, text: n.text, fm: parsed.fm, headings: md.headings });
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    if (files.length > MAX_LIB_FILES) bad("size.files", `more than ${MAX_LIB_FILES} files`);
    for (const id of topicMeta.keys()) {
      if (!files.some((f) => f.topic === id)) issues.error("topic.match", libPath, `topic '${id}' has no files`);
    }
    // struct.care
    for (const [id, meta] of topicMeta) {
      if (!meta.icd) continue;
      const ch = meta.icd.chapter;
      if (ch !== "21" && ch !== "22") continue;
      const heads = files.filter((f) => f.topic === id).flatMap((f) => f.headings);
      const need = [CARE_HEADINGS[lang].doctor, ...(ch === "22" ? [CARE_HEADINGS[lang].injury] : [])];
      for (const h of need) {
        if (!heads.includes(h)) issues.error("struct.care", `${loc.dir}/${id}`, `chapter ${ch} topics need a '${h}' heading`);
      }
    }
    // withdrawn.reuse, dup.hash
    const withdrawnSet = new Set(withdrawn.map((w) => w.sha256));
    const seen = new Map<string, string>();
    for (const f of files) {
      if (withdrawnSet.has(f.sha256)) issues.error("withdrawn.reuse", `${loc.dir}/${f.path}`, "this exact content was withdrawn and cannot be published again");
      const prev = seen.get(f.sha256);
      if (prev) issues.warn("dup.hash", `${loc.dir}/${f.path}`, `identical to ${prev}`);
      seen.set(f.sha256, f.path);
    }

    const loincCodes = [...new Set([...[...topicMeta.values()].flatMap((t) => t.metrics), ...files.flatMap((f) => f.fm?.metrics ?? [])])].sort();
    const usesMetrics = loincCodes.length > 0;
    for (const code of loincCodes) {
      const entry = loincByCode.get(code);
      if (!entry) issues.error("loinc.known", libPath, `LOINC code ${code} is not in ${LOINC_PATH} (run 'phl loinc add')`);
      else if (entry.status === "DEPRECATED") issues.error("loinc.status", libPath, `LOINC code ${code} is deprecated`);
      else if (entry.status !== "ACTIVE") issues.warn("loinc.status", libPath, `LOINC code ${code} has status ${entry.status}`);
    }
    const icdCodes = [...topicMeta.values()].flatMap((t) => (t.icd ? [t.icd.code] : []));
    if (usesMetrics && !loincNotice) bad("lib.notices", `uses LOINC metrics but ${LOINC_NOTICE_PATH} is missing or still a placeholder`);
    if (icdCodes.length && !icdNotice) bad("lib.notices", `uses ICD-11 but ${ICD_NOTICE_PATH} is missing`);
    if (issues.errors.length) return undefined;

    // reviewed: every current file has a review entry for its exact bytes.
    let reviewed = false;
    let reviewer: string | undefined;
    if (isPublic && files.length) {
      const matches = files.map((f) => reviews.filter((r) => r.path === f.path && r.sha256 === f.sha256));
      if (matches.every((m) => m.length > 0)) {
        reviewed = true;
        reviewer = matches.every((m) => m.some((r) => r.by === "medical")) ? "medical" : "owner";
      }
    }

    const release = extract?.release ?? "";
    const topics: TopicOut[] = [...topicMeta.entries()].map(([id, t]) => ({
      id,
      title: t.title,
      ...(t.icd
        ? {
            icd11: { code: t.icd.code, uri: t.icd.uri, browser: browserLink(release, t.icd.uri, lang === "en" ? "en" : "zh"), who: { en: t.icd.who.en, zh: t.icd.who.zh } },
            chapter: t.icd.chapter,
          }
        : {}),
      metrics: t.metrics,
      bytes: files.filter((f) => f.topic === id).reduce((a, f) => a + f.bytes, 0),
    }));

    const bundleBytes = canonicalJson({
      format: FORMAT,
      id: loc.id,
      version: hist.version,
      files: files.map((f) => ({ path: f.path, sha256: f.sha256, text: f.text })),
    });
    if (bundleBytes.length > BUNDLE_HARD) bad("size.bundle", "bundle is larger than 32 MiB; split the library");
    else if (bundleBytes.length > BUNDLE_TARGET) issues.warn("size.bundle", libPath, "bundle is larger than 16 MiB; consider splitting the library");
    const bundleSha = sha256(bundleBytes);
    const notices = [...(icdCodes.length && icdNotice ? [icdNotice] : []), ...(usesMetrics && loincNotice ? [loincNotice] : [])];
    const manifestBytes = canonicalJson({
      format: FORMAT,
      id: loc.id,
      kind: loc.kind,
      access: "public",
      version: hist.version,
      status: "active",
      published: isoSeconds(hist.time),
      title: base.title,
      description: base.description,
      publisher,
      reviewed,
      reviewer,
      lang,
      license: base.license,
      attribution: lib.attribution,
      source: { repo: input.repoUrl, commit: hist.commit },
      topics,
      files: files.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes, topic: f.topic })),
      bundle: { sha256: bundleSha, bytes: bundleBytes.length },
      withdrawn,
      notices,
      loinc: loincMap(loincCodes),
      sig: null,
    });
    const manifestSha = sha256(manifestBytes);
    result.blobs.set(bundleSha, bundleBytes);
    result.blobs.set(manifestSha, manifestBytes);
    return {
      ...base,
      status: "active",
      reviewed,
      reviewer,
      manifest: { sha256: manifestSha, bytes: manifestBytes.length },
      bundle: { sha256: bundleSha, bytes: bundleBytes.length },
      topics,
      _icdCodes: icdCodes,
      _usesMetrics: usesMetrics,
      _loinc: loincCodes,
    };
  }

  // ---- index ----
  const now = history?.time ?? Math.floor(Date.parse(`${today}T00:00:00Z`) / 1000);
  const listed = entries.filter((e) => {
    if (e.status !== "withdrawn" || !e.withdrawnAt) return true;
    return now < Date.parse(`${e.withdrawnAt}T00:00:00Z`) / 1000 + TOMBSTONE_DAYS * 86400;
  });
  for (const e of entries) {
    result.packs.push({ id: e.id, version: e.version, status: e.status, manifest: e.manifest?.sha256, bundle: e.bundle?.sha256, listed: listed.includes(e) });
  }
  if (issues.errors.length) return result;
  const active = listed.filter((e) => e.status === "active");
  if (!active.some((e) => e.kind === "public")) {
    // A catalog without an active public library would make clients treat libraries as absent.
    if (history) {
      issues.error("index.empty", "content/public", "the catalog must list at least one active public library");
      return result;
    }
    issues.warn("index.empty", "content/public", "no active public library yet; publishing would be refused");
  }
  const usedCodes = new Set(active.flatMap((e) => e._icdCodes));
  const usedChapters = new Set([...usedCodes].map((c) => icdByCode.get(c)!.chapter));
  const publicTopicIds = new Set(active.filter((e) => e.kind === "public").flatMap((e) => (e.topics ?? []).map((t) => t.id)));
  const generated = isoSeconds(now);
  const index = {
    format: FORMAT,
    generated,
    notices: [...(usedCodes.size && icdNotice ? [icdNotice] : []), ...(active.some((e) => e._usesMetrics) && loincNotice ? [loincNotice] : [])],
    icd11Release: extract?.release,
    loinc: loincMap(active.flatMap((e) => e._loinc)),
    topicNames: Object.fromEntries([...publicTopicIds].sort().map((id) => [id, topicNames[id]])),
    chapters: (extract?.chapters ?? []).filter((c) => usedChapters.has(c.id)).map((c) => ({ id: c.id, uri: c.uri, who: { en: c.who.en, zh: c.who.zh } })),
    packs: listed.map((e) => ({
      id: e.id,
      kind: e.kind,
      access: e.access,
      status: e.status,
      title: e.title,
      description: e.description,
      publisher: e.publisher,
      reviewed: e.reviewed,
      reviewer: e.reviewer,
      lang: e.lang,
      license: e.license,
      version: e.version,
      updated: e.updated,
      withdrawnAt: e.withdrawnAt ? dateToIso(e.withdrawnAt) : undefined,
      manifest: e.manifest,
      bundle: e.bundle,
      withdrawnFiles: e.withdrawnFiles,
      topics: e.topics,
    })),
  };
  result.index = canonicalJson(index);
  result.generated = generated;
  return result;
}
