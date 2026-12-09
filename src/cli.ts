#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import QRCode from "qrcode";
import { build } from "./core/build.ts";
import { REPO_URL } from "./core/config.ts";
import { addCodes, ICD_PATH, parseExtract, parseTabulation, type IcdExtract } from "./core/icd11.ts";
import { addLoincCodes, LOINC_PATH, parseLoincExtract, type LoincExtract } from "./core/loinc.ts";
import { normalizeMarkdown } from "./core/normalize.ts";
import { checkState, parseState, writeOutput } from "./core/release.ts";
import { GitRepo, readDirTree } from "./core/tree.ts";
import { PACK_ID, sha256 } from "./core/util.ts";

const USAGE = `Usage:
  phl validate <repo-dir>                      Validate the working tree (CI). Exit 1 on errors.
  phl build --git <git-dir> --commit <sha> --out <dir> [--state <versions.json>] [--accept-warnings]
                                               Build a release from a commit (used by ops/publish.sh).
  phl ci-check --require <check-name>          Read GitHub check-runs JSON on stdin; exit 0 only if all passed.
  phl link <pack-id> [--svg <file>]            Print the share link; optionally write an SVG QR code.
  phl review <repo-dir> <library-dir> --by owner|medical --date YYYY-MM-DD [--file <topic/name.md>]...
                                               Record review of the current bytes of the library's files (or only
                                               the --file ones). Never downgrades a medical review to owner.
  phl icd11 add <code>... --en <tabulation-en.txt> --zh <tabulation-zh.txt> [--repo <dir>]
                                               Add official WHO rows to third_party/icd11/icd11.json.
  phl loinc add <code>... --table <LoincTableCore.csv> [--version <x.y>] [--repo <dir>]
                                               Add LOINC codes with LONG_COMMON_NAME and STATUS to third_party/loinc/loinc.json.`;

const APP_ORIGIN = process.env.LIB_APP_ORIGIN ?? "https://zuchiangmai.com";

function fail(msg: string, code = 2): never {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "validate": {
      const dir = resolve(rest[0] ?? ".");
      const result = build({ tree: readDirTree(dir), repoUrl: REPO_URL });
      const out = result.issues.format();
      if (out) process.stdout.write(`${out}\n`);
      process.stdout.write(`${result.issues.errors.length} error(s), ${result.issues.warnings.length} warning(s)\n`);
      process.exit(result.issues.errors.length ? 1 : 0);
    }
    case "build": {
      const { values } = parseArgs({
        args: rest,
        options: { git: { type: "string" }, commit: { type: "string" }, out: { type: "string" }, state: { type: "string" }, "accept-warnings": { type: "boolean" } },
      });
      if (!values.git || !values.commit || !values.out) fail(USAGE);
      const repo = new GitRepo(values.git);
      const commit = repo.resolveCommit(values.commit);
      const result = build({ tree: repo.readTree(commit), history: repo.history(commit), repoUrl: REPO_URL });
      const report = result.issues.format();
      if (report) process.stderr.write(`${report}\n`);
      if (result.issues.errors.length) fail(`build refused: ${result.issues.errors.length} error(s)`, 1);
      if (result.issues.warnings.length && !values["accept-warnings"]) fail(`build refused: ${result.issues.warnings.length} warning(s); rerun with --accept-warnings after review`, 1);
      const old = values.state && existsSync(values.state) ? parseState(readFileSync(values.state, "utf8")) : undefined;
      const problems = checkState(result, old);
      if (problems.length) fail(`build refused:\n${problems.join("\n")}`, 1);
      writeOutput(values.out, result, commit, old);
      for (const p of result.packs) process.stdout.write(`${p.id} v${p.version} ${p.status}${p.listed ? "" : " (tombstone expired, not listed)"}\n`);
      return;
    }
    case "ci-check": {
      const { values } = parseArgs({ args: rest, options: { require: { type: "string", multiple: true } } });
      let data: { total_count?: number; check_runs?: { name: string; status: string; conclusion: string | null }[] };
      try {
        data = JSON.parse(readFileSync(0, "utf8"));
      } catch {
        fail("CI status unknown: response is not JSON", 1);
      }
      const runs = data.check_runs ?? [];
      if (!runs.length || (data.total_count ?? 0) > runs.length) fail("CI status unknown: no check runs (or more than one page)", 1);
      const bad = runs.filter((r) => r.status !== "completed" || !["success", "neutral", "skipped"].includes(r.conclusion ?? ""));
      if (bad.length) fail(`CI not green: ${bad.map((r) => `${r.name}=${r.status}/${r.conclusion}`).join(", ")}`, 1);
      for (const name of values.require ?? []) {
        if (!runs.some((r) => r.name === name && r.conclusion === "success")) fail(`CI check '${name}' has not succeeded`, 1);
      }
      process.stdout.write(`CI green (${runs.length} check runs)\n`);
      return;
    }
    case "link": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { svg: { type: "string" } } });
      const id = positionals[0];
      if (!id || !PACK_ID.test(id) || id.length > 80) fail("invalid library id");
      const url = `${APP_ORIGIN}/health/lib#p=${id}`;
      process.stdout.write(`${url}\n`);
      if (values.svg) writeFileSync(values.svg, await QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 4 }));
      return;
    }
    case "review": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { by: { type: "string" }, date: { type: "string" }, file: { type: "string", multiple: true } } });
      const [repoDir, libDir] = positionals;
      if (!repoDir || !libDir || (values.by !== "owner" && values.by !== "medical") || !values.date || !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) fail(USAGE);
      const by = values.by;
      const tree = readDirTree(resolve(repoDir));
      const prefix = libDir.replace(/\/+$/, "") + "/";
      const only = values.file ? new Set(values.file) : undefined;
      const current = [...tree.files.entries()]
        .filter(([p]) => p.startsWith(prefix) && p.endsWith(".md"))
        .map(([p, raw]) => {
          const n = normalizeMarkdown(raw);
          if (!n.ok) fail(`${p} is not valid UTF-8`);
          return { path: p.slice(prefix.length), sha256: sha256(n.bytes) };
        })
        .filter((f) => !only || only.has(f.path));
      if (only) for (const f of only) if (!current.some((c) => c.path === f)) fail(`no such file in ${libDir}: ${f}`);
      if (!current.length) fail(`no Markdown files under ${libDir}`);
      const file = resolve(repoDir, prefix, "reviews.json");
      type Entry = { path: string; sha256: string; by: string; at: string };
      const entries: Entry[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
      let added = 0;
      let upgraded = 0;
      for (const f of current) {
        const existing = entries.filter((e) => e.path === f.path && e.sha256 === f.sha256);
        if (existing.some((e) => e.by === "medical")) continue; // never downgrade or re-stamp a medical review
        if (existing.length && by === "owner") continue; // already reviewed by the owner
        for (const e of existing) entries.splice(entries.indexOf(e), 1);
        entries.push({ path: f.path, sha256: f.sha256, by, at: values.date });
        if (existing.length) upgraded++;
        else added++;
      }
      entries.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : x.sha256 < y.sha256 ? -1 : 1));
      writeFileSync(file, JSON.stringify(entries, null, 2) + "\n");
      process.stdout.write(`${added} file(s) newly recorded and ${upgraded} upgraded to ${by}; ${current.length - added - upgraded} already covered\n`);
      return;
    }
    case "icd11": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { en: { type: "string" }, zh: { type: "string" }, repo: { type: "string" }, release: { type: "string" } } });
      if (positionals[0] !== "add" || positionals.length < 2 || !values.en || !values.zh) fail(USAGE);
      const file = resolve(values.repo ?? ".", ICD_PATH);
      const current: IcdExtract = existsSync(file) ? parseExtract(readFileSync(file, "utf8")) : { release: values.release ?? fail("--release is required for a new extract"), chapters: [], codes: [] };
      const next = addCodes(current, positionals.slice(1), parseTabulation(readFileSync(values.en, "utf8")), parseTabulation(readFileSync(values.zh, "utf8")));
      writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
      process.stdout.write(`${next.codes.length} code(s), ${next.chapters.length} chapter(s) in ${ICD_PATH}\n`);
      return;
    }
    case "loinc": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { table: { type: "string" }, repo: { type: "string" }, version: { type: "string" } } });
      if (positionals[0] !== "add" || positionals.length < 2 || !values.table) fail(USAGE);
      const file = resolve(values.repo ?? ".", LOINC_PATH);
      const current: LoincExtract = existsSync(file) ? parseLoincExtract(readFileSync(file, "utf8")) : { version: values.version ?? fail("--version is required for a new extract"), codes: [] };
      if (values.version && values.version !== current.version) fail(`extract is pinned to LOINC ${current.version}; changing the release is a separate, reviewed change`);
      const next = addLoincCodes(current, positionals.slice(1), readFileSync(values.table, "utf8"));
      writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
      process.stdout.write(`${next.codes.length} code(s) in ${LOINC_PATH}\n`);
      return;
    }
    default:
      fail(USAGE);
  }
}

main(process.argv.slice(2)).catch((e: unknown) => fail(`error: ${(e as Error).message}`, 2));
