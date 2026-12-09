import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { build } from "../src/core/build.ts";
import { checkState, newState, writeOutput } from "../src/core/release.ts";
import { GitRepo } from "../src/core/tree.ts";
import { sha256 } from "../src/core/util.ts";
import { baseFiles, expertFiles, md, ROOT, tempDir, TestRepo } from "./helpers.ts";

const repos: TestRepo[] = [];
after(() => repos.forEach((r) => r.cleanup()));

function newRepo(): TestRepo {
  const r = new TestRepo();
  repos.push(r);
  return r;
}

function buildAt(gitDir: string, commit: string) {
  const repo = new GitRepo(gitDir);
  return build({ tree: repo.readTree(commit), history: repo.history(commit), repoUrl: "https://example.invalid/repo" });
}

function listFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name), `${rel}${e.name}/`);
      else out[`${rel}${e.name}`] = sha256(readFileSync(join(d, e.name)));
    }
  };
  walk(dir, "");
  return out;
}

describe("versions derived from git", () => {
  it("counts first-parent commits touching a library's inputs", () => {
    const r = newRepo();
    r.commit({ "README.md": "x" }, "unrelated");
    const c1 = r.commit(baseFiles(), "add library");
    const c2 = r.commit({ "content/public/en/gout/overview.md": md({ title: "Edit one" }) });
    const c3 = r.commit({ "README.md": "y" }, "unrelated again");
    const c4 = r.commit(expertFiles(), "add expert library");
    const v = (c: string, id: string) => buildAt(r.gitDir, c).packs.find((p) => p.id === id)?.version;
    assert.equal(v(c1, "public.en"), 1);
    assert.equal(v(c2, "public.en"), 2);
    assert.equal(v(c3, "public.en"), 2);
    assert.equal(v(c4, "public.en"), 2, "a new expert library does not bump the public library");
    assert.equal(v(c4, "expert.test-coach.basics"), 2, "third_party was added in c1, so the expert library's inputs were touched twice");
  });
  it("counts a merged branch as one step on main (--first-parent)", () => {
    const r = newRepo();
    r.commit(baseFiles(), "base");
    r.git(["checkout", "-q", "-b", "feature"]);
    r.commit({ "content/public/en/gout/overview.md": md({ title: "Branch edit one" }) });
    r.commit({ "content/public/en/gout/overview.md": md({ title: "Branch edit two" }) });
    r.git(["checkout", "-q", "main"]);
    r.git(["merge", "-q", "--no-ff", "-m", "merge", "feature"]);
    const head = r.git(["rev-parse", "HEAD"]);
    assert.equal(buildAt(r.gitDir, head).packs[0]!.version, 2);
  });
});

describe("reproducible builds", () => {
  it("builds byte-identical output from the same commit in a fresh clone", () => {
    const r = newRepo();
    r.commit(baseFiles(), "base");
    const c = r.commit({ ...expertFiles(), "content/public/en/gout/diet.md": md({ title: "Diet" }) });
    const clone = tempDir("phl-clone-");
    execFileSync("git", ["clone", "-q", "--bare", r.dir, join(clone, "repo.git")]);
    const outA = tempDir("phl-outa-");
    const outB = tempDir("phl-outb-");
    const a = buildAt(r.gitDir, c);
    const b = buildAt(join(clone, "repo.git"), c);
    assert.deepEqual(a.issues.list, []);
    writeOutput(outA, a, c);
    writeOutput(outB, b, c);
    assert.deepEqual(listFiles(outA), listFiles(outB));
    assert.ok(Object.keys(listFiles(outA)).length >= 7);
  });
  it("keeps an unchanged library's manifest byte-identical across later publishes", () => {
    const r = newRepo();
    const c1 = r.commit({ ...baseFiles(), ...expertFiles() }, "base");
    const c2 = r.commit({ "content/experts/test-coach/basics/warm-up/routine.md": md({ author: "Test Coach", title: "Changed", body: "# W\n\nx\n" }) });
    const m = (c: string, id: string) => buildAt(r.gitDir, c).packs.find((p) => p.id === id)!;
    assert.equal(m(c1, "public.en").manifest, m(c2, "public.en").manifest);
    assert.notEqual(m(c1, "expert.test-coach.basics").manifest, m(c2, "expert.test-coach.basics").manifest);
    assert.ok(m(c2, "expert.test-coach.basics").version > m(c1, "expert.test-coach.basics").version);
  });
  it("records the last touching commit and its time in the manifest", () => {
    const r = newRepo();
    const c1 = r.commit(baseFiles(), "base");
    const c2 = r.commit({ "README.md": "x" });
    const res = buildAt(r.gitDir, c2);
    const manifest = JSON.parse(res.blobs.get(res.packs[0]!.manifest!)!.toString());
    assert.equal(manifest.source.commit, c1);
    assert.equal(manifest.version, 1);
    assert.equal(manifest.reviewed, false);
    const bundle = JSON.parse(res.blobs.get(manifest.bundle.sha256)!.toString());
    for (const f of bundle.files) assert.equal(sha256(Buffer.from(f.text, "utf8")), f.sha256);
  });
});

describe("high-water guard", () => {
  it("refuses an older commit and accepts the same commit again", () => {
    const r = newRepo();
    const c1 = r.commit(baseFiles(), "base");
    const c2 = r.commit({ "content/public/en/gout/overview.md": md({ title: "Newer" }) });
    const state = newState(buildAt(r.gitDir, c2), c2);
    assert.deepEqual(checkState(buildAt(r.gitDir, c2), state), []);
    assert.equal(checkState(buildAt(r.gitDir, c1), state).length, 1);
  });
  it("refuses one version with two different manifests", () => {
    const r = newRepo();
    const c1 = r.commit(baseFiles(), "base");
    const res = buildAt(r.gitDir, c1);
    const state = newState(res, c1);
    state.packs["public.en"]!.manifest = "f".repeat(64);
    assert.match(checkState(res, state)[0]!, /different manifest/);
  });
  it("refuses to publish an empty catalog", () => {
    const r = newRepo();
    const f = baseFiles();
    const c = r.commit({ ...f, "content/public/en/gout/overview.md": null, "content/public/en/library.json": (f["content/public/en/library.json"] as string).replace('"license"', '"status":"withdrawn","withdrawnAt":"2026-01-01","reason":"Outdated","license"') });
    assert.ok(buildAt(r.gitDir, c).issues.errors.some((i) => i.rule === "index.empty"));
  });
  it("refuses a library that disappears without a tombstone, and keeps its high-water mark", () => {
    const r = newRepo();
    const c1 = r.commit({ ...baseFiles(), ...expertFiles() }, "base");
    const state = newState(buildAt(r.gitDir, c1), c1);
    const c2 = r.commit({ "content/experts/test-coach/basics/library.json": null, "content/experts/test-coach/basics/warm-up/routine.md": null });
    assert.match(checkState(buildAt(r.gitDir, c2), state)[0]!, /disappeared/);
    state.packs["expert.test-coach.basics"]!.status = "withdrawn";
    assert.deepEqual(checkState(buildAt(r.gitDir, c2), state), []);
    assert.ok(newState(buildAt(r.gitDir, c2), c2, state).packs["expert.test-coach.basics"]);
  });
  it("fails closed when a merge pull swaps main's first parent", () => {
    const r = newRepo();
    const a = r.commit(baseFiles(), "A");
    const b = r.commit({ "content/public/en/gout/overview.md": md({ title: "Published edit" }) }, "B");
    const state = newState(buildAt(r.gitDir, b), b);
    // Someone with a stale clone at A commits, then `git pull` (merge) and pushes.
    r.git(["checkout", "-q", "-b", "local", a]);
    r.commit({ "README.md": "local change" }, "L");
    r.git(["merge", "-q", "--no-edit", "-m", "pull", "main"]);
    const m = r.git(["rev-parse", "HEAD"]);
    assert.ok(checkState(buildAt(r.gitDir, m), state).length > 0, "same or lower version with a different manifest must be refused");
  });
  it("rejects symlinks committed to git", () => {
    const r = newRepo();
    r.commit(baseFiles(), "base");
    execFileSync("ln", ["-s", "/etc/passwd", join(r.dir, "content/public/en/gout/evil.md")]);
    const c = r.commit({}, "symlink");
    assert.ok(buildAt(r.gitDir, c).issues.errors.some((i) => i.rule === "path.mode"));
  });
});

describe("cli", () => {
  it("validates this repository's own content tree without errors", () => {
    const out = execFileSync("node", [join(ROOT, "src/cli.ts"), "validate", ROOT], { encoding: "utf8" });
    assert.match(out, /^0 error\(s\)/m);
  });
  it("ci-check refuses pending, failed, empty and unknown", () => {
    const check = (input: string) => {
      try {
        execFileSync("node", [join(ROOT, "src/cli.ts"), "ci-check", "--require", "validate"], { input, stdio: "pipe" });
        return true;
      } catch {
        return false;
      }
    };
    const runs = (r: object[]) => JSON.stringify({ total_count: r.length, check_runs: r });
    assert.equal(check(runs([{ name: "validate", status: "completed", conclusion: "success" }])), true);
    assert.equal(check(runs([{ name: "validate", status: "in_progress", conclusion: null }])), false);
    assert.equal(check(runs([{ name: "validate", status: "completed", conclusion: "failure" }])), false);
    assert.equal(check(runs([{ name: "other", status: "completed", conclusion: "success" }])), false);
    assert.equal(check(runs([])), false);
    assert.equal(check("rate limited"), false);
  });
  it("phl review never downgrades medical and can target single files", () => {
    const r = newRepo();
    r.commit({ ...baseFiles(), "content/public/en/gout/diet.md": md({ title: "Diet" }) }, "base");
    const cli = (...a: string[]) => execFileSync("node", [join(ROOT, "src/cli.ts"), "review", r.dir, "content/public/en", ...a, "--date", "2026-06-01"], { encoding: "utf8" });
    const entries = () => JSON.parse(readFileSync(join(r.dir, "content/public/en/reviews.json"), "utf8")) as { path: string; by: string }[];
    cli("--by", "medical", "--file", "gout/overview.md");
    assert.deepEqual(entries().map((e) => [e.path, e.by]), [["gout/overview.md", "medical"]]);
    cli("--by", "owner");
    assert.deepEqual(entries().map((e) => [e.path, e.by]), [["gout/diet.md", "owner"], ["gout/overview.md", "medical"]]);
    cli("--by", "medical", "--file", "gout/diet.md");
    assert.deepEqual(entries().map((e) => [e.path, e.by]), [["gout/diet.md", "medical"], ["gout/overview.md", "medical"]]);
  });
  it("prints the share link", () => {
    const out = execFileSync("node", [join(ROOT, "src/cli.ts"), "link", "public.en"], { encoding: "utf8", env: { ...process.env, LIB_APP_ORIGIN: "" } });
    assert.ok(out.trim().endsWith("/health/lib#p=public.en"));
  });
});
