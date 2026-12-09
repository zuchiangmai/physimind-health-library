// Creates a source repository for the publish.sh end-to-end test.
// Usage: node make-repo.ts <dir> <step>   (step 1: base, 2: edit, 3: branch-only commit)
import { TestRepo, baseFiles, md } from "../helpers.ts";
import { cpSync } from "node:fs";

const [dir, step] = process.argv.slice(2);
if (!dir || !step) throw new Error("usage: make-repo.ts <dir> <step>");
const r = new TestRepo();
const c1 = r.commit(baseFiles(), "base");
let out = [c1];
if (Number(step) >= 2) out.push(r.commit({ "content/public/en/gout/overview.md": md({ title: "Edited overview" }) }, "edit"));
r.git(["checkout", "-q", "-b", "unmerged"]);
out.push(r.commit({ "content/public/en/gout/overview.md": md({ title: "Never merged" }) }, "branch only"));
r.git(["checkout", "-q", "main"]);
cpSync(r.dir, dir, { recursive: true });
r.cleanup();
process.stdout.write(out.join(" ") + "\n");
