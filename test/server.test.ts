import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createLibraryServer } from "../src/server/app.ts";
import { Counters } from "../src/server/counters.ts";
import { clientKey, RateLimiter } from "../src/server/ratelimit.ts";
import { Store } from "../src/server/store.ts";
import { canonicalJson, sha256 } from "../src/core/util.ts";
import { tempDir } from "./helpers.ts";

const C1 = "1".repeat(40);
const C2 = "2".repeat(40);

function blob(pub: string, bytes: Buffer): string {
  const h = sha256(bytes);
  mkdirSync(join(pub, "blobs", h.slice(0, 2)), { recursive: true });
  writeFileSync(join(pub, "blobs", h.slice(0, 2), h), bytes);
  return h;
}

function release(pub: string, commit: string, packs: object[]): void {
  mkdirSync(join(pub, "releases", commit), { recursive: true });
  writeFileSync(join(pub, "releases", commit, "index.json"), canonicalJson({ format: 1, packs }));
}

function point(pub: string, target: string): void {
  const tmp = join(pub, "current.tmp");
  symlinkSync(target, tmp);
  renameSync(tmp, join(pub, "current"));
}

let pub: string;
let base: string;
let clock = 1_000_000;
const lines: string[] = [];
const errors: string[] = [];
let manifest: string;
let bundle: string;
let server: ReturnType<typeof createLibraryServer>;
let limiter: RateLimiter;

before(async () => {
  pub = tempDir("phl-pub-");
  mkdirSync(join(pub, "releases"));
  manifest = blob(pub, Buffer.from('{"m":1}'));
  bundle = blob(pub, Buffer.from('{"b":1}'));
  release(pub, C1, [{ id: "public.en", kind: "public", status: "active", manifest: { sha256: manifest }, bundle: { sha256: bundle } }]);
  point(pub, `releases/${C1}`);
  limiter = new RateLimiter(() => clock);
  server = createLibraryServer({
    store: new Store(pub, () => clock),
    counters: new Counters((l) => lines.push(l), () => clock),
    limiter,
    postOrigins: ["https://app.example"],
    logError: (route, err) => errors.push(`${route}:${err}`),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/h/1/lib`;
});
after(() => {
  server.close();
  rmSync(pub, { recursive: true, force: true });
});

const IP = { "cf-connecting-ip": "203.0.113.9" };
async function req(path: string, init: RequestInit = {}) {
  clock += 1500; // let the store re-read the link
  return fetch(base + path, { ...init, headers: { ...IP, ...(init.headers as object) } });
}
function marker(r: Response) {
  assert.equal(r.headers.get("x-zu-lib"), "1", `marker missing on ${r.status}`);
  assert.match(r.headers.get("access-control-expose-headers") ?? "", /x-zu-lib/);
}

describe("public routes", () => {
  it("serves /index with ETag, CORS * and no Vary", async () => {
    const r = await req("/index");
    assert.equal(r.status, 200);
    marker(r);
    assert.equal(r.headers.get("access-control-allow-origin"), "*");
    assert.equal(r.headers.get("vary"), null);
    assert.equal(r.headers.get("access-control-allow-credentials"), null);
    assert.equal(r.headers.get("set-cookie"), null);
    const etag = r.headers.get("etag")!;
    assert.equal(etag, `"${sha256(Buffer.from(await r.arrayBuffer()))}"`);
    const r304 = await req("/index", { headers: { "if-none-match": etag } });
    assert.equal(r304.status, 304);
    marker(r304);
  });
  it("serves blobs immutably and rejects bad hashes", async () => {
    const r = await req(`/b/${bundle}`);
    assert.equal(r.status, 200);
    marker(r);
    assert.equal(r.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(r.headers.get("content-disposition"), "attachment");
    assert.equal(sha256(Buffer.from(await r.arrayBuffer())), bundle);
    const bad = await req("/b/../../etc/passwd");
    assert.ok([400, 404].includes(bad.status));
    marker(bad);
    const upper = await req(`/b/${bundle.toUpperCase()}`);
    assert.equal(upper.status, 400);
    marker(upper);
    const unknown = await req(`/b/${"0".repeat(64)}`);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { err: "unknown" });
    marker(unknown);
  });
  it("answers 404 unknown with the marker for unknown routes and methods", async () => {
    for (const [p, m] of [["/nope", "GET"], ["/index", "POST"], ["/admin", "GET"], ["/../index", "GET"]] as const) {
      const r = await req(p, { method: m });
      assert.equal(r.status, 404, p);
      marker(r);
      assert.equal(r.headers.get("cache-control"), "no-store");
    }
  });
  it("answers /open with 503 down for any method, never 404", async () => {
    for (const m of ["POST", "GET", "PUT", "DELETE"]) {
      const r = await req("/open", { method: m, headers: { origin: "https://app.example" }, body: m === "POST" || m === "PUT" ? "{}" : undefined });
      assert.equal(r.status, 503, m);
      marker(r);
      assert.deepEqual(await r.json(), { err: "down" });
      assert.equal(r.headers.get("vary"), "Origin");
      assert.equal(r.headers.get("access-control-allow-origin"), "https://app.example");
    }
    const other = await req("/open", { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" });
    assert.equal(other.headers.get("access-control-allow-origin"), null);
  });
  it("answers preflight with 204 and the marker", async () => {
    const r = await req("/open", { method: "OPTIONS", headers: { origin: "https://app.example", "access-control-request-method": "POST" } });
    assert.equal(r.status, 204);
    marker(r);
  });
  it("answers 413 for large bodies with the marker", async () => {
    const r = await req("/open", { method: "POST", body: "x".repeat(5000) });
    assert.equal(r.status, 413);
    marker(r);
  });
  it("rate-limits /index with 429, Retry-After and the marker, but never /ping", async () => {
    const ip = { "cf-connecting-ip": "198.51.100.7" };
    let last: Response | undefined;
    for (let i = 0; i < 61; i++) last = await fetch(`${base}/index`, { headers: ip });
    assert.equal(last!.status, 429);
    marker(last!);
    assert.ok(Number(last!.headers.get("retry-after")) > 0);
    for (let i = 0; i < 70; i++) assert.equal((await fetch(`${base}/ping`, { headers: ip })).status, 200);
  });
  it("answers an unknown Expect header with the marker", async () => {
    const port = (server.address() as AddressInfo).port;
    const text = await new Promise<string>((resolve) => {
      let buf = "";
      const s = connect(port, "127.0.0.1", () => s.write("GET /h/1/lib/index HTTP/1.1\r\nHost: x\r\nExpect: foo\r\nConnection: close\r\n\r\n"));
      s.on("data", (d) => (buf += d));
      s.on("close", () => resolve(buf));
    });
    assert.match(text, /^HTTP\/1\.1 417/);
    assert.match(text, /X-Zu-Lib: 1/i);
  });
  it("answers malformed HTTP with a raw 400 carrying the marker", async () => {
    const port = (server.address() as AddressInfo).port;
    const text = await new Promise<string>((resolve) => {
      let buf = "";
      const s = connect(port, "127.0.0.1", () => s.write("GARBAGE\r\n\r\n"));
      s.on("data", (d) => (buf += d));
      s.on("close", () => resolve(buf));
    });
    assert.match(text, /^HTTP\/1\.1 400/);
    assert.match(text, /X-Zu-Lib: 1/);
  });
});

describe("integrity", () => {
  it("picks up a switched release without a restart", async () => {
    const m2 = blob(pub, Buffer.from('{"m":2}'));
    release(pub, C2, [{ id: "public.en", kind: "public", status: "active", manifest: { sha256: m2 }, bundle: { sha256: bundle } }]);
    point(pub, `releases/${C2}`);
    const r = await req("/index");
    assert.match(await r.text(), new RegExp(m2));
  });
  const broken: [string, () => void][] = [
    ["missing current", () => unlinkSync(join(pub, "current"))],
    ["absolute link", () => point(pub, join(pub, "releases", C1))],
    ["empty catalog", () => {
      release(pub, C2, []);
      point(pub, `releases/${C2}`);
    }],
    ["withdrawn-only catalog", () => {
      release(pub, C2, [{ id: "public.en", kind: "public", status: "withdrawn" }]);
      point(pub, `releases/${C2}`);
    }],
    ["missing referenced blob", () => {
      release(pub, C2, [{ id: "public.en", kind: "public", status: "active", manifest: { sha256: "e".repeat(64) }, bundle: { sha256: bundle } }]);
      point(pub, `releases/${C2}`);
    }],
  ];
  for (const [name, breakIt] of broken) {
    it(`answers 503 everywhere except /ping on: ${name}`, async () => {
      breakIt();
      clock += 61_000;
      for (const p of ["/index", `/b/${bundle}`, "/nope"]) {
        const r = await req(p);
        assert.equal(r.status, 503, p);
        marker(r);
        assert.deepEqual(await r.json(), { err: "down" });
      }
      const ping = await req("/ping");
      assert.equal(ping.status, 200);
      assert.deepEqual(await ping.json(), { ok: true, intact: false });
      release(pub, C1, [{ id: "public.en", kind: "public", status: "active", manifest: { sha256: manifest }, bundle: { sha256: bundle } }]);
      point(pub, `releases/${C1}`);
      assert.equal((await req("/index")).status, 200);
    });
  }
  it("answers 503 (not 500) for a malformed catalog", async () => {
    mkdirSync(join(pub, "releases", C2), { recursive: true });
    writeFileSync(join(pub, "releases", C2, "index.json"), '{"format":1,"packs":[null]}');
    point(pub, `releases/${C2}`);
    const r = await req("/index");
    assert.equal(r.status, 503);
    point(pub, `releases/${C1}`);
    assert.equal((await req("/index")).status, 200);
  });
  it("answers 410 for purged blobs within a second", async () => {
    writeFileSync(join(pub, "purged"), `${"d".repeat(64)}\n`);
    const r = await req(`/b/${"d".repeat(64)}`);
    assert.equal(r.status, 410);
    marker(r);
    rmSync(join(pub, "purged"));
  });
});

describe("logging", () => {
  it("writes only hourly totals with no request data", async () => {
    clock += 3_600_000;
    await fetch(`${base}/ping`);
    await req("/index");
    const all = [...lines, ...errors].join("\n");
    assert.ok(lines.length >= 1);
    for (const secret of ["203.0.113.9", "198.51.100.7", bundle, manifest, "public.en", "evil"]) assert.ok(!all.includes(secret), secret);
    const parsed = JSON.parse(lines[0]!);
    assert.deepEqual(Object.keys(parsed), ["t", "index", "index304", "blob", "open", "slow", "noip", "err5xx"]);
  });
  it("buckets IPv6 per /64", () => {
    assert.equal(clientKey("2001:db8:1:2:3:4:5:6"), clientKey("2001:db8:1:2:ffff::1"));
    assert.notEqual(clientKey("2001:db8:1:2::1"), clientKey("2001:db8:1:3::1"));
    assert.equal(clientKey("not an ip"), undefined);
    assert.equal(clientKey("::ffff:192.0.2.1"), "192.0.2.1");
    assert.equal(clientKey("2001:db8:1:2::192.0.2.1"), clientKey("2001:db8:1:2::1"));
  });
  it("keeps per-client limits when the limiter map is full", () => {
    let t = 0;
    const l = new RateLimiter(() => t);
    for (let i = 0; i < 61; i++) l.hit("index", "victim", 60);
    for (let i = 0; i < 200_001; i++) l.hit("index", `c${i}`, 60);
    assert.ok(l.hit("index", "victim", 60) > 0, "victim is still limited");
  });
});
