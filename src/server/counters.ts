/** Hourly totals only (deployment.md §4). Nothing request-derived is ever written. */
export const COUNTER_NAMES = ["index", "index304", "blob", "open", "slow", "noip", "err5xx"] as const;
export type CounterName = (typeof COUNTER_NAMES)[number];

export class Counters {
  private counts = new Map<CounterName, number>();
  private hour: number;
  private readonly write: (line: string) => void;
  private readonly now: () => number;

  constructor(write: (line: string) => void, now: () => number = Date.now) {
    this.write = write;
    this.now = now;
    this.hour = Math.floor(now() / 3_600_000);
  }

  inc(name: CounterName): void {
    this.roll();
    this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
  }

  /** Emit the finished hour's line if the hour has changed. */
  roll(): void {
    const h = Math.floor(this.now() / 3_600_000);
    if (h === this.hour) return;
    const line: Record<string, string | number> = { t: new Date(this.hour * 3_600_000).toISOString().replace(".000Z", "Z") };
    for (const n of COUNTER_NAMES) line[n] = this.counts.get(n) ?? 0;
    this.write(JSON.stringify(line));
    this.counts.clear();
    this.hour = h;
  }
}
