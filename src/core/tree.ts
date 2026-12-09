import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HEX40 } from "./util.ts";

/** Only these top-level directories are read; everything else in the repo is ignored. */
export const ROOTS = ["content", "third_party"];
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_FILES = 5000;

export interface SourceTree {
  /** Repo-relative POSIX path → raw bytes. Regular files only. */
  files: Map<string, Buffer>;
  /** Paths that are symlinks, submodules or other non-regular entries. */
  badEntries: string[];
  /** Set when the size or count limit was exceeded; files is then incomplete. */
  tooLarge?: string;
}

export interface History {
  /** Commit being published. */
  commit: string;
  /** Committer time of `commit`, epoch seconds. */
  time: number;
  /**
   * Version of a library = number of first-parent commits up to `commit` that
   * touched any of `paths`; plus the last such commit and its time.
   */
  versionOf(paths: string[]): { version: number; commit: string; time: number };
}

// ---------- working directory (CI validation, local checks) ----------

export function readDirTree(root: string): SourceTree {
  const tree: SourceTree = { files: new Map(), badEntries: [] };
  let total = 0;
  const walk = (rel: string): void => {
    const abs = join(root, rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      tree.badEntries.push(rel);
    } else if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) walk(rel ? `${rel}/${name}` : name);
    } else if (st.isFile()) {
      total += st.size;
      if (tree.files.size >= MAX_FILES || total > MAX_TOTAL_BYTES) {
        tree.tooLarge = `more than ${MAX_FILES} files or ${MAX_TOTAL_BYTES} bytes`;
        return;
      }
      tree.files.set(rel, readFileSync(abs));
    } else {
      tree.badEntries.push(rel);
    }
  };
  for (const r of ROOTS) walk(r);
  return tree;
}

// ---------- git (publishing) ----------

export class GitRepo {
  readonly gitDir: string;
  constructor(gitDir: string) {
    this.gitDir = gitDir;
  }

  git(args: string[], input?: string): string {
    return execFileSync("git", ["-c", "safe.directory=*", "--git-dir", this.gitDir, ...args], {
      encoding: "utf8",
      input,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }

  resolveCommit(commit: string): string {
    if (!HEX40.test(commit)) throw new Error("commit must be a full 40-hex SHA");
    const type = this.git(["cat-file", "-t", commit]).trim();
    if (type !== "commit") throw new Error(`${commit} is not a commit`);
    return commit;
  }

  readTree(commit: string): SourceTree {
    const tree: SourceTree = { files: new Map(), badEntries: [] };
    const out = this.git(["ls-tree", "-r", "-z", "--full-tree", "-l", commit, "--", ...ROOTS]);
    const blobs: { path: string; sha: string; size: number }[] = [];
    for (const entry of out.split("\0")) {
      if (!entry) continue;
      const tab = entry.indexOf("\t");
      const [mode, type, sha, size] = entry.slice(0, tab).split(/\s+/);
      const path = entry.slice(tab + 1);
      if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
        tree.badEntries.push(path);
        continue;
      }
      blobs.push({ path, sha: sha!, size: Number(size) });
    }
    const total = blobs.reduce((a, b) => a + b.size, 0);
    if (blobs.length > MAX_FILES || total > MAX_TOTAL_BYTES) {
      tree.tooLarge = `${blobs.length} files, ${total} bytes`;
      return tree;
    }
    if (blobs.length === 0) return tree;
    const res = spawnSync("git", ["-c", "safe.directory=*", "--git-dir", this.gitDir, "cat-file", "--batch"], {
      input: blobs.map((b) => b.sha).join("\n") + "\n",
      maxBuffer: MAX_TOTAL_BYTES * 2,
    });
    if (res.status !== 0) throw new Error(`git cat-file failed: ${res.stderr.toString()}`);
    const buf = res.stdout;
    let pos = 0;
    for (const b of blobs) {
      const nl = buf.indexOf(10, pos);
      const header = buf.subarray(pos, nl).toString();
      const [sha, type, size] = header.split(" ");
      if (sha !== b.sha || type !== "blob") throw new Error(`unexpected cat-file header: ${header}`);
      const n = Number(size);
      tree.files.set(b.path, Buffer.from(buf.subarray(nl + 1, nl + 1 + n)));
      pos = nl + 1 + n + 1;
    }
    return tree;
  }

  history(commit: string): History {
    const time = Number(this.git(["show", "-s", "--format=%ct", commit]).trim());
    return {
      commit,
      time,
      versionOf: (paths: string[]) => {
        const count = Number(this.git(["rev-list", "--count", "--first-parent", commit, "--", ...paths]).trim());
        const last = this.git(["rev-list", "-1", "--first-parent", commit, "--", ...paths]).trim();
        if (!count || !HEX40.test(last)) throw new Error(`no history for ${paths.join(", ")}`);
        const t = Number(this.git(["show", "-s", "--format=%ct", last]).trim());
        return { version: count, commit: last, time: t };
      },
    };
  }
}
