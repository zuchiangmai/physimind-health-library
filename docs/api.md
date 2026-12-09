# Knowledge Library API Contract

Status: **v0.8 (2026-12-09)**. Phase 1 is implemented (`src/`); this document is the contract the code and tests follow.
Reviewers: the app team, and the backend operator (proxy and deployment checklist).

Related documents:

- [package-format.md](package-format.md): manifest, bundle and hashing rules.
- [content-spec.md](content-spec.md): content layout, frontmatter and validation.
- [admin.md](admin.md): admin design.
- [deployment.md](deployment.md): container, logs, backup, proxy.
- [plan.md](plan.md): tech stack, estimates, open questions.

---

## 1. Scope and principles

This service has two listeners:

| Listener | Public URL | Who uses it |
|---|---|---|
| Public API | `https://<api-host>/h/1/lib/*` (the production API host; the real name is in the deployment config) | The PhysiMind app, anonymously |
| Admin API (**later phase**, with invite codes) | `https://<admin-host>/admin/*` | The team, behind Cloudflare Access |

**Phase 1 has only the public listener** (owner decision: no admin in phase 1; public content is published from reviewed git commits by a server-side script, deployment.md §7). The public listener **has no admin routes at all**. Admin routes exist only on the
admin listener, a separate port and hostname. A path trick on the public host can
never reach them (see §6).

The app reads the API origin from its existing configuration and never from a link.

### 1.1 Privacy rules (normative)

These rules are part of the contract. An implementation or client that breaks them is
non-conformant.

1. **No user identity.**
   - Public requests carry no cookies, no auth headers and no signed health headers.
   - Clients must use `credentials: "omit"`.
   - The service never sets cookies on the public listener.
2. **No health-revealing URLs.**
   - Paths, query strings and headers never contain an invite code, a search term, a disease, a disease category (ICD chapter) or a topic.
   - The only per-library identifiers in URLs are content hashes of public blobs.
   - Reason: Cloudflare security events and the tunnel's failed-request log record full URLs.
3. **No per-topic endpoints.**
   - A public library is downloaded whole, and the selection happens on the device.
   - There is no endpoint or parameter that selects a subset of a library.
4. **Update checks do not reveal subscriptions.**
   - Clients learn about new versions only from the single catalog document (`GET /index`). Everyone fetches the same catalog.
   - Clients fetch a manifest or bundle only when they install or update a library.
   - **Withdrawals need no extra fetch.** Each `/index` entry lists the hashes of its withdrawn files (`withdrawnFiles`), so the app applies them from the catalog alone.
   - **Updates install automatically by default** (owner decision); the user can turn this off. An update fetches the same blobs for every user of a library, whatever their selection.
   - **What this does not hide:** Cloudflare, which carries the traffic, sees IP addresses and which blob is downloaded.
     - For the public disease library, that shows only "downloaded the library", not which diseases.
     - **For a public expert library, downloading it reveals interest in that library to Cloudflare.** The owner accepted this.
     - Our service itself logs nothing (rule 9).
5. **Invite codes (later phase) travel only in POST bodies** to `POST /open`.
   - Share links carry the code in the URL fragment (`#c=`), which browsers never send to servers.
6. **Authorized content is never on the public blob route.**
   - Expert content that requires an invite code (later phase) is delivered only inside `POST /open` responses.
   - Otherwise anyone who once learned a hash could keep downloading after revocation.
7. **Search terms never leave the device.**
   - Catalog search runs on the device over `/index` (owner decision, §3.5).
   - The service has no search endpoint.
8. **Every library response carries the marker header `X-Zu-Lib: 1`.**
   - This covers success, errors, `304`, `429`, `503` and CORS preflight.
   - The header is listed in `Access-Control-Expose-Headers`, otherwise the browser hides it from the app.
   - It is how clients tell a real library answer from a fall-through to the backend or a Cloudflare error page (§2.3).
9. **The service logs no request-level data.**
   - It writes only hourly totals per route, and error lines with route and error code.
   - It never logs IPs, codes, request bodies, hashes or library ids (see deployment.md §4).

### 1.2 Official origin only

- Share links and QR codes carry **only a library id, plus an invite code for authorized libraries (later phase). They never carry a server address.**
- The app fetches only from its configured official API origin.
- This is deliberate. In place of content signing, it stops third parties from crafting links that import content from their own servers.
- A consequence: links work only against the official instance.

---

## 2. Conventions

### 2.1 Base path, versioning, formats

- **Base path:** all public endpoints live under `/h/1/lib/`. The `1` is the API major version, shared with the existing `/h/1` backend namespace.
- **Encoding:** JSON is UTF-8, `Content-Type: application/json; charset=utf-8`.
- **Field names:** `camelCase`.
- **Times:** RFC 3339 UTC strings (`2026-12-09T08:00:00Z`). Content dates in frontmatter are `YYYY-MM-DD`.
- **Library versions:** positive integers that only ever increase, and **may skip numbers**. They are derived from git history (deployment.md §7), so a rebuilt server produces the same numbers. Clients compare with `>` only.
- **Hashes:** lowercase hex SHA-256, 64 characters. Exactly what is hashed is defined in package-format.md §2.

### 2.2 Identifiers

**Library id (`pack`):** matches `^[a-z0-9]+(?:[.-][a-z0-9]+)*$` and is at most 80 characters. Ids are always lowercase.

| Kind | Pattern | Example |
|---|---|---|
| Public disease library, one per language | `public.<lang-lower>` | `public.en`, `public.zh-hans` |
| Expert library | `expert.<expert-slug>.<library-slug>` | `expert.example-dietitian.low-salt-basics` |

The `lang` field keeps BCP 47 casing; only the id is lowercased.

**Languages (owner decision):**

- Phase 1 supports `en` and `zh-Hans` only, for both public and expert libraries.
- zh-Hant is dropped for now because WHO has no official Traditional Chinese ICD-11 edition.
- The format stays open to more languages:
  - `lang` is a BCP 47 tag;
  - name maps are keyed by language;
  - clients must ignore libraries whose `lang` they do not support, and name-map keys they do not know.
- Adding `zh-Hant` later is therefore not a breaking change.

**Topic id:** matches `^[a-z0-9]+(?:-[a-z0-9]+)*$` and is at most 64 characters, for example `gout` or `type-2-diabetes`. In a public library a topic is one disease. Topic ids are the same across the language packs.

**Classification:** public topics are grouped by WHO **ICD-11 MMS chapter** (disease type / body system).

- **Required ICD-11 code:** every public topic carries one ICD-11 MMS code (`icd11`). Its chapter (`chapter`, for example `"15"`) is derived by the build tool from the pinned WHO tabulation.
- **Classification (owner decision):** ICD-11 chapter → disease.
- **Allowed chapters:** public topics may use chapters **01–22**. That covers the disease chapters plus 21 (symptoms, e.g. low back pain `ME84.2`) and 22 (injuries, e.g. sprains). Chapters 23–26, V and X are rejected (content-spec.md §4.1). Clients must accept any chapter id the catalog lists.
- **Chapter titles in phase 1 are WHO's original titles only** (`who.en`, `who.zh`). We add no labels of our own; the team is asking WHO separately about Traditional Chinese.
- **Licence obligations (verified against the text of the WHO licence, plan.md §3):**
  - ICD-11 is CC BY-ND 3.0 IGO.
  - Wherever ICD-11 data is stored or transmitted, it carries **code, WHO title and URI together**, plus the WHO citation (`notices`).
  - WHO titles are reproduced **verbatim**, in the official languages we use: English (`en`) and Chinese (`zh`, Simplified).
  - We never translate or convert WHO titles (licence §1.2.4).
- **ICD-10:** **not included in phase 1.**
  - Publishing an ICD-10 code beside each ICD-11 code would be our own ICD-10↔ICD-11 mapping, which licence §1.2.4 reserves for a separate WHO agreement.
  - Nothing consumes it yet. The name `icd10` is reserved.
- **No department field** in phase 1.
- **Metrics:** LOINC codes (release 2.83), each shipped with its LOINC display name in the `loinc` map. The required LOINC notice is in `notices`, and the build refuses a library that uses `metrics` without it. (The library transmits no UCUM data, so no UCUM notice is needed.)
- **Examples:** codes and URIs in examples are illustrative.

### 2.3 Errors

Errors use the existing backend envelope: the HTTP status plus a body `{"err": "<code>"}`.

| HTTP | `err` | Meaning |
|---|---|---|
| 400 | `bad` | Malformed request: bad JSON, bad id format, field out of range |
| 403 | `auth` | Admin only: missing or invalid Access JWT or admin token |
| 404 | `unknown` | Not found: unknown route, unknown hash, unknown library |
| 404 | `nocode` | **Only from the `/open` handler, after a completed lookup**: the invite code is wrong, expired or revoked, the library is unknown, or the code belongs to another library. All five cases look the same. Later phase |
| 409 | `busy` | Admin only: version conflict, another publish in progress |
| 410 | `gone` | Blob that existed but was purged (rare, see package-format.md §6) |
| 413 | `big` | Request body over the limit. Library-only code |
| 429 | `slow` | Rate limited. Always has `Retry-After: <seconds>` |
| 500 | `oops` | Internal error. Library-only code |
| 503 | `down` | Maintenance, storage unavailable, or a feature not enabled (`/open` before invite codes exist). Has `Retry-After`. Library-only code |

Admin validation failures add details: `{"err": "bad", "issues": [{"path", "line", "rule", "message"}]}`. Public errors never carry details.

**How clients classify errors:**

- **Revoked (later phase):** a `404` from `POST /open` that **carries `X-Zu-Lib: 1`** and a JSON body `{"err":"nocode"}`.
  - This is the only signal that marks a library revoked.
  - Any other `404` from `/open` is **transient**, including `{"err":"unknown"}` from a route that doesn't exist (e.g. after a rollback to an older image) and any `404` without the marker (a fall-through to the backend, or a Cloudflare page).
  - Every image registers `/open`. Until invite codes exist it answers `503 down`.
  - A contract test asserts that an unknown-route `404` is never classified as revoked.
  - "Revoked" is not final: the app re-checks a revoked library weekly for 8 weeks. If a later `open` answers `200` with the same code, the library is restored as active.
- **Transient:** network failure, timeout, `429`, `5xx`. Clients keep the current local state and retry later.
- **Classify by HTTP status, not by body.** When the container is down, Cloudflare and the tunnel answer `502` or `530` with an HTML body, not JSON. Clients must classify errors by HTTP status first and parse `err` only when the body is JSON.
- A `404` on `GET /b/<sha256>` for a hash taken from a current manifest or catalog is a server bug. Clients treat it as transient.
- A `410 gone` on `GET /b/<sha256>` means the blob was purged deliberately. Clients stop retrying it and refresh `/index`.
- **The server never answers `404`, or an empty catalog, when it cannot confirm its data is intact.** It answers `503 {"err":"down"}` instead. The checks are concrete:
  - **State is never created automatically.** The phase-1 service only reads its read-only release directory.
  - At startup, whenever the published release changes, and every 60 seconds, the service checks that:
    - the current release link is valid and its catalog parses with a supported `format`;
    - the catalog lists **at least one active public library**;
    - every manifest and bundle blob the catalog references exists.
  - If any check fails, **every** route except `/ping` answers `503`, and `/ping` reports `"intact": false`.
  - A missing data mount gives an empty directory, so the checks fail and the service answers `503`, never `404`.
  - *(Later phase)* The database and an instance marker join these checks, and after a restore from backup the service starts in maintenance (`503`) until an operator clears it.

  Why this matters:
  - A broken deployment must never produce an empty or partial catalog. The app would read that as "libraries absent" (§3.1).
  - Later, `/open` must never produce a `404` that the app would read as "revoked".

### 2.4 CORS

The service handles CORS itself; there is no proxy in front of it except Cloudflare. CORS is **not a security boundary** for this credential-free API: anyone can fetch these URLs outside a browser.

| Requests | `Access-Control-Allow-Origin` | Why |
|---|---|---|
| `GET /index`, `GET /b/*`, `GET /ping` | `*`, with **no** `Vary: Origin` | Public data, identical for every caller. Cloudflare's cache ignores `Vary: Origin`, so echoing the origin on a cacheable response would serve one origin's header to another origin's users |
| `POST /open` and its `OPTIONS` preflight (later phase) | Echo the origin only if it is in `LIB_ORIGINS`, plus `Vary: Origin` | `LIB_ORIGINS` is a fixed list of the production app origins, maintained separately from the backend's settings. `/open` is `no-store`, so caching never mixes origins. In phase 1 the list may be empty |

Common headers:

| Header | Value |
|---|---|
| `Access-Control-Allow-Methods` | `GET, POST, OPTIONS` |
| `Access-Control-Allow-Headers` | `content-type` |
| `Access-Control-Expose-Headers` | `etag, retry-after, x-zu-lib`, on **every** response (required: without it the app cannot read the marker, §1.1 rule 8) |
| `Access-Control-Max-Age` | `600` |
| `Access-Control-Allow-Credentials` | Never sent |

- **Preflight:** `OPTIONS` answers `204`, no body, with the marker header.

### 2.5 Caching

| Resource | `Cache-Control` | Validator |
|---|---|---|
| `GET /index` | `public, max-age=300` | Strong `ETag` = `"<sha256 of body>"`. `If-None-Match` gets `304` (sent by the browser HTTP cache, not by app code) |
| `GET /b/<sha256>` | `public, max-age=31536000, immutable` | `ETag` = `"<sha256>"` |
| `POST /open` | `no-store` | n/a |
| Errors | `no-store` | n/a |

- **Edge caching:** Cloudflare caches paths without a file extension only through a Cache Rule. The rule for `/h/1/lib/b/*` sets an **edge TTL of 1 day**, while browsers keep the origin's one-year `immutable`. A purge that misses a manual cache clear therefore heals within a day. `/index` is not edge-cached.
- **Compression:** in phase 1 Cloudflare compresses the JSON responses (`/index`, manifests, bundles) itself, and the service does no precompression.
  - The SHA-256 always refers to the **decoded** (identity) bytes.
  - Clients verify after decoding. Browsers decode transparently.
- **Range requests:** not supported in phase 1. Bundles are expected to be a few MB, and browsers cannot force identity encoding.

### 2.6 Size limits

| Item | Limit |
|---|---|
| Request body, public listener | 4 KiB |
| Single Markdown file | 1 MiB (the app accepts 8 MiB; the server is stricter) |
| Public bundle | 32 MiB hard limit; **target ≤ 16 MiB**, because JSON parsing peaks at 3–4× in memory on older phones. Above 16 MiB the build warns, and the library should be split |
| `POST /open` response | 10 MiB decoded |
| `/index` | Expected under 256 KiB; no hard limit |

### 2.7 Rate limits

Limits apply per client IP, taken from `CF-Connecting-IP`.

- The backend operator confirmed that this header reaches the service through the tunnel.
- The service **never falls back to the socket address**, which is always `127.0.0.1` through the tunnel. A request without the header shares a single "unknown" bucket and, except for `/ping`, increments the hourly `noip` counter.
- The header is trustworthy **only** because both container ports bind to `127.0.0.1` and are reachable only through the tunnel (deployment.md §2, a hard requirement).
- IPv6 addresses are bucketed per `/64`.
- Counters live in memory only, are never written to disk, and are dropped when their window ends.

| Endpoint | Limit |
|---|---|
| `GET /index` | 60 / min |
| `GET /b/*` | 600 / min. Most traffic should be absorbed by edge caching (§2.5) |
| `POST /open` (later phase) | Token bucket: refills 60 / min, bucket size 120 (allows a short burst) |

Over the limit the service answers `429 {"err":"slow"}` with `Retry-After`. Codes are 128-bit, so the limit only protects the service; it is not what stops guessing.

The `/open` limit is deliberately generous. Many people behind one NAT, for example an audience scanning one QR code at an expert's talk, must not be blocked.

---

## 3. Public endpoints

All paths below are relative to `/h/1/lib`.

| Method | Path | Phase | Purpose |
|---|---|---|---|
| GET | `/index` | 1 | Catalog of all public libraries, with versions and status |
| GET | `/b/<sha256>` | 1 | Immutable public blob: a manifest or a bundle |
| GET | `/ping` | 1 | Liveness check, `200 {"ok":true,"intact":true\|false}` |
| POST | `/open` | Later | Exchange an invite code for an authorized library. **Registered from phase 1, answering `503 down` until invite codes ship** |

### 3.1 `GET /index`: catalog

This is the one document every client fetches to check for updates (§1.1 rule 4).

- **Listed:** every public library, including withdrawn ones as tombstones, so installed clients learn about the withdrawal.
- **Not listed:** authorized expert libraries. They are reachable only through an invite link.

Response `200`:

```json
{
  "format": 1,
  "generated": "2026-12-09T08:00:00Z",
  "notices": [
    "International Classification of Diseases, Eleventh Revision (ICD-11), World Health Organization (WHO) 2019 https://icd.who.int/browse11. Licensed under the Creative Commons Attribution-NoDerivatives 3.0 IGO licence (CC BY-ND 3.0 IGO).",
    "This material contains content from LOINC (http://loinc.org). LOINC is copyright © Regenstrief Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee and is available at no cost under the license at http://loinc.org/license. LOINC® is a registered United States trademark of Regenstrief Institute, Inc."
  ],
  "icd11Release": "2026-01",
  "loinc": { "version": "2.83", "terms": { "14933-6": { "name": "Urate [Moles/volume] in Serum or Plasma", "status": "ACTIVE" } } },
  "topicNames": {
    "gout": {
      "en": "Gout",
      "zh-Hans": "<our Simplified Chinese name>",
      "aka": { "en": ["Gouty arthritis"], "zh-Hans": ["<alias>"] }
    }
  },
  "chapters": [
    {
      "id": "15",
      "uri": "<WHO linearization URI of the chapter>",
      "who": { "en": "Diseases of the musculoskeletal system or connective tissue", "zh": "<official WHO zh title, verbatim>" }
    }
  ],
  "packs": [
    {
      "id": "public.en",
      "kind": "public",
      "access": "public",
      "status": "active",
      "title": "Common Conditions",
      "description": "Plain-language references for common conditions.",
      "publisher": { "name": "PhysiMind Team", "role": "team" },
      "reviewed": true,
      "reviewer": "owner",
      "lang": "en",
      "license": "CC-BY-4.0",
      "version": 7,
      "updated": "2026-12-01T10:00:00Z",
      "manifest": { "sha256": "<64 hex>", "bytes": 18234 },
      "bundle":   { "sha256": "<64 hex>", "bytes": 3812000 },
      "withdrawnFiles": ["<64 hex>"],
      "topics": [
        {
          "id": "gout",
          "title": "Gout",
          "icd11": {
            "code": "FA25",
            "uri": "http://id.who.int/icd/release/11/mms/395622227",
            "browser": "https://icd.who.int/browse/2026-01/mms/en#395622227",
            "who": { "en": "<official WHO en title>", "zh": "<official WHO zh title>" }
          },
          "chapter": "15",
          "metrics": ["14933-6"],
          "bytes": 24120
        }
      ]
    },
    {
      "id": "expert.example-coach.mobility-basics",
      "kind": "expert",
      "access": "public",
      "status": "active",
      "title": "Mobility Basics",
      "publisher": { "name": "Example Coach", "role": "coach" },
      "reviewed": false,
      "lang": "en",
      "license": "CC-BY-NC-4.0",
      "version": 2,
      "updated": "2026-11-20T09:00:00Z",
      "manifest": { "sha256": "<64 hex>", "bytes": 2100 },
      "bundle":   { "sha256": "<64 hex>", "bytes": 41000 },
      "topics": [ { "id": "warm-up", "title": "Warm-up", "metrics": [], "bytes": 8000 } ]
    }
  ]
}
```

**Field rules:**

| Field | Values and meaning |
|---|---|
| `kind` | `public` (team disease library) or `expert` |
| `access` | `public`, or `invite` (never appears in `/index`; used in `open` manifests) |
| `status` | `active`, or `withdrawn`. A withdrawn library: no new installs; installed copies are kept, labelled "withdrawn", excluded from AI citation, and no longer updated (same handling as a revoked library). The status can return to `active` (reinstated), and clients restore the library |
| `publisher.role` | `team`, `dietitian`, `coach` or `advisor`. **Assigned by the team as the publisher describes themself; not verified credentials** |
| `reviewed` | `true` only for a public library in which **every file's exact bytes** were reviewed by the owner or a medical advisor, as recorded in the library's `reviews.json` (content-spec.md §1). Any edit after review makes it `false` again. Always `false` for expert libraries |
| `reviewer` | Present only when `reviewed` is `true`: `"medical"` if a medical advisor reviewed every file, otherwise `"owner"`. Absent means `"owner"`. The app shows "Reviewed by a medical advisor" (`medical`), "Reviewed by the PhysiMind team" (`owner`), or "Not reviewed" (`reviewed: false`); expert libraries show "Expert opinion, not reviewed". The label never claims medical review unless `reviewer` is `medical` |
| `withdrawnAt` | Tombstones only: when the library was withdrawn (RFC 3339) |
| `title` | **Our own** plain-language topic name in the library's language. It is not a WHO title |
| `icd11` | `{code, uri, browser, who:{en, zh}}`. Required for public topics; optional for expert topics. `who` titles are verbatim from the pinned WHO release. **`who` keys are WHO's language codes:** the app maps `en` → `who.en` and `zh-Hans` → `who.zh`. `uri` is the verbatim WHO identifier (`http://id.who.int/icd/release/11/mms/<id>`, kept for the licence); show it as **text, never a link**. `browser` is the clickable https link (`https://icd.who.int/browse/<release>/mms/<lang>#<id>`) |
| `chapter` | ICD-11 chapter `"01"`–`"22"`, derived from `icd11.code` |
| `chapters` (top level) | Only chapters used by listed topics, with WHO titles verbatim (`who.en`, `who.zh`). A later version may add a `label` map for our own names in other languages, clearly marked as not from WHO |
| `topicNames` (top level) | **Public topics only.** Our own display names in every supported language (`en`, `zh-Hans`), plus optional aliases `aka`. These are not WHO titles. They exist so a disease that is only in one language pack still has a name in the other language (selection page, cross-language search). Expert topics are not in this map: their ids are scoped to their library and their titles live in the library's own topic list |
| `description` | Short library description, at most 200 characters, shown on the confirmation page |
| `notices` (top level) | Attribution texts the app must show (for example on an "About the library" screen) |
| `icd11Release` | WHO release the codes and titles come from |
| `metrics` | LOINC codes. Their names are in the top-level `loinc` map |
| `loinc` (top level, and in manifests) | `{version, terms: {<code>: {name, status}}}` for every LOINC code the document uses, with the LOINC `LONG_COMMON_NAME`. Required by the LOINC licence (§10.3): wherever a code is shown, show its name with it. Absent when no codes are used |

- **Tombstones:**
  - A withdrawn library keeps its entry with `status: withdrawn` and `withdrawnAt`; its `manifest`, `bundle` and `topics` are omitted.
  - The tombstone stays in the index for **30 days** after `withdrawnAt` (owner decision), measured at the publishing commit's time so the catalog stays reproducible; it disappears with the first publish after that. After that, the absent rule below applies.
- **`withdrawnFiles`:** the hashes of every file ever withdrawn from this library (reasons are in the manifest). It is cumulative.
- **Shared top-level fields** (`topicNames`, `chapters`, `icd11Release`, `notices`):
  - They are rebuilt on every publish from the publishing commit.
  - A publish is refused if `topicNames` lacks a name for any topic of any listed public library.
  - All public libraries use the same `icd11Release`.
- **Server guarantee:** the catalog always lists at least one active public library. Otherwise the server answers `503` (§2.3).
- **Ordering:** `packs` is sorted by `id`.
- **Unknown fields:** clients ignore fields they do not recognise. If `format` is higher than the client supports, the client stops and asks the user to update the app.

**Client update algorithm (normative):**

1. **Fetch `/index`** with a plain `fetch` (no custom headers, so no preflight). Do this at most once per day per app, plus whenever the user opens the library page. The browser HTTP cache revalidates with the `ETag` on its own; app code must not set `If-None-Match`.
2. **Use only a *valid* catalog:** HTTP `200`, carrying `X-Zu-Lib: 1`, parses as JSON, and has a supported `format`. Anything else changes no local state.
3. **For each held library, re-evaluate on every valid catalog:**
   - **Listed with `status: withdrawn`** (tombstone): mark it withdrawn at once. Keep the text, exclude it from AI, stop updates.
   - **Listed with `status: active`:**
     - If it was locally marked withdrawn or absent, **restore** it to active.
     - Remove every local file whose hash is in `withdrawnFiles`, at once.
     - If `version` is greater than the local version, an update is available. Fetch `/b/<manifest.sha256>`, verify it, then fetch the bundle. By default this happens automatically (owner decision); if the user has turned auto-update off, the app waits for their click.
     - If `version` is lower, ignore it: clients never downgrade.
   - **Absent from the catalog:** treat it as withdrawn **only after** it is absent from **two valid catalogs fetched at least 24 hours apart**. Until then, change nothing. If it reappears, restore it.
     - "Two catalogs" means **two client fetches**, not two catalog versions. The catalog may not change for weeks; two fetches of the same unchanged catalog, at least 24 hours apart, count.
     - **This also covers a client that was offline for more than 30 days** and missed the tombstone: on its first valid fetch the library is absent, and after a second valid fetch at least 24 hours later it is marked withdrawn.

### 3.2 `GET /b/<sha256>`: immutable public blob

Returns the exact bytes whose SHA-256 is `<sha256>`. In phase 1 these are public **manifests and bundles** only. Per-file Markdown blobs for incremental updates are a possible later optimisation (package-format.md §5).

| `Content-Type` | Blob |
|---|---|
| `application/json; charset=utf-8` | Manifest or bundle |

- `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment` on every blob.
- `404 unknown` if the hash is unknown, or if it belongs only to authorized content (rule 6).
- A bad hash format gets `400 bad`.
- Blobs are kept on the server indefinitely, so old versions stay downloadable and a client mid-update does not break. A server rebuilt from git (no backups in phase 1) has only the blobs it rebuilt; a `404` for an old blob is transient, and the client refreshes `/index`.
- A purged blob (legal or safety removal, package-format.md §6) answers `410 gone`.

### 3.3 `GET /ping`

`200 {"ok": true, "intact": true|false}` with `Cache-Control: no-store`. `intact` is the result of the integrity checks (§2.3). `/ping` never answers `503`, so the container health check stays green while the data is being fixed; check `intact` instead. It is **exempt from rate limiting**, so the health check can never get a `429`.

### 3.4 `POST /open`: invite code (later phase)

**Not in phase 1** (owner decision). Phase 1 registers the route and answers `503 down`. The rest of this section is the design for the later phase.

Request body, at most 4 KiB:

```json
{ "pack": "expert.example-dietitian.low-salt-basics", "code": "EXAMPLE-NOT-A-REAL-CODE-0", "have": 3, "peek": false }
```

| Field | Rule |
|---|---|
| `pack` | Library id, §2.2 |
| `code` | 22 characters of base64url encoding **at least 128 bits from a CSPRNG** (16 random bytes from the OS generator). Guessing is infeasible even for an attacker who rotates cheap IPv6 addresses to dodge rate limits. The example above is fake |
| `have` | Optional. The version installed locally |
| `peek` | Optional, default `false`. When `true`, the code is valid and the library is active, the response is `{"manifest": …}` with no `files`, whatever `have` is. The app uses it for the confirmation page before downloading the content. Same 404 and 503 rules |

**Success `200`, new content.** Sent when `have` is missing or lower than the current version:

```json
{
  "manifest": { "...": "the same manifest object as package-format.md §3, with access = invite" },
  "files": [ { "sha256": "<64 hex>", "text": "---\ntitle: …\n---\n…" } ]
}
```

- `files` contains every file in the manifest.
- The client must verify the manifest's file hashes.

**Success `200`, nothing new.** Sent when `have` is greater than or equal to the current version:

```json
{ "same": true, "version": 3, "status": "active" }
```

**Library withdrawn by the team, code still valid:**

```json
{ "same": true, "version": 3, "status": "withdrawn" }
```

The client marks the library withdrawn: kept, excluded from AI, no updates.

- For a withdrawn library this response is returned **whatever `have` and `peek` are**. No files and no manifest are sent.
- A first-time opener sees "This library is no longer available".

**Failure:** `404 {"err":"nocode"}`, emitted **only by this handler after a completed lookup**. The same answer covers:

- a wrong code;
- an expired code;
- a revoked code;
- an unknown library;
- a code that belongs to a different library.

This is the definitive "revoked" signal (§2.3). The client marks the library `revoked`: the text is kept, AI stops citing it, and it gets no updates.

**Other rules:**

- **Format errors:** an invalid `pack` or `code` format gets `400 bad`, before any lookup.
- **Codes in storage:** the server stores only `sha256(code)` (see admin.md §5).
- **Logging:** `open` writes nothing except the hourly counters `open_ok`, `open_same` and `open_no`.
- **Order of checks:** constant-time hash lookup and no early return that leaks whether the library exists.
- **Refresh:** authorized libraries are refreshed by calling `open` again with `have`, at most once per day. This tells the server "someone holding this code is active", which decision 5 accepts.

### 3.5 Catalog search

Catalog search runs **on the device** (owner decision, 2026-12-09):

- The app searches the downloaded `/index`. It matches library title, publisher name, topic titles and chapter titles in every supported language.
- The server never sees search terms.

**Not planned:** a server-side search endpoint. An unused endpoint that would receive health-related search terms is risk without benefit.

If the catalog ever grows too large to download whole, the fix is to split `/index` into fixed shards that every client fetches identically, not to add server search.

---

## 4. Share links and QR codes (phase 1; link format owned by the app)

The owner put share links and QR codes for **public** libraries in phase 1. Invite-code links come later.

**Link format (owner decision):**

| Library | Link |
|---|---|
| Public (phase 1) | `https://zuchiangmai.com/health/lib#p=<pack>` |
| Authorized (later phase) | `https://zuchiangmai.com/health/lib#p=<pack>&c=<code>` |

The library id is in the fragment too, so it never reaches the app host's access logs.

**How the app handles a link:**

- It reads the fragment and clears it from the address bar right away.
- It sends a code only in the `POST /open` body.
- It refuses any `<pack>` that does not match §2.2.
- It fetches only from its configured API origin (§1.2).

**Generating links:** the library's `lib link <pack>` tool generates links and SVG QR codes using the canonical app origin `LIB_APP_ORIGIN` = `https://zuchiangmai.com` (owner decision). Generating a link involves no secret.

---

## 5. Admin API (summary)

**Later phase only** (owner decision): phase 1 has no admin. Public content is published from a reviewed git commit by `ops/publish.sh` (deployment.md §7), and this admin arrives with invite codes and authorized expert libraries. Every row below is therefore later-phase work, whatever its "Phase" column says.

The admin API is reachable only on the admin listener, at `https://<admin-host>`.

- The admin pages are a static HTML and JavaScript shell that contains no data. Cloudflare Access protects it, and the service also checks the Access JWT.
- **Every data read and every action** goes through the JSON API below, and every API request must pass both checks:

1. **Cloudflare Access JWT:** a valid `Cf-Access-Jwt-Assertion` header.
   - Signature checked against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`.
   - `aud` must equal the configured AUD tag; `iss` and `exp` are checked too.
2. **Admin token:** `Authorization: Bearer <admin token>`, compared in constant time against a stored hash.

If either check fails, the service answers `403 {"err":"auth"}`. Full details are in admin.md.

| Method | Path | Phase | Purpose |
|---|---|---|---|
| GET | `/admin/packs` | Later | List libraries: versions, status, draft state |
| POST | `/admin/packs` | Later | Create a library (id, kind, access, title, publisher, lang, license) |
| PATCH | `/admin/packs/<id>` | Later | Edit library metadata. Takes effect at the next publish |
| POST | `/admin/packs/<id>/drafts` | Later | Upload a full file set as a draft, then validate it. Body is JSON `{files:[{path,text}]}` or a `.zip`. **Disabled for `kind: public` unless a config switch enables it;** such versions carry `source: null` |
| POST | `/admin/packs/<id>/drafts/from-git` | Later | Build a draft from this repo at a commit **reachable from `main`** (public disease libraries and public expert libraries) |
| GET | `/admin/packs/<id>/drafts/<draftId>` | Later | Validation report and diff against the published version |
| POST | `/admin/packs/<id>/publish` | Later | `{draftId, expectVersion}` publishes as `expectVersion + 1`. A mismatch gets `409 busy` |
| POST | `/admin/packs/<id>/withdraw-files` | Later | Emergency only: `{sha256: [...], reason}` publishes a new version without those files and adds them to `withdrawn`. It is audited as "pending PR", and the next from-git draft is blocked until `withdrawn.json` in git contains the entries |
| POST | `/admin/packs/<id>/withdraw` | Later | `{reason}` withdraws the whole library |
| GET | `/admin/packs/<id>/versions` | Later | Version history |
| GET | `/admin/packs/<id>/link` | Later | Share link and SVG QR code (phase 1 uses the `lib link` tool instead) |
| GET | `/admin/packs/<id>/files/<path>` | Later | Read one file of the current draft or published version |
| PUT | `/admin/packs/<id>/files/<path>` | Later | Edit one file inside a new draft (authorized expert libraries) |
| POST | `/admin/packs/<id>/codes` | Later | `{until?, note?}` issues a code. Returns the code and share link **once** |
| GET | `/admin/packs/<id>/codes` | Later | List codes: id, created, until, note, revoked. No plaintext |
| POST | `/admin/codes/<codeId>/revoke` | Later | Revoke a code. Takes effect immediately |
| GET | `/admin/audit` | Later | Admin action log (actor email, action, library, version, time) |

Experts never log in. The team uploads on their behalf.

---

## 6. Deviations from the app's sketch

These are compared with the app team's design notes.

| Topic | App sketch | This contract | Why |
|---|---|---|---|
| Library id casing | `public.zh-Hans`, and the deep-link rule `[a-z0-9.-]{1,80}` | `public.zh-hans` (lowercase id); `lang` keeps `zh-Hans` | The app's own link rule rejects uppercase |
| Per-library manifest URL | One manifest URL per library, polled daily with ETag | Manifest is an immutable blob referenced from `/index`; there is no polling endpoint per library | Polling one URL per library reveals which libraries a user follows |
| `withdrawn` | Array of sha256 strings | Array of `{sha256, path, reason, at}` | Lets the app show a reason. A client can read `.sha256` |
| Topic fields | `{id, title, metrics}` | Adds `icd11` object, `chapter`, `bytes` | ICD-11 chapter → disease view; the app needs `bytes` for the selection list |
| Single-file package | Zip containing a manifest and md files | JSON bundle (package-format.md §4) | No zip library in the browser; the bundle is gzip/br on the wire |
| `open` response | "Manifest, or a short-lived download URL" | Manifest and file texts inline, or `{same:true}` | Avoids a second identifier that could leak or be logged |
| Catalog search | Server-side catalog search | On-device search of `/index`; no search endpoint | Search terms are health data. Owner decided |
| `publisher.role` | `team`, `nutritionist`, `coach`, `advisor` | `dietitian` instead of `nutritionist` | Accepted by the app; the UI label is the app's choice |

## 7. Open items

None for the contract. Every owner question is decided (plan.md §4). The LOINC notice text must be copied by hand before launch.

## 8. Changelog

| Version | Changes |
|---|---|
| v0.8.1 | LOINC: top-level and manifest `loinc` map (code → LONG_COMMON_NAME, status, version 2.83); exact §10.1 notice |
| v0.8 | Phase 1 implemented. `reviewer: "owner"\|"medical"` next to `reviewed` (from `reviews.json`, per-file bytes); versions derived from git and may skip numbers (reproducible rebuilds); phase-1 integrity checks without a database; absence rule clarified (two client fetches; covers clients offline > 30 days); `withdrawnAt` on tombstones; `/ping` reports `intact` |
| v0.7 | Final owner decisions: no admin in phase 1 (publishing from git with `publish.sh`); ICD-11 chapters 01–22 allowed; WHO original chapter titles only; link format `https://zuchiangmai.com/health/lib#p=<id>`; canonical origin; `reviewed` = medical-advisor approval on the PR; auto-update on by default |
| v0.6 | Owner decisions: invite codes and `/open` moved to a later phase (`/open` registered as `503` from phase 1); public expert libraries, links and QR codes in phase 1; tombstones kept 30 days; absent rule (two valid catalogs at least 24 h apart); server never serves an empty catalog. Independent review: revoked = `404 nocode` + marker; `withdrawnFiles` in `/index` (withdrawals need no manifest fetch); CORS `*` on public GETs and a fixed list for `POST`; edge TTL 1 day; `410` stops retries; bundle-only updates in phase 1; `icd11.browser`; `who` key mapping; role defined as self-described; UCUM promise removed; rules for shared top-level fields; integrity checks now also cover catalog contents and referenced blobs, plus maintenance after restore; publishing variants A/B noted |
| v0.5.1 | `noip` excludes `/ping` (no change to the wire format) |
| v0.5 | **Marker header `X-Zu-Lib: 1` on every response** (exposed via CORS); revoked = 404 + marker + JSON, and a later 200 restores. Integrity check made testable: no automatic database creation, an instance id in both the database and the volume marker, 503 on mismatch. **zh-Hant dropped** (owner): `en` and `zh-Hans` only, for public and expert libraries; the format stays extensible. `icd10` removed (it would be a WHO-reserved mapping). `topicNames` limited to public topics. The update algorithm fetches the manifest automatically. `/open` defined for withdrawn libraries and `peek`. The admin data plane is JSON API only. ICD-11 licence §1.2–1.3 checked against the PDF text |
| v0.4 | App team review: `topicNames` (en/zh-Hans/zh-Hant + `aka`) and `description` in `/index`; automatic manifest fetch counts as an update (§1.1 rule 4); **503, never 404, when the server can't confirm data integrity**; `/b` limit raised to 600/min; bundle target ≤16 MiB; optional `peek` on `/open`. ICD-11 licence applied: `icd11` is now `{code, uri, who:{en, zh}}`; WHO titles verbatim (en, zh); own zh-Hant names only in `label`; ICD-10 code only; chapters limited to 01–20; `notices` and `icd11Release` added to `/index`. Invite codes ≥128-bit CSPRNG stated; `/ping` exempt from rate limits; `noip` counter; CF-Connecting-IP trust depends on loopback binding |
| v0.3 | Backend review: API host is the production host; `/open` limit is a token bucket (60/min refill, 120 burst); no app-set `If-None-Match` (browser cache revalidates); `if-none-match` removed from allowed CORS headers; classify errors by HTTP status (tunnel 502/530 HTML); `CF-Connecting-IP` only, no socket fallback, IPv6 per /64; new error codes accepted |
| v0.2 | Removed `POST /search` (owner decided on-device catalog search); ICD-11 chapter classification replaced departments |
| v0.1 | First draft |
