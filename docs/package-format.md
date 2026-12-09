# Package and Manifest Format

Status: **v0.4 (2026-12-09)**. Implemented in `src/core/build.ts`. Read together with [api.md](api.md).

A **library** (also called a "pack") is a versioned set of Markdown files. Each published version has:

- a **manifest**: JSON metadata, the file list with hashes, and the withdrawn list;
- a **bundle**: one JSON file that contains every Markdown file of that version. This is the "single-file library" users download;
- **individual file blobs:** **not in phase 1.** One blob per Markdown file for incremental updates is a possible later optimisation (§5).

Both are content-addressed by SHA-256 and immutable.

---

## 1. Why a JSON bundle, not a zip

| Option | For | Against |
|---|---|---|
| **JSON bundle (chosen)** | Browsers parse it natively; no zip library in the app; HTTP `br`/`gzip` compression gives about the same size as zip; easy to diff and test | Not openable by double-click |
| Zip archive | Familiar; users can unzip it | Needs a zip parser in the browser; zip metadata (timestamps, ordering) makes hashes non-reproducible unless carefully pinned |
| Single concatenated `.md` with delimiters | Human-readable | A delimiter could appear inside content, so parsing is ambiguous |

For people who want to **read** a library, the build tool also produces a human-readable export, `<pack>-v<version>.md` (§7). It is a convenience download, not used by the app.

## 2. Hashing and normalization (normative)

The app deduplicates files by SHA-256, so the app and the server must hash **exactly the same bytes**.

**Markdown file hash.** The build tool normalizes every file before hashing and stores it in normalized form:

1. The file must decode as UTF-8 and is rejected otherwise.
2. A leading byte-order mark (`EF BB BF`) is removed.
3. Line endings are converted: `CRLF` and lone `CR` become `LF`.
4. Nothing else changes: no Unicode normalization, no whitespace trimming, no added final newline.

The hash is the SHA-256 of the resulting UTF-8 bytes. In the bundle and in `open` responses the file appears as a JSON string `text`. The app computes `sha256(new TextEncoder().encode(text))`, which yields the same bytes.

**Manifest and bundle hash.** These are the SHA-256 of the exact bytes served (identity encoding). The build tool serializes JSON deterministically:

- object keys in the order defined in this document;
- no insignificant whitespace;
- UTF-8;
- no trailing newline.

Clients only need to hash the bytes they received. They never re-serialize.

## 3. Manifest

```json
{
  "format": 1,
  "id": "public.en",
  "kind": "public",
  "access": "public",
  "version": 7,
  "status": "active",
  "published": "2026-12-01T10:00:00Z",
  "title": "Common Conditions",
  "description": "Plain-language references for common conditions.",
  "publisher": { "name": "PhysiMind Team", "role": "team" },
  "reviewed": true,
  "reviewer": "medical",
  "lang": "en",
  "license": "CC-BY-4.0",
  "attribution": "PhysiMind Team, CC BY 4.0",
  "source": { "repo": "https://github.com/zuchiangmai/physimind-health-library", "commit": "<40 hex>" },
  "topics": [
    {
      "id": "gout", "title": "Gout",
      "icd11": { "code": "FA25", "uri": "http://id.who.int/icd/release/11/mms/395622227", "browser": "https://icd.who.int/browse/2026-01/mms/en#395622227", "who": { "en": "<WHO en title>", "zh": "<WHO zh title>" } },
      "chapter": "15", "metrics": ["14933-6"], "bytes": 24120
    }
  ],
  "files": [
    { "path": "gout/overview.md", "sha256": "<64 hex>", "bytes": 9120, "topic": "gout" }
  ],
  "bundle": { "sha256": "<64 hex>", "bytes": 3812000 },
  "withdrawn": [
    { "sha256": "<64 hex>", "path": "gout/old-diet.md", "reason": "Outdated dietary guidance", "at": "2026-11-30T09:00:00Z" }
  ],
  "notices": ["<ICD-11 citation>", "<LOINC notice>"],
  "loinc": { "version": "2.83", "terms": { "14933-6": { "name": "Urate [Moles/volume] in Serum or Plasma", "status": "ACTIVE" } } },
  "sig": null
}
```

### Field rules

- **`format`:** the major format version. A client that sees a higher `format` must not import the library.
- **`id`, `kind`, `access`, `status`, `publisher`, `reviewed`, `reviewer`, `lang`, `license`:** as in api.md §2.2 and §3.1.
  - `lang` is `en` or `zh-Hans` in phase 1. It is a BCP 47 tag, so more languages can be added later without a format change.
  - `license` is an SPDX id: `CC-BY-4.0` for public disease libraries; `CC-BY-4.0` or `CC-BY-NC-4.0` for public expert libraries, as chosen in the expert's agreement.
- **`version`:** a positive integer that only increases and **may skip numbers**. It is the number of first-parent commits on `main`, up to the published commit, that touched the library's inputs (deployment.md §7). Clients reject a manifest whose version is not higher than the installed version.
- **`published`:** the committer time of the last commit that touched the library's inputs, not the wall-clock publish time. Together with git-derived versions this makes the manifest **byte-identical** whenever the same commit is built again, and unchanged across publishes that don't touch the library.
- **`source`:** `repo` is this public repository; `commit` is the last commit that touched the library's inputs, so anyone can check out exactly that content.
- **`topics`:** the unit of on-device selection. Each file belongs to exactly one topic. `bytes` is the sum of the topic's file sizes.
- **`files[].path`:** a relative POSIX path inside the library.
  - No `..`, no leading `/`, and only the characters `[a-z0-9._/-]`.
  - Unique within a version.
  - Used for display and for the human-readable export only. Identity is `sha256`.
- **`bundle`:** absent in manifests returned by `POST /open`. Authorized content is delivered inline instead.
- **`withdrawn`:** cumulative and never shortened. Each entry covers a file the team withdrew because it was wrong. It is copied from the library's `withdrawn.json` in git (content-spec.md §1). `/index` repeats the hashes as `withdrawnFiles`, so clients apply withdrawals without fetching the manifest.
  - A withdrawn file is not in `files`.
  - The client removes any local copy with that hash from this library. It also shows `reason` once.
  - Removing a file from `files` without listing it in `withdrawn` is an ordinary edit, not a withdrawal.
  - The builder refuses a version whose `files` contain any hash in `withdrawn`.
- **`topics[].icd11`, `notices`:** as in api.md §3.1. ICD-11 data always travels as code + WHO title + URI, with the WHO citation (licence requirement).
- **`license`:** the licence of the Markdown text only. Embedded WHO data carries its own notice.
- **`source.commit`:** always set for libraries built from git. A version built from an upload (admin variant only, off by default for public libraries) has `source: null`.
- **`loinc`:** present when the library uses LOINC codes (topic or file `metrics`): the LOINC release and, for each code, its `LONG_COMMON_NAME` and status. Required by the LOINC licence §10.3 (api.md §3.1).
- **`sig`:** reserved for a future signature and always `null` now.
  - Planned meaning: an Ed25519 signature over the manifest serialized with `sig` set to `null`.
  - Adding it later needs no format change. Clients ignore `sig` until a later app version checks it.

## 4. Bundle

```json
{
  "format": 1,
  "id": "public.en",
  "version": 7,
  "files": [
    { "path": "gout/overview.md", "sha256": "<64 hex>", "text": "---\ntitle: Gout overview\n…" }
  ]
}
```

- The bundle contains every file in `manifest.files`, in the same order, and nothing else. Library metadata lives in the manifest.
- The bundle cannot contain its own hash, which is why the manifest and bundle are separate blobs.
- **Verification by the app:**
  1. Verify `sha256(bundle bytes) == manifest.bundle.sha256`.
  2. For every file, verify `sha256(text)`.
  3. Reject the whole bundle on any mismatch.

## 5. Updating a library (client side)

1. Get the new manifest hash from `/index` (api.md §3.1) and fetch `/b/<hash>`. Verify it; reject `version` ≤ local version.
2. **Phase 1: fetch the whole bundle** (`/b/<bundle sha>`), verify it, and replace the library's files:
   - import only the topics the user selected;
   - remove files that are gone or withdrawn;
   - apply the new metadata.

   Every user of a library fetches the same two blobs, whatever they selected (privacy rule 3).
3. Withdrawals don't wait for an update. They are applied from `/index` `withdrawnFiles` on every catalog refresh.

**Later optimisation (not in phase 1):** per-file blobs, where a client fetches **every** added file whether or not its topic is selected, so the request sequence still depends only on library versions.

Authorized libraries (later phase) refresh through `POST /open` with `have`. The response carries every file of the new version inline.

## 6. Retention

- Public blobs (manifests and bundles) are kept on the server indefinitely, so old manifests remain resolvable. A server rebuilt from git has only the blobs of the versions it rebuilt.
- **Purge** is only for legal or safety reasons, and follows a fixed procedure:
  1. Publish a version without the file and list it in `withdrawn.json`.
  2. The tool finds **every bundle that contains the file's hash** and purges them. Purged blobs answer `410 gone`, and clients stop retrying them.
  3. The tool prints the exact URLs. **The owner** purges them in Cloudflare (purge by URL); the server holds no purge token. The edge TTL of 1 day bounds the damage if this step is missed.
  4. Remove the readable export from any GitHub release that contains it.
  5. *(Later phase, when backups exist)* Purge the backup archives that contain it.
  6. Record each step in the publish log or audit log.
- **Browsers** may keep a purged blob in their own cache, because public blobs are `immutable` for a year. Purging cannot recall what is already on devices.
- Authorized content is stored separately (deployment.md §3) and is never served on `/b`.

## 7. Human-readable export

The build tool and the admin can emit `<pack>-v<version>.md`. It is a single Markdown file:

1. A header block with the library title, publisher, version, licence and attribution, and the text "Expert opinion, not reviewed" for expert libraries.
2. A table of contents grouped by chapter and topic.
3. Each file in turn under a `## <title>` heading. Its frontmatter becomes a small metadata line, and its headings are demoted by one level.
4. For each topic with ICD-11 data: the code, the verbatim WHO title and the WHO URI **together** (licence §1.2.3). The WHO citation goes in the header block.

The export is for reading, printing and personal import. It has no hash guarantees and the app's update logic does not use it.

For public libraries it may be published as a GitHub release asset. It is not served from the API (decided, plan.md §4).

## 8. Size and count limits

| Item | Limit |
|---|---|
| Files per library | 2,000 |
| Single file | 1 MiB |
| Public bundle | 32 MiB decoded hard limit; target ≤ 16 MiB (warning above) |
| Authorized library (whole, inline in `open`) | 10 MiB decoded |
| Path length | 200 characters |
| Topics per library | 1,000 |
