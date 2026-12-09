# Admin Design

Status: **DRAFT v0.4 (2026-12-09)**. The endpoint list is in [api.md §5](api.md#5-admin-api-summary).

> **Later phase only (owner decision).** Phase 1 has **no admin**. Public content is published from a reviewed git commit by `ops/publish.sh` on the server (deployment.md §7). This document is the design for the phase that adds invite codes and authorized expert libraries. Where it says "phase 1" below, read "first admin release".

## 1. Who uses it

- **Team members only.** Experts never log in; the team uploads on their behalf.
- Expert self-publishing is out of scope. It would need its own account design, and probably signing.

## 2. Access control

The admin is reachable at `https://<admin-host>`. That hostname is routed by the Cloudflare tunnel to `127.0.0.1:<admin-port>`. The public listener on `<lib-port>` contains no admin code paths.

The admin has two layers:

- **Shell:** static HTML, CSS and JavaScript with **no data in it**. It is served behind Access, and the service still checks the Access JWT. A browser page load cannot carry a Bearer token, so the shell is all a page load returns.
- **Data plane:** the JSON API (api.md §5). Every data read and every action passes **both** checks:

1. **Cloudflare Access**
   - The whole hostname is protected, never a path, and the policy allows only team emails.
   - The service verifies `Cf-Access-Jwt-Assertion` itself:
     - RS256 signature against the team's `/cdn-cgi/access/certs` keys, cached and refreshed on unknown `kid`;
     - `aud` equals `LIB_ACCESS_AUD`;
     - `iss` equals `https://<team>.cloudflareaccess.com`;
     - `exp` and `nbf` are valid.
   - The JWT's `email` claim is the **actor** in the audit log.
   - So even a request that reached `127.0.0.1:<admin-port>` without passing Access is rejected.
2. **Admin token**
   - Sent as `Authorization: Bearer <token>`.
   - The server stores only `sha256(token)`, in env `LIB_ADMIN_TOKEN_SHA256`, and compares in constant time.
   - **The owner generates the token** and hands it to team members **by file only**, never in chat, email or tickets. The backend operator and the server receive only its SHA-256 hash.
   - Rotation: the owner generates a new token and the hash in `.env` is replaced, then the service restarts.

**Command-line and CI use:** a Cloudflare Access **service token** sends `CF-Access-Client-Id` and `CF-Access-Client-Secret`. Access then issues a JWT, which is verified the same way, with the service token's name as the actor. The admin token is still required.

**Cross-site requests (CSRF):** auth uses a header (Bearer), not a cookie, so cross-site forms cannot act. The admin sends no CORS headers, so browsers block cross-origin reads.

## 3. Admin features (first admin release)

**User interface:** a small static shell (plain HTML and a little vanilla JS, with no framework). All data comes from the JSON API.

1. **Token prompt:** asked once per tab and kept in `sessionStorage`; it is cleared when the tab closes. The shell sends it as `Authorization: Bearer` on every API call.
2. **Libraries page:** a table with id, kind, access, language, published version, status and draft state.
3. **Library page:**
   - Metadata form (title, description, publisher, licence, attribution).
   - Version history.
   - Topic list.
   - Buttons: "New draft from git" (public), "Upload draft" (zip or folder), "Withdraw files…", "Withdraw library…".
4. **Draft page:**
   - The validation report: errors block publishing; warnings need a "publish anyway" checkbox.
   - A diff against the published version: added, removed and changed files, and changed topics.
   - A preview of each file as **escaped plain text** with frontmatter shown as a table. No HTML rendering, so the admin can't be attacked through content.
   - A "Publish as version N+1" button.
5. **Audit page:** a read-only list.

### 3.1 Publishing public content (recommended flow)

Public content changes go through pull requests (owner decision). What gets published must be exactly what is in git:

1. A PR changes `content/public/<lang>/`. CI runs the validator, and the PR is reviewed and merged.
2. In the admin: **New draft from git** → choose a library → pick a commit on `main` (the default is the current head of `main`).
3. **The server checks that the commit is reachable from `main`** by calling `GET /repos/{repo}/compare/main...{sha}` and requiring `ahead_by == 0`, so the commit has nothing that isn't on `main`.
   - Test vectors cover three cases: a commit on main, a commit ahead of main, and a fork-only commit.
   - The draft report shows the commit's CI status, and a red CI blocks publishing.
   - Reason: GitHub serves commits that exist only in a fork through the parent repository's URLs. Without this check, a pasted SHA could publish content that no PR ever reviewed.
4. The server downloads the public repository archive for that commit from GitHub. No token is needed because the repo is public. It then:
   - extracts **safely**:
     - it rejects symlinks, hardlinks, absolute paths and `..`;
     - it caps the extracted total at 64 MiB and 5,000 files;
     - it extracts only `content/public/topics.json`, `content/public/<lang>/`, `content/experts/<expert>/<library>/` and `third_party/icd11/`, all from the same commit;
   - validates, normalizes and builds the manifest and bundle;
   - stores the draft with `source.commit`.
5. A team member reviews the diff and publishes.

**Upload for public libraries is off by default.**

- A config switch can enable it for emergencies, for example when GitHub is unreachable.
- A version published that way has `source: null` in its manifest, and the audit log records "uploaded, not from git".
- Without that switch, every public version is exactly a reviewed `main` commit.

### 3.2 Withdrawing

- **Withdraw files, normal path:**
  1. A PR deletes the files and adds them to `withdrawn.json` (content-spec.md §1).
  2. Build a draft from git and publish.
- **Withdraw files, emergency path:**
  - Select files and give a reason. A new version is published at once without them.
  - The audit log marks it "emergency, pending PR".
  - The next from-git draft is blocked until `withdrawn.json` in git contains the entries. The validator rule `withdrawn.reuse` stops the files from coming back.
- **Withdraw library:** give a reason, and the library's status becomes `withdrawn`.
  - In `/index` it stays as a tombstone (api.md §3.1).
  - Through `open` (later phase) it answers `status: withdrawn`.
  - No new version can be published until it is reinstated. Reinstating publishes a new version with `status: active`, and clients restore the library on their next catalog refresh.
- **Purge** (legal or safety removal only): follows the procedure in package-format.md §6. The admin prints the URL list for the owner's Cloudflare purge.

### 3.3 Share links and QR codes

- For any library, the admin shows the share link (`https://zuchiangmai.com/health/lib#p=<id>`, api.md §4) and an SVG QR code. In phase 1 the `lib link` tool does this.
- It uses the canonical app origin `LIB_APP_ORIGIN`.
- No secret is involved.

### 3.4 Hardening

- **Admin token:** at least 128 bits from a CSPRNG. Rotate it whenever someone with access leaves the team.
- **Admin shell headers:**
  - a strict CSP: `default-src 'self'`, no inline script, `frame-ancestors 'none'`;
  - `Referrer-Policy: no-referrer`.
- **Zip uploads:** the same limits as git extraction (§3.1).
- **CI holds no publish credentials.** GitHub Actions only validates and builds; publishing always starts on the server.
- **Backups:** one runs after every publish, withdrawal or code change (deployment.md §5).

## 4. Expert libraries

**Public expert libraries** (in `content/experts/`, git flow) are in **phase 1** (owner decision A). **Authorized (invite-only) expert libraries**, with upload, in-browser editing and private storage, come in the **later phase**.

- **Create an expert library:**
  - id `expert.<expert-slug>.<library-slug>`, `kind: expert`, `access: invite` or `public`;
  - publisher name and role;
  - licence from the allowed set: public `CC-BY-4.0` or `CC-BY-NC-4.0`; authorized (later phase) `LicenseRef-PhysiMind-Expert-Distribution`, meaning all rights reserved and PhysiMind may distribute. **ND is rejected**;
  - `lang`.
- **Upload:** a zip or a set of `.md` files, plus a `library.json`, or a topic list entered in the form. The same validator applies, and `reviewed` is always `false`.
- **Edit in the browser:** a plain `<textarea>` per file, with no WYSIWYG and no HTML preview. Saving creates a new draft, never edits a published version.
- **Storage:**
  - `access: invite` content goes only to private storage (deployment.md §3) and never to the public blob directory.
  - `access: public` expert libraries normally live in `content/experts/` and use the git flow.
- **Tell experts before upload:**
  - Withdrawn or deleted content stays in server backups for up to about 8 weeks. A legal removal needs a manual backup purge.
  - Content already downloaded to users' devices cannot be recalled.
  - For public expert libraries in git, the history is permanent.
- **Consent record:** the admin records "consent to publish received" (a checkbox plus date) for each expert library. The consent document itself is kept by the team outside the system.

## 5. Invite codes (later phase)

**Handing over invite links:** deliver them to the expert in person or through an end-to-end-encrypted channel. Never post them in group chats, tickets or email threads.


**Issuing a code:**

- Generate 16 random bytes from the OS CSPRNG, encoded as base64url (22 characters).
- Store `sha256(code)`, the library id, `created`, an optional `until` (expiry date), an optional `note`, and `revoked_at`.
  - A plain SHA-256 is sufficient because codes are 128-bit random. A slow hash or pepper adds nothing meaningful. Decided (plan.md §4).
  - **The plaintext is shown once,** together with the share link `https://<app-origin>/health/lib/<pack>#c=<code>` and a QR code (an SVG generated server-side). It is never stored.
- **`note` guidance:** shown in the form. Use batch labels such as "workshop 2026-12" and **never client names**, otherwise the table becomes a client list.

**Group or individual codes:** the expert chooses. Issue one code for a group, or one per person if they want to revoke people individually.

**Revoking a code:** sets `revoked_at` and takes effect immediately. The next `open` with that code answers `404`.

**What is not stored:** use counts, last-used times, IPs or user identifiers. Only the hourly global counters exist (deployment.md §4).

**Manual short codes:** not offered. Links and QR codes only.

## 6. Data model (SQLite)

```sql
pack(id PK, kind, access, title, description, publisher_name, publisher_role,
     lang, license, attribution, status, current_version, consent_at NULL,
     created_at, updated_at)
version(pack, version, manifest_sha256, bundle_sha256 NULL, source_commit NULL,
        published_at, published_by, PRIMARY KEY(pack, version))
draft(id PK, pack, created_at, created_by, source_commit NULL, report_json, state)
blob(sha256 PK, bytes, media_type, visibility CHECK(visibility IN ('public','private')),
     created_at, purged_at NULL)
withdrawn(pack, sha256, path, reason, at, by)
code(id PK, pack, code_sha256 UNIQUE, created_at, created_by, until NULL,
     note NULL, revoked_at NULL)                                  -- later phase
audit(id PK, at, actor, action, pack NULL, version NULL, detail_json)
```

- **Blob bytes** live on disk, named by their hash. The database row's `visibility` decides which directory the bytes are in.
- **The audit trail** records team actions only: actor (team email), action, library, version, a short detail. It never contains code plaintext or content.
