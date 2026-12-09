import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BuildResult } from "./build.ts";
import { canonicalJson, sha256 } from "./util.ts";

/** Server-side high-water state (state/versions.json). Only a guard: versions come from git. */
export interface State {
  commit: string;
  packs: Record<string, { version: number; status: string; manifest: string | null }>;
}

export function parseState(text: string | undefined): State | undefined {
  if (!text) return undefined;
  const s = JSON.parse(text) as State;
  if (typeof s.commit !== "string" || typeof s.packs !== "object" || s.packs === null) throw new Error("bad state file");
  return s;
}

/**
 * Refuse anything that would make a version go backwards, or give one
 * version two different manifests.
 */
export function checkState(result: BuildResult, old: State | undefined): string[] {
  if (!old) return [];
  const problems: string[] = [];
  for (const [id, o] of Object.entries(old.packs)) {
    if (o.status === "active" && !result.packs.some((p) => p.id === id)) {
      problems.push(`${id}: the library disappeared. Withdraw it first (status: withdrawn in library.json) so clients get a tombstone; delete it only after 30 days`);
    }
  }
  for (const p of result.packs) {
    const o = old.packs[p.id];
    if (!o) continue;
    if (p.version < o.version) problems.push(`${p.id}: version ${p.version} is lower than the published ${o.version} (publishing an older commit? roll back with a revert commit instead)`);
    else if (p.version === o.version && (p.manifest ?? null) !== o.manifest) {
      problems.push(`${p.id}: version ${p.version} would get a different manifest than before (builder output changed?). Land a commit that touches this library to bump its version`);
    }
  }
  return problems;
}

export function newState(result: BuildResult, commit: string, old?: State): State {
  // Keep the high-water mark of libraries that are gone (withdrawn and deleted).
  const packs: State["packs"] = { ...(old?.packs ?? {}) };
  for (const p of result.packs) packs[p.id] = { version: p.version, status: p.status, manifest: p.manifest ?? null };
  return { commit, packs: Object.fromEntries(Object.entries(packs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) };
}

export function blobPath(root: string, hash: string): string {
  return join(root, hash.slice(0, 2), hash);
}

/** Write out/blobs/<aa>/<sha>, out/release/{index.json,release.json}, out/versions.json. */
export function writeOutput(outDir: string, result: BuildResult, commit: string, old?: State): void {
  if (!result.index) throw new Error("no index to write");
  for (const [hash, bytes] of result.blobs) {
    if (sha256(bytes) !== hash) throw new Error("blob hash mismatch");
    mkdirSync(join(outDir, "blobs", hash.slice(0, 2)), { recursive: true });
    writeFileSync(blobPath(join(outDir, "blobs"), hash), bytes);
  }
  mkdirSync(join(outDir, "release"), { recursive: true });
  writeFileSync(join(outDir, "release", "index.json"), result.index);
  const release = {
    commit,
    generated: result.generated,
    index: sha256(result.index),
    packs: result.packs.map((p) => ({ id: p.id, version: p.version, status: p.status, listed: p.listed, manifest: p.manifest ?? null, bundle: p.bundle ?? null })),
  };
  writeFileSync(join(outDir, "release", "release.json"), canonicalJson(release));
  writeFileSync(join(outDir, "versions.json"), canonicalJson(newState(result, commit, old)));
}
