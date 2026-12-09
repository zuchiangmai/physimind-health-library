import { isIP } from "node:net";

/** Fixed one-minute windows, memory only. Keys are dropped when the window ends. */
export class RateLimiter {
  private window = 0;
  private counts = new Map<string, number>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Returns 0 if allowed, otherwise the seconds until the window ends. */
  hit(bucket: string, client: string, limit: number): number {
    const t = this.now();
    const w = Math.floor(t / 60_000);
    if (w !== this.window) {
      this.window = w;
      this.counts = new Map();
    }
    // Bounded memory without resetting everyone: once full, new clients share one bucket.
    let key = `${bucket}|${client}`;
    if (!this.counts.has(key) && this.counts.size >= 200_000) key = `${bucket}|overflow`;
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    if (n <= limit) return 0;
    return Math.max(1, Math.ceil(((w + 1) * 60_000 - t) / 1000));
  }
}

/** Client key from CF-Connecting-IP: IPv4 as is, IPv6 per /64. Undefined if absent or malformed. */
export function clientKey(header: string | string[] | undefined): string | undefined {
  if (typeof header !== "string") return undefined;
  const ip = header.trim();
  const v = isIP(ip);
  if (v === 4) return ip;
  if (v !== 6) return undefined;
  const lower = ip.toLowerCase();
  const mapped = /^(?:0{0,4}:){0,5}(?:::)?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower) ?? /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return mapped[1]!;
  let addr = lower;
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(addr);
  if (v4) {
    const n = v4.slice(1).map(Number);
    addr = addr.slice(0, v4.index) + ((n[0]! << 8) | n[1]!).toString(16) + ":" + ((n[2]! << 8) | n[3]!).toString(16);
  }
  const [head = "", tail = ""] = addr.split("::");
  const h = head ? head.split(":") : [];
  const t = addr.includes("::") ? (tail ? tail.split(":") : []) : [];
  const groups = addr.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
