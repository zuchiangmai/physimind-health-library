# Deployment

Status: **v0.6.2 (2026-12-10), matches the phase-1 implementation**, aligned with the backend operator's proxy and deployment plan. Host-specific values are placeholders here (`<api-host>`, `<admin-host>`, `<lib-port>`, `<admin-port>`, `<backend-port>`); the real ones live in the operator's private runbook.

**Nothing here is executed without the owner's explicit order**, given in person at deploy time.

## 1. Topology

```
App (browser) ──HTTPS──> Cloudflare edge ──tunnel──> cloudflared (host)
   <api-host>  path ^/h/1/lib(/|$)  ──> 127.0.0.1:<lib-port>  (library: public listener)
   <api-host>  everything else       ──> 127.0.0.1:<backend-port>  (existing backend, unchanged)
   <admin-host>  (Cloudflare Access, whole host) ──> 127.0.0.1:<admin-port>  (library: admin listener, LATER PHASE only)
```

- **No nginx or caddy.** Routing is done by Cloudflare tunnel Public Hostname rules, configured in the Cloudflare dashboard.
- **Rule order matters:** the `/h/1/lib` path rule must sit **above** the existing catch-all rule for the API hostname.
- **Rollback:** delete the path rule. `/h/1/lib/*` then falls through to the backend, which answers `404 {"err":"unknown"}`.
- **Separation from the backend:** the library runs from its own directory and compose project, separate from the backend's compose. Each can be upgraded, rolled back and restarted independently.

## 2. Container

| Item | Value |
|---|---|
| Image | Built from this repo's `Dockerfile`: `node:24-alpine` plus `git` (the builder reads commits from a bare repo). Node runs the TypeScript sources directly (type stripping), so there is no build step. Pin the base image by digest. Published on Docker Hub as `jayden4sudo/physimind-health-library`; the `latest` tag is for discovery only. **A deployment runs and records `jayden4sudo/physimind-health-library@sha256:<digest>`, never a tag** |
| User | Non-root, uid 1000 |
| Root filesystem | Read-only; a `tmpfs` at `/tmp` |
| Volumes | **Phase 1: only `pub/` mounted read-only at `/pub`** (§3). Mount the whole directory, never the `current` symlink itself: a bind mount resolves a symlink once at container start, so later switches would be invisible |
| Ports | `127.0.0.1:<lib-port>:8080` (public). The admin port `127.0.0.1:<admin-port>:8081` comes in the later phase. Bound to loopback only (hard requirement, §2.1) |
| Capabilities | `cap_drop: [ALL]`, `no-new-privileges` |
| Health check | `node -e` script calling `GET /h/1/lib/ping` on the public port. The image has no `curl`. `/ping` is exempt from rate limits |
| Restart | `unless-stopped` |
| Logging | `json-file`, `max-size: 10m`, `max-file: 3` |
| Network | Its own compose network, separate from the backend's |
| Outbound network | **None** in phase 1, enforced by a `DOCKER-USER` rule (§7). Only `publish.sh` on the host fetches from GitHub. The later admin needs GitHub and the Access certs URL |

### 2.1 Hard requirements

These are deployment invariants. If any one of them fails, the deployment is wrong and must be rolled back.

1. **Loopback only.**
   - Container ports bind to `127.0.0.1`, never `0.0.0.0` or a public interface, and are never opened in a firewall.
   - The rate limiter trusts `CF-Connecting-IP` **only** because the sole client that can reach these ports is the local `cloudflared`. If a port were exposed, anyone could forge that header.
2. **One route per listener.**
   - The tunnel rule for `<api-host>` path `^/h/1/lib(/|$)` points **only** to the public port `<lib-port>`.
   - *(Later phase)* The admin port `<admin-port>` is reachable **only** through the `<admin-host>` hostname, which Cloudflare Access protects as a whole.
   - No other tunnel rule points at either port.
3. *(Later phase)* **Two admin checks, always.** The admin token is required **in addition to** Cloudflare Access; the service checks both on every admin request.
4. **The library's own configuration.** The service reads only its own `.env`. It never mounts or `env_file`s the backend's `.env`.
5. **No automatic state; integrity or 503.**
   - The service never creates, repairs or writes anything. `/pub` is read-only.
   - At startup, whenever `current` changes (checked every second) and every 60 seconds, it checks that `current` is a relative `releases/<commit>` link, the release's `index.json` parses with a supported `format`, it lists **at least one active public library**, and **every manifest and bundle it references exists**.
   - If any check fails, every route except `/ping` answers `503 down` and `/ping` reports `"intact": false` (api.md §2.3). A missing mount gives an empty directory, so it also answers `503`, never `404` or an empty catalog.
   - The later phase adds its database and an instance marker to these checks.
6. **Marker header.**
   - Every response from the service, errors, malformed requests and preflight included, carries `X-Zu-Lib: 1`, and CORS exposes it (api.md §1.1 rule 8).
   - The app treats a `404` as "revoked" only when the marker is present. A fall-through to the backend (a missing or misordered tunnel rule, or a rollback) therefore cannot revoke anything.

The post-deploy checks in §6 verify each of these.

**Configuration** comes from the library's own `.env` (mode 600). Phase 1 has **no secrets**.

| Variable | Purpose |
|---|---|
| `LIB_ORIGINS` | CORS origins for `POST` routes only: a fixed production list, maintained separately (§6). Unused in phase 1 except to answer `/open` preflights |
| `LIB_APP_ORIGIN` | App origin used in share links (`lib link`) |
| `PUB_DIR`, `PORT`, `HOST` | Set by the image (`/pub`, `8080`, `0.0.0.0` inside the container) |

Later phase: `LIB_ACCESS_TEAM`, `LIB_ACCESS_AUD`, `LIB_ADMIN_TOKEN_SHA256` (the owner generates the token; the server receives only its hash).

## 3. Storage (phase 1)

Everything lives under one root directory on the host, owned by uid 1000, mode 700, except `ops/` (owned by root, mode 755).

| Path | Contents | Served? |
|---|---|---|
| `pub/blobs/<aa>/<sha256>` | Public manifests and bundles, content-addressed, append-only. No precompression; Cloudflare compresses JSON | Yes, via `GET /b/<sha256>` |
| `pub/releases/<commit>/` | `index.json` and `release.json` of one published commit | `index.json` via `GET /index` |
| `pub/current` | **Relative** symlink `releases/<commit>` | — |
| `pub/purged` | Purged blob hashes, one per line (`ops/purge.sh`) | `410 gone` for these |
| `state/versions.json` | High-water guard: last published version and manifest per library | No |
| `state/publish.log` | Append-only: time, operator, commit; purges | No |
| `state/publish.lock` | `flock` lock for publish and purge | No |
| `git/` | Bare clone of the public repo (`main` only) | No |
| `ops/` | `publish.sh`, `purge.sh`, copied out of the deployed image (`docker cp`), root-owned, so they change only with the image | No |
| `publish.conf` | `LIB_IMAGE=jayden4sudo/physimind-health-library@sha256:<digest>` (the same digest the container runs; never a tag) and `LIB_PUBLIC_BASE=https://<public host>`. Root-owned | No |

- **Everything in `pub/` is reproducible from git** (§7): versions are derived from git history, and the build is byte-identical for the same commit.
- **Blob routing:** the blob handler accepts only a validated 64-hex hash and reads `pub/blobs/<aa>/<hash>`. No other path is ever built from request input.
- *(Later phase)* Authorized expert content goes to separate private storage, never under `pub/` and never in git (owner decision).

## 4. Logs: what is and is not recorded

This follows the owner's decision and the backend operator's checklist.

| Recorded | Not recorded |
|---|---|
| One line per hour: counts per route and outcome, e.g. `{"t":"2026-12-09T10:00:00Z","index":n,"index304":n,"blob":n,"open":n,"slow":n,"noip":n,"err5xx":n}` (phase 1; `open` counts the fixed `503`s) | Per-request access logs |
| Error lines: route name and error code, e.g. `{"route":"open","err":"oops","t":…}` | IP addresses, `CF-Connecting-IP`, user agents |
| Startup and config summary (no secrets) | Invite codes (plaintext or hash), request or response bodies |
| Publish log on the host (`state/publish.log`: time, operator, commit) | Library ids or blob hashes requested by the public, search terms (there is no search endpoint) |

- **`noip`** counts requests other than `/ping` that arrived without `CF-Connecting-IP`. `/ping` is excluded because the health check and local checks call it directly. A non-zero value means traffic is bypassing the tunnel, which should never happen.
- **`/ping`** is exempt from rate limiting, so the Docker health check never gets a `429`.
- **Rate-limit counters** are in memory only, keyed by `CF-Connecting-IP` (IPv6 per /64), and dropped after their window.
- **Code review rule:** a test asserts that no public handler calls the logger with request data. Logging is only possible through the counter module, so this can be checked.
- **Outside the container** (documented for the privacy statement; not controlled by this service):
  - The Cloudflare edge sees IP, path and time. It terminates TLS, so it can also see request bodies, including a future `/open` body. "Not logged" there is a default setting, not a technical guarantee.
  - The library and the signed backend share one hostname, so the edge can correlate them by IP and time. This is unavoidable while both use Cloudflare, and the privacy text must say so.
  - cloudflared logs the full URL of **failed** requests.
  - The contract keeps codes and health terms out of URLs for this reason (api.md §1.1).

## 5. Backup

- **Phase 1 has no server backups** (decided 2026-12-09). No `age`, no backup script, no cron, and no backup step in `publish.sh`.
- **Why that is safe:** everything served is reproducible from the public git repository. A lost server is rebuilt by running `publish.sh` on the current `main` commit. The versions come out identical because they are derived from git, so clients keep updating normally.
  - `state/versions.json` is only a guard. If it is lost, the next publish recreates it.
  - The publish log is history only.
- **What must hold:** `main` is never force-pushed or rewritten. This is enforced by a repository ruleset (owner decision, 2026-12-09): every change needs a pull request (no approvals required), and force-pushes and deleting `main` are blocked; `publish.sh` also detects a rewrite and refuses (§7).
- **App-side backup** is the app's concern, not this service's.
- **Later phase:** authorized expert content and invite-code hashes exist only on the server. Server backups return then, encrypted with `age` **inside the image**, not as a host package. Off-site backup stays out of scope (owner decision); until it is decided, a rebuilt instance keeps `/open` at `503` until experts have reissued their links.

## 6. What the backend operator and the owner need to do

1. **Create the directories** in §3 (uid 1000, mode 700; `ops/` root-owned 755). Write `.env` (mode 600) and `publish.conf` (root-owned).
2. **CORS origins:** *(later phase, when `/open` goes live)* set `LIB_ORIGINS` to exactly the production app origins. Maintain it separately, **not** copied from the backend's own CORS list, and with no local dev origins. Set `LIB_APP_ORIGIN=https://zuchiangmai.com`.
3. **Cloudflare dashboard (owner, or with the owner's authorization).** The order matters:
   1. Add the tunnel rule `<api-host>`, path `^/h/1/lib(/|$)` → `http://127.0.0.1:<lib-port>`, **above** the existing API rule.
   2. Add a Cache Rule for `/h/1/lib/b/*`: edge TTL **1 day**; the browser TTL respects the origin. Do not cache `/index` or anything else.
   3. Do **not** enable Logpush, Log Explorer or Instant Logs for these hosts. Do **not** enable WAF payload logging, or any rule that inspects or logs request bodies on the API host. The owner confirms this with a screenshot on deploy day.
   4. **URL purges** (package-format.md §6) are done by the owner in the dashboard. The server holds no Cloudflare token.
   5. *(Later phase)* The Access application and tunnel hostname for the admin.
4. **Egress:** the `DOCKER-USER` rule for the library's network (§7). Install **no** monitoring or alerting cron (owner decision).
5. **First publish** before the app calls the library: `publish.sh <commit>` (§7). Until then the service answers `503`, which the app treats as transient.
6. **Verify the hard requirements (§2.1):**
   - `ss -ltnp` shows `<lib-port>` only on `127.0.0.1`.
   - A public `404`, for example `GET /h/1/lib/b/<64 zeros>`, and a preflight `OPTIONS` both carry `X-Zu-Lib: 1`, and `Access-Control-Expose-Headers` includes `x-zu-lib`.
   - `GET /h/1/lib/index` answers `Access-Control-Allow-Origin: *` without `Vary: Origin`.
   - `POST /h/1/lib/open` answers `503 down` with the marker (phase 1).
   - `readlink pub/current` prints a relative `releases/<commit>`.
   - **At first deploy only**, before the app calls the library: stop the container and check that `/h/1/lib/ping` returns a tunnel error **without** the marker. This causes a few seconds of downtime, so never repeat it on a live service.
   - On a **scratch instance only**, on a different loopback port: start it with an empty `/pub` and check that every route except `/ping` answers `503` and `/ping` reports `"intact":false`.
   - `https://<api-host>/h/1/lib/admin…` answers `404`.
   - The `noip` counter stays at 0 (it excludes `/ping`).
   - The container log contains only startup, integrity and hourly counter lines: `grep` it for a test IP and a blob hash you requested and expect zero hits.

## 7. Publishing in phase 1 (owner decision: variant B)

Phase 1 has no admin listener, no Cloudflare Access application, no admin token and no database.

**Who runs it (owner decision):** the backend operator has a **standing authorization limited to running `publish.sh`** when the owner says "publish", with the **full 40-hex commit** the owner gives. If the owner only says "main", backend resolves the SHA and confirms it with the owner first; the script never accepts a branch name. The authorization covers no other server action.

**How it runs:** as the unprivileged deploy user, `bash <root>/ops/publish.sh <commit> [--accept-warnings]`.

- The script uses `sudo -n` **only** for `docker run --rm --network none --read-only --cap-drop ALL …` of the deployed image.
- **The host needs only** bash, git, curl, coreutils and `flock`. **No node and no `age`.** Everything that parses JSON or Markdown runs inside the image.

**Steps (`ops/publish.sh`):**

1. **Check the argument** before anything else sees it: exactly 40 lowercase hex characters. Take the `flock`.
2. **Fetch** `main` into the bare cache with a fixed refspec: read-only, no credentials, https only, no tags or submodules.
3. **Ancestry:** the commit must be on **`main`'s first-parent history** (`git rev-list --first-parent origin/main`). Fork-only and unmerged commits fail here, and so do commits inside a merged PR branch: they were never `main`'s state, and their version count would follow the branch.
   - **Rewrite check:** the last published commit (recorded in `state/versions.json`) must be an ancestor of, or equal to, the new commit. The `main` ruleset already blocks force-pushes; this check is defence in depth, for example if the ruleset is bypassed or disabled. The bare cache keeps the old objects, so the check still works after the old history has vanished from GitHub. It also refuses publishing an older commit.
4. **CI:** fetch the commit's check runs from the public GitHub API (no credentials). The image's `phl ci-check` requires every run completed and successful, including `validate`. **Unknown, pending, rate-limited or failed all mean refuse.**
5. **Build** with the deployed image's builder, offline (`--network none`), reading the commit from the bare repo **as data**; no code from the repo is executed. All validator rules apply. Warnings refuse the build unless `--accept-warnings` is given, and the log records which.
   - **Versions are derived from git:** a library's version is the number of first-parent commits on `main` up to this commit that touched its inputs (its directory, `content/public/topics.json` for public libraries, and `third_party/`). `published` and `source.commit` come from the last such commit.
   - So the same commit always produces **byte-identical** blobs, index and versions. A test proves this (`test/publish.test.ts`, `test/e2e/publish-e2e.sh`).
   - **Guard:** the build refuses if any library's version would be lower than in `state/versions.json`, if the same version would get a different manifest, or if an active library disappeared without first being withdrawn (clients would otherwise only notice through the absent rule). The state keeps the high-water mark of deleted libraries.
6. **Install blobs** append-only. An existing blob must be byte-identical, and a hash listed in `pub/purged` is never published again.
7. **Install the release** `releases/<commit>/`. If it already exists, the new build must match it byte for byte; republishing a commit is idempotent.
8. **Write `state/versions.json`** durably, then **switch**: `ln -s releases/<commit> current.tmp && mv -T current.tmp current`. The service sees the new release within a second; no restart.
9. **Log** the time, operator and commit to `state/publish.log`.

**Rules:**

- **All changes to `main` go through a PR** (enforced by the ruleset). Any of GitHub's merge, squash or rebase buttons keeps `main`'s first-parent history, which version counting relies on.
- **Rollback** is a revert commit on `main`, published like any other. Publishing an older commit is refused by the guard, because its versions are lower and clients would ignore them. Pointing `current` back by hand is not allowed.
- **If `main` was rewritten** (the rewrite check refuses): fix it with a **forward commit** and never publish around it. On a clone, check out the last published commit, merge the current `main` into it (so the last published commit is the **first** parent and version counting continues), and push the result to `main` as a fast-forward. This needs the owner to bypass or briefly disable the ruleset for that one push: merging it through a PR would make the rewritten `main` the first parent again, and publishing would keep refusing. Then publish the merge commit. The high-water check still refuses if any library's version would go down.
- **Rebuilding a lost server:** create the directories and run `publish.sh` on the current `main` commit. The output is identical to what was served.
- **Related tools:**
  - `phl link <pack> [--svg <file>]` prints a share link and writes an SVG QR code;
  - `ops/purge.sh <file sha256>` implements package-format.md §6: it refuses unless the current catalog already lists the hash in `withdrawnFiles`, removes every bundle and manifest that contains the file, adds them to `pub/purged`, and prints the URLs for the owner's Cloudflare purge.
- **Egress:** the library's compose network gets a `DOCKER-USER` rule that allows only established connections, so the service cannot open outbound connections.
- **Monitoring:** **no alerting for now** (owner decision). `/ping` reports `intact`, and the hourly log line includes `err5xx` and `noip`, so someone checking by hand can see problems.

### 7.1 Published images

The image is built from a `main` commit with green CI, for `linux/amd64` (the server is x86_64), and pushed to Docker Hub as `jayden4sudo/physimind-health-library` with two tags: `latest` and `sha-<first 12 hex of the commit>`. The image also carries the labels `org.opencontainers.image.revision=<commit>` and `org.opencontainers.image.source`.

| Date | Commit (`main`) | Tag | Digest | Notes |
|---|---|---|---|---|
| 2026-12-09 | `515eea5f2251e5a10210e8c4912ed0ad8728af01` | `sha-515eea5f2251` | `sha256:8ff3de0df88fb62d063f970328336ce2196b1c38e526f3d2bcd0e7252f7f44d7` | First image. `publish.sh` stages under the root-owned root, so publishing fails; superseded |
| 2026-12-09 | `5b92d3766285b73700bb09a2391ae43d0b6820d8` | `sha-5b92d3766285`, `latest` | `sha256:fcf8a31e143666523c831db843f99eefd6129f3f604b71180f4ee3338146537c` | Stage directory under `state/` |

**Provenance limits (phase 1):**
- These images were built and pushed from the owner's workstation, not by CI. The labels and this table record which commit each digest came from, but nobody else can verify that independently, and the build is not byte-reproducible (base image layers and package installs change over time).
- **Recommended next step:** build and push from a GitHub Actions workflow on `main` (credentials stored as repository secrets by the owner), with build provenance attestations. The digest is then tied to the commit and the workflow run by GitHub, not by this table.
- The image is public, under a personal Docker Hub account. It contains only this public repository's code; the owner decides whether it should move to an organization account.
