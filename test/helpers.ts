import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const ROOT = join(import.meta.dirname, "..");
const EXTRACT = readFileSync(join(import.meta.dirname, "fixtures/repo/third_party/icd11/icd11.json"), "utf8");
const LOINC = readFileSync(join(import.meta.dirname, "fixtures/repo/third_party/loinc/loinc.json"), "utf8");

export type Files = Record<string, string | Buffer | null>;

export function md(opts: { title?: string; lang?: string; author?: string; topics?: string; extra?: string; body?: string } = {}): string {
  return [
    "---",
    `title: ${opts.title ?? "Test topic overview"}`,
    `author: ${opts.author ?? "PhysiMind Team"}`,
    "updated: 2026-01-15",
    `lang: ${opts.lang ?? "en"}`,
    `topics: [${opts.topics ?? "test term"}]`,
    ...(opts.extra ? [opts.extra] : []),
    "---",
    "",
    opts.body ?? "# Overview\n\nSynthetic test text.\n\n## When to see a doctor\n\nSee a doctor when unsure.\n",
  ].join("\n");
}

/** A minimal valid repository: one public English library with one topic. */
export function baseFiles(): Files {
  return {
    "third_party/icd11/icd11.json": EXTRACT,
    "third_party/icd11/NOTICE": "ICD-11 test citation notice.\n",
    "third_party/icd11/LICENSE": "CC BY-ND 3.0 IGO\n",
    "third_party/loinc/NOTICE": "LOINC test notice.\n",
    "third_party/loinc/loinc.json": LOINC,
    "content/LICENSE": "CC BY 4.0\n",
    "content/public/topics.json": JSON.stringify({
      gout: { en: "Gout", "zh-Hans": "Gout zh", aka: { en: ["Gouty arthritis"] } },
      "low-back-pain": { en: "Low back pain", "zh-Hans": "Low back pain zh" },
      "neck-sprain": { en: "Neck sprain", "zh-Hans": "Neck sprain zh" },
      checkup: { en: "Checkup", "zh-Hans": "Checkup zh" },
    }),
    "content/public/en/library.json": JSON.stringify({
      id: "public.en",
      kind: "public",
      access: "public",
      title: "Common Conditions",
      description: "Synthetic test library.",
      publisher: { name: "PhysiMind Team", role: "team" },
      lang: "en",
      license: "CC-BY-4.0",
      attribution: "PhysiMind Team, CC BY 4.0",
      topics: [{ id: "gout", icd11: "FA25", metrics: ["14933-6"] }],
    }),
    "content/public/en/gout/overview.md": md(),
  };
}

export function expertFiles(over: Record<string, unknown> = {}): Files {
  return {
    "content/experts/test-coach/basics/library.json": JSON.stringify({
      id: "expert.test-coach.basics",
      kind: "expert",
      access: "public",
      title: "Mobility Basics",
      publisher: { name: "Test Coach", role: "coach" },
      lang: "en",
      license: "CC-BY-NC-4.0",
      attribution: "Test Coach, CC BY-NC 4.0",
      consent: { received: "2026-01-01" },
      topics: [{ id: "warm-up", title: "Warm-up" }],
      ...over,
    }),
    "content/experts/test-coach/basics/warm-up/routine.md": md({ author: "Test Coach", title: "Warm-up routine", body: "# Warm-up\n\nSynthetic.\n" }),
  };
}

export class TestRepo {
  readonly dir: string;
  private n = 0;
  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), "phl-repo-"));
    this.git(["init", "-q", "-b", "main"]);
  }
  git(args: string[]): string {
    const t = String(1780272000 + this.n * 3600); // deterministic dates
    return execFileSync("git", args, {
      cwd: this.dir,
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_AUTHOR_DATE: `${t} +0000`, GIT_COMMITTER_DATE: `${t} +0000` },
    }).trim();
  }
  write(files: Files): void {
    for (const [p, v] of Object.entries(files)) {
      const abs = join(this.dir, p);
      if (v === null) rmSync(abs, { force: true });
      else {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, v);
      }
    }
  }
  commit(files: Files, msg = "change"): string {
    this.n++;
    this.write(files);
    this.git(["add", "-A"]);
    this.git(["commit", "-q", "--allow-empty", "-m", msg]);
    return this.git(["rev-parse", "HEAD"]);
  }
  get gitDir(): string {
    return join(this.dir, ".git");
  }
  cleanup(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export function tempDir(prefix = "phl-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
