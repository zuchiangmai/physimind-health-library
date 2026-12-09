import { Counters } from "./counters.ts";
import { createLibraryServer } from "./app.ts";
import { Store } from "./store.ts";

const pubDir = process.env.PUB_DIR ?? "/pub";
const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? "127.0.0.1";
const postOrigins = (process.env.LIB_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const write = (line: string) => process.stdout.write(`${line}\n`);
const counters = new Counters(write);
const store = new Store(pubDir);
const server = createLibraryServer({
  store,
  counters,
  postOrigins,
  logError: (route, err) => write(JSON.stringify({ t: new Date().toISOString(), route, err })),
});

setInterval(() => counters.roll(), 60_000).unref();
// Startup summary: configuration only, no secrets (there are none in phase 1).
const snap = store.get();
write(JSON.stringify({ t: new Date().toISOString(), start: true, port, postOrigins: postOrigins.length, intact: snap.intact, ...(snap.intact ? {} : { reason: snap.reason }) }));
setInterval(() => {
  const s = store.get();
  if (!s.intact) write(JSON.stringify({ t: new Date().toISOString(), intact: false, reason: s.reason }));
}, 60_000).unref();
server.listen(port, host);

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    counters.roll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
