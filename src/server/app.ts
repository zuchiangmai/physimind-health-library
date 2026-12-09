import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { HEX64 } from "../core/util.ts";
import { Counters } from "./counters.ts";
import { clientKey, RateLimiter } from "./ratelimit.ts";
import { Store } from "./store.ts";

export const BASE = "/h/1/lib";
const MAX_BODY = 4096;
const LIMITS = { index: 60, blob: 600 };
const EXPOSE = "etag, retry-after, x-zu-lib";
const BLOB_PATH = new RegExp(`^${BASE}/b/([^/]+)$`);

export interface AppOptions {
  store: Store;
  counters: Counters;
  limiter?: RateLimiter;
  /** Origins allowed to call POST routes (later phase). Public GETs always answer `*`. */
  postOrigins?: string[];
  /** Error-line writer. Receives only a route name and an error code. */
  logError?: (route: string, err: string) => void;
}

type Res = ServerResponse;

/** Headers every response carries, set before anything else can fail. */
function baseHeaders(res: Res, req: IncomingMessage, postRoute: boolean, origins: string[]): void {
  res.setHeader("X-Zu-Lib", "1");
  res.setHeader("Access-Control-Expose-Headers", EXPOSE);
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (postRoute) {
    res.setHeader("Vary", "Origin");
    const origin = req.headers.origin;
    if (typeof origin === "string" && origins.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
}

function send(res: Res, status: number, body: Buffer | string | null, headers: Record<string, string> = {}, head = false): void {
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  if (body === null) {
    res.writeHead(status);
    res.end();
    return;
  }
  const buf = typeof body === "string" ? Buffer.from(body) : body;
  res.setHeader("Content-Length", String(buf.length));
  res.writeHead(status);
  res.end(head ? undefined : buf);
}

function error(res: Res, status: number, err: string, extra: Record<string, string> = {}, head = false): void {
  send(res, status, JSON.stringify({ err }), { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra }, head);
}

export function createHandler(opts: AppOptions): (req: IncomingMessage, res: Res) => void {
  const { store, counters } = opts;
  const limiter = opts.limiter ?? new RateLimiter();
  const origins = opts.postOrigins ?? [];
  const logError = opts.logError ?? (() => {});

  return (req, res) => {
    const rawUrl = req.url ?? "";
    const path = rawUrl.split("?")[0]!;
    const method = req.method ?? "";
    const isOpen = path === `${BASE}/open`;
    let route = "other";
    try {
      baseHeaders(res, req, isOpen, origins);
      req.resume(); // never read bodies in phase 1
      const len = Number(req.headers["content-length"] ?? 0);
      if (!Number.isFinite(len) || len > MAX_BODY) {
        res.setHeader("Connection", "close");
        return error(res, 413, "big");
      }
      const head = method === "HEAD";
      const get = method === "GET" || head;

      if (method === "OPTIONS") {
        return send(res, 204, null, {
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "content-type",
          "Access-Control-Max-Age": "600",
          "Cache-Control": "no-store",
        });
      }

      if (path === `${BASE}/ping`) {
        route = "ping";
        if (!get) return error(res, 404, "unknown", {}, head);
        const intact = store.get().intact;
        return send(res, 200, JSON.stringify({ ok: true, intact }), { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, head);
      }

      // Every image registers /open. Until invite codes ship it is a fixed 503 for any method.
      if (isOpen) {
        route = "open";
        counters.inc("open");
        return error(res, 503, "down", { "Retry-After": "86400" }, head);
      }

      const client = clientKey(req.headers["cf-connecting-ip"]);
      if (!client) counters.inc("noip");
      const who = client ?? "unknown";

      const snap = store.get();
      if (!snap.intact) {
        route = "integrity";
        return error(res, 503, "down", { "Retry-After": "60" }, head);
      }

      if (path === `${BASE}/index`) {
        route = "index";
        if (!get) return error(res, 404, "unknown", {}, head);
        const wait = limiter.hit("index", who, LIMITS.index);
        if (wait) {
          counters.inc("slow");
          return error(res, 429, "slow", { "Retry-After": String(wait) }, head);
        }
        const common = { ETag: snap.etag, "Cache-Control": "public, max-age=300" };
        const inm = req.headers["if-none-match"];
        if (typeof inm === "string" && inm.split(",").map((s) => s.trim().replace(/^W\//, "")).includes(snap.etag)) {
          counters.inc("index304");
          return send(res, 304, null, common);
        }
        counters.inc("index");
        return send(res, 200, snap.index, { ...common, "Content-Type": "application/json; charset=utf-8" }, head);
      }

      const m = BLOB_PATH.exec(path);
      if (m) {
        route = "blob";
        if (!get) return error(res, 404, "unknown", {}, head);
        const wait = limiter.hit("blob", who, LIMITS.blob);
        if (wait) {
          counters.inc("slow");
          return error(res, 429, "slow", { "Retry-After": String(wait) }, head);
        }
        const hash = m[1]!;
        if (!HEX64.test(hash)) return error(res, 400, "bad", {}, head);
        if (snap.purged.has(hash)) return error(res, 410, "gone", {}, head);
        const file = store.blobPath(hash);
        let size: number;
        try {
          const st = statSync(file);
          if (!st.isFile()) throw new Error("not a file");
          size = st.size;
        } catch {
          return error(res, 404, "unknown", {}, head);
        }
        counters.inc("blob");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Length", String(size));
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        res.setHeader("ETag", `"${hash}"`);
        res.setHeader("Content-Disposition", "attachment");
        if (head) {
          res.writeHead(200);
          res.end();
          return;
        }
        const stream = createReadStream(file);
        stream.on("error", () => {
          logError("blob", "oops");
          res.destroy();
        });
        res.writeHead(200);
        stream.pipe(res);
        return;
      }

      return error(res, 404, "unknown", {}, head);
    } catch {
      counters.inc("err5xx");
      logError(route, "oops");
      if (!res.headersSent) {
        try {
          baseHeaders(res, req, isOpen, origins);
          error(res, 500, "oops");
        } catch {
          res.destroy();
        }
      } else res.destroy();
    }
  };
}

const RAW_400 = 'HTTP/1.1 400 Bad Request\r\nX-Zu-Lib: 1\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: etag, retry-after, x-zu-lib\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{"err":"bad"}';

export function createLibraryServer(opts: AppOptions): Server {
  const handler = createHandler(opts);
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, (req, res) => {
    handler(req, res);
  });
  // Malformed requests never reach the handler; answer them ourselves so the marker is present
  // and Node's default error path (which can log) is never used.
  // Requests with an Expect header other than 100-continue: Node would answer 417 itself,
  // without our headers. Answer it through the handler's error path instead.
  server.on("checkExpectation", (req, res) => {
    baseHeaders(res, req, (req.url ?? "").split("?")[0] === `${BASE}/open`, opts.postOrigins ?? []);
    req.resume();
    error(res, 417, "bad");
  });
  server.on("clientError", (_err, socket) => {
    if (socket.writable) socket.end(RAW_400);
    else socket.destroy();
  });
  return server;
}
