# Plan: Tech Stack, Estimates, Standards, Open Questions

Status: **v0.5 (2026-12-09)**. Phase 1 approved and implemented.

## 1. Tech stack

| Concern | Choice (phase 1, as built) | Reasoning |
|---|---|---|
| Language and runtime | **TypeScript on Node.js 24**, run directly with Node's built-in type stripping | Same language as the app and the backend. No build step: the sources in the image are the sources in git |
| HTTP | **`node:http`** directly, no framework | Phase 1 has three GET routes and a fixed `503`. Owning the whole response path guarantees the marker header on every answer, including malformed requests and errors, and that nothing logs request data |
| Storage | **Files only**: a read-only release directory (deployment.md §3) | Phase 1 has no database. The later phase adds SQLite (`node:sqlite`) for codes and the admin |
| Markdown checks | **`mdast-util-from-markdown`** (micromark, CommonMark) plus raw-text backstop checks | Detects links, images and HTML the way a real Markdown parser does; regex alone is easy to bypass |
| Git access in the builder | The `git` CLI on a read-only bare repo (`ls-tree`, `cat-file --batch`, `rev-list`) | Content is read as data and never checked out or executed |
| Hashing | `node:crypto` | SHA-256 |
| Compression | None at the origin | Cloudflare compresses JSON responses itself (verified) |
| QR codes | **`qrcode`** (pure JS, SVG output) | No native dependencies |
| Tests | **`node:test`**, plus `test/e2e/publish-e2e.sh` for the publish script | No test framework dependency |
| Container | `node:24-alpine` + `git`, non-root, read-only root filesystem | See deployment.md §2 |
| CI | GitHub Actions (`validate`): typecheck, tests, the publish end-to-end test and `phl validate .` on every PR and push to `main` | `publish.sh` refuses commits whose `validate` check is not green |
| Later phase | `jose` for the Access JWT; SQLite | Not in the phase-1 image |

Runtime dependencies in phase 1: `mdast-util-from-markdown` and `qrcode` only.

**Alternative considered: Go, as a single static binary.**

- For: smaller image and lower memory use.
- Against: it would be a second language for the team, contract types could not be shared with the app, and the Markdown tooling ecosystem is weaker.
- The load is tiny, so TypeScript's overhead is irrelevant.

**Dependencies:** the policy is few and well known. Each new runtime dependency needs a line in the PR explaining why.

## 2. Effort estimates

These are one developer's estimates, including tests and an independent review. The scope follows the owner's third-round decisions:

- **Phase 1:** public libraries (disease libraries and public expert libraries from git), packaging, public API, share links and QR codes. **No invite codes.**
- **Later phase:** invite codes, authorized expert libraries and `/open`.

There were two publishing variants. **The owner chose variant B**, so the totals below are **8.5 days for phase 1 and 7.5 for the later phase**.

| Item | Variant A: admin in phase 1 | Variant B: publish from git, no admin |
|---|---|---|
| Skeleton, config, CORS, errors, marker header, limiter, counters, integrity / 503 | 1 | 1 |
| Builder: normalize, hash, manifest, bundle, index, export | 1 | 1 |
| Validator (~30 rules), ICD-11 extract tool, CI | 2 | 2 |
| Public API: `/index`, `/b`, `/ping`, `/open` stub (503) | 0.5 | 0.5 |
| Publishing | Admin: Access JWT, token, database, drafts (git and upload), reachability check, diff, publish, withdraw, audit, link/QR, pages: **3.5** | `ops/publish.sh`, one-off builder, `versions.json`, releases and `current` switch, link/QR and purge tools: **1.5** |
| Public expert libraries (consent, licence set, `reviewed: false`) | 0.5 | 0.5 |
| Deployment: Dockerfile, compose, backup, restore runbook | 0.5 | 0.5 |
| Contract vectors, end-to-end with the app, review and fixes | 2 | 1.5 |
| **Phase 1** | **11** | **8.5** |
| Later phase: private storage, expert upload and edit, codes, `/open`, restore guard, tests | 5 | 5 + admin foundation 2.5 = **7.5** |
| **Both phases** | **16** | **16** |

**How these compare with earlier estimates:**

- The earlier estimate was 8 + 4.5 days.
- The independent review judged the admin (3.5 days, previously 2) and the validator (2 days, previously 1.5) more realistic.
- Public expert libraries and links now land in phase 1.
- The review added restore, withdrawal and invisible-character rules.
- **Variant B ships phase 1 2.5 days sooner, for the same total.**

**Not included:** writing the public library content itself (owner to assign; see §4).

## 3. Standards and licences (verified 2026-12-09)

Sources are primary unless noted otherwise. The ICD-11 clauses below were read in the licence PDF's own text (§1.2–§1.3), not only in summaries.

### 3.1 ICD-11 (WHO)

- **Licence:** CC BY-ND 3.0 IGO. Source: <https://icd.who.int/en/docs/icd11-license.pdf> and the WHO copyright policy.
  - Commercial and non-commercial use are allowed with attribution and **no adaptation**.
  - §1.2.2: putting ICD-11 into software is not an adaptation if it keeps attribution, codes and URIs.
  - §1.2.3: stored or transmitted data must include **code, title and URI**.
  - §1.2.4: translations and crosswalks (including ICD-10↔ICD-11) need a separate written WHO agreement. Requests go to icd@who.int.
  - §1.2.5: we may add our own fields if they are clearly marked as not from WHO.
  - §4: we must not imply WHO endorsement or register a trademark containing "ICD".
- **Required citation:** "International Classification of Diseases, Eleventh Revision (ICD-11), World Health Organization (WHO) 2019 https://icd.who.int/browse11. Licensed under the Creative Commons Attribution-NoDerivatives 3.0 IGO licence (CC BY-ND 3.0 IGO)."
- **Languages:**
  - The 2026-01 release has 15 languages. **English and Chinese (`zh`, Simplified) are official.** About 98% of the zh rows are translated.
  - **WHO publishes no official Traditional Chinese edition.**
  - China's National Health Commission issued an ICD-11 Chinese edition (2018). This is verified only through secondary citations.
  - A Taiwan edition exists only for chapter 26 (unverified for the rest).
- **Offline use:** WHO publishes official per-language Simple Tabulation files (code, title, URI, chapter).
  - English is about 4 MB zipped, Chinese about 5 MB.
  - We ship only an extract of the codes we use (content-spec.md §4.1).
  - The ICD-API container is under a separate software licence and is not needed.
- **Chapters:** 01–20 are disease chapters. Chapters 21–26, V and X are excluded as topic codes (content-spec.md §4.1).

### 3.2 ICD-10

- © WHO and not under an open licence. The exact redistribution terms are unverified.
- China uses GB/T 14396-2016 national extensions.
- **Not included in phase 1.** An ICD-10 code published next to each ICD-11 code is in effect our own crosswalk, which licence §1.2.4 reserves for a separate WHO agreement, and nothing uses it yet.

### 3.3 LOINC

- Free to use with a required copyright and licence notice, and codes and names must not be altered.
- Verified against the licence file shipped with LOINC 2.83 (licence version 5.8): §10.1 notice (now in `third_party/loinc/NOTICE`), §10.3 code plus display name (the `loinc` map), third-party codes refused. See content-spec.md §4.2.

### 3.4 UCUM (not used by the library)

- UCUM License v1.1 (<https://ucum.org/license>): royalty-free and revocable.
- No modification is allowed.
- A copyright notice, licence reference and disclaimer are required.

### 3.5 Where the notices go

- **In this repo:** `third_party/icd11/NOTICE` and a top-level `THIRD_PARTY_NOTICES.md`.
- **In the API:** `/index` and manifests carry `notices`.
- **In the app:** an "About the library" screen shows them (the app team).

## 4. Decisions and open questions

### Decided by the owner (2026-12-09)

| Topic | Decision |
|---|---|
| Single-file package | JSON bundle. A readable `.md` export is published as GitHub release assets (public libraries) or produced in the admin (expert libraries) |
| Publishing public content | Only from reviewed `main` commits; uploads for public libraries are off by default |
| Languages | `en` and `zh-Hans` only, for public and expert libraries. zh-Hant is dropped (no official WHO edition); the format stays extensible |
| Authorized libraries in `/index` | Not listed |
| Invite-code hashing (later phase) | Plain SHA-256 (128-bit random codes) |
| Server backups | **Local only. Off-site is out of scope.** Risk recorded in deployment.md §5 |
| Departments | None. ICD-11 chapters instead |
| Tombstones | Kept **30 days**. A held library missing from two valid catalogs at least 24 h apart is treated as withdrawn. The server never serves an empty catalog |
| Expert licences | Public: CC BY 4.0 or CC BY-NC 4.0. Authorized: a custom distribution licence. ND is rejected |
| ICD-10 | Not included (it would be a crosswalk, which WHO reserves for a separate agreement) |
| Scope of the app-side backup rule | It covers the app-side backup. The server backup may include encrypted authorized content (later phase) |
| Content that cannot be unpublished | Accepted. A purge procedure exists (package-format.md §6), and experts are told before publishing |
| Internal references | Stripped before the first commit |
| Phase 1 scope | No invite codes. Public expert libraries, share links and QR codes are in |

### Final decisions (owner, 2026-12-09)

| Topic | Decision |
|---|---|
| Publishing model | **Variant B:** no admin in phase 1; publish from reviewed `main` commits with `ops/publish.sh` (deployment.md §7) |
| Who publishes | The backend operator, with a standing authorization limited to running `publish.sh` when the owner says "publish" |
| ICD-11 | Classification confirmed. Chapters **01–22** allowed (21 symptoms, 22 injuries). Phase 1 shows **WHO's original chapter titles only**. The team asks WHO about Traditional Chinese in parallel |
| Share links | `https://zuchiangmai.com/health/lib#p=<id>` |
| Canonical app origin | `https://zuchiangmai.com` |
| Public content and `reviewed` | The owner writes and approves for now. `reviewed: true` only with a medical advisor's approval on the PR; otherwise `false`, labelled as not medically reviewed |
| Expert agreement | A standard agreement is required. Licences are CC BY 4.0 or CC BY-NC 4.0 only |
| Updates | Install automatically by default; the user can turn this off |
| Cloudflare visibility | Accepted, and stated in the docs and privacy text |
| Expert add-count feedback | Later phase |
| AGENTS.md | Stays uncommitted (`.gitignore`) |
| Alerting | None for now. No monitoring cron |

### Still open

Nothing blocks phase 1. Before launch:

- ~~copy the LOINC notice by hand~~ done: exact §10.1 notice from the LOINC 2.83 licence file is in `third_party/loinc/NOTICE`;
- strip internal labels and host details from `docs/` before the first commit.

## 5. Out of scope

- Server-side search of any kind.
- Expert accounts and self-publishing.
- Signing. The `sig` field is reserved.
- Usage analytics beyond hourly totals.
- Images in content.
- Off-site backup (owner decision).
- Per-file incremental updates in phase 1 (a possible later optimisation).
- Alerting and monitoring (owner decision, for now).
