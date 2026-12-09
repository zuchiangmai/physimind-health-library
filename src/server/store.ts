import { readFileSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { HEX40, HEX64, sha256 } from "../core/util.ts";

export type Snapshot =
  | { intact: true; index: Buffer; etag: string; target: string; purged: Set<string> }
  | { intact: false; reason: string };

const RELEASE_LINK = /^releases\/([0-9a-f]{40})$/;

/**
 * Reads the published release from the read-only pub directory:
 *   pub/current -> releases/<commit>   (relative symlink, switched atomically)
 *   pub/releases/<commit>/index.json
 *   pub/blobs/<aa>/<sha256>
 *   pub/purged                          (optional, one purged hash per line)
 * The service never creates or repairs any of this. Anything unexpected makes it not intact.
 */
export class Store {
  readonly pubDir: string;
  readonly blobsDir: string;
  private snap: Snapshot = { intact: false, reason: "not loaded" };
  private purgedKey = "";
  private lastLinkCheck = 0;
  private lastFullCheck = 0;
  private readonly now: () => number;

  constructor(pubDir: string, now: () => number = Date.now) {
    this.pubDir = pubDir;
    this.blobsDir = join(pubDir, "blobs");
    this.now = now;
  }

  /** Cheap: re-reads the symlink at most once per second, and re-verifies everything every 60 s. */
  get(): Snapshot {
    const t = this.now();
    if (t - this.lastLinkCheck >= 1000) {
      this.lastLinkCheck = t;
      let target: string | undefined;
      try {
        target = readlinkSync(join(this.pubDir, "current"));
      } catch {
        target = undefined;
      }
      const current = this.snap.intact ? this.snap.target : undefined;
      if (target !== current || t - this.lastFullCheck >= 60_000) {
        this.lastFullCheck = t;
        try {
          this.snap = this.load(target);
        } catch {
          this.snap = { intact: false, reason: "release unreadable" };
        }
      } else if (this.snap.intact) {
        // Purges take effect within a second, not a minute (purge.sh deletes the blob at once).
        const key = this.purgedStamp();
        if (key !== this.purgedKey) {
          try {
            this.snap = this.load(target);
          } catch {
            this.snap = { intact: false, reason: "release unreadable" };
          }
        }
      }
    }
    return this.snap;
  }

  private load(target: string | undefined): Snapshot {
    if (!target) return { intact: false, reason: "no current release" };
    if (!RELEASE_LINK.test(target)) return { intact: false, reason: "current is not a relative releases/<commit> link" };
    let index: Buffer;
    let parsed: { format?: unknown; packs?: { kind?: string; status?: string; manifest?: { sha256?: string }; bundle?: { sha256?: string } }[] };
    try {
      index = readFileSync(join(this.pubDir, target, "index.json"));
      parsed = JSON.parse(index.toString("utf8"));
    } catch {
      return { intact: false, reason: "index unreadable" };
    }
    if (parsed.format !== 1 || !Array.isArray(parsed.packs)) return { intact: false, reason: "index format" };
    if (!parsed.packs.every((p) => typeof p === "object" && p !== null)) return { intact: false, reason: "index format" };
    this.purgedKey = this.purgedStamp();
    const purged = this.readPurged();
    if (!parsed.packs.some((p) => p.kind === "public" && p.status === "active")) return { intact: false, reason: "no active public library" };
    for (const p of parsed.packs) {
      if (p.status !== "active") continue;
      for (const h of [p.manifest?.sha256, p.bundle?.sha256]) {
        if (typeof h !== "string" || !HEX64.test(h)) return { intact: false, reason: "index references a bad hash" };
        if (purged.has(h)) return { intact: false, reason: "index references a purged blob" };
        try {
          if (!statSync(this.blobPath(h)).isFile()) return { intact: false, reason: "referenced blob missing" };
        } catch {
          return { intact: false, reason: "referenced blob missing" };
        }
      }
    }
    return { intact: true, index, etag: `"${sha256(index)}"`, target, purged };
  }

  private purgedStamp(): string {
    try {
      const st = statSync(join(this.pubDir, "purged"));
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return "none";
    }
  }

  private readPurged(): Set<string> {
    const purged = new Set<string>();
    try {
      for (const line of readFileSync(join(this.pubDir, "purged"), "utf8").split("\n")) {
        const h = line.trim();
        if (HEX64.test(h)) purged.add(h);
      }
    } catch {
      // no purge list
    }
    return purged;
  }

  blobPath(hash: string): string {
    return join(this.blobsDir, hash.slice(0, 2), hash);
  }
}

export function isCommit(s: string): boolean {
  return HEX40.test(s);
}
