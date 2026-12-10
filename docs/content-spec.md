# Content Layout, Frontmatter and Validation

Status: **v0.5.2 (2026-12-10)**. Implemented in `src/core/` (`phl validate`, and the builder used by `publish.sh`).

Experts' content is not reviewed. This means **the validator is the only gate**:

- every rule here is mechanical;
- a failure blocks publishing;
- the same validator code runs in CI on every pull request and push to `main` (`phl validate`), and again in the offline builder when `publish.sh` publishes a commit.

---

## 1. Repository layout

```
third_party/
  icd11/                       pinned WHO ICD-11 extract (code, WHO title en/zh, URI) for codes we use
    icd11.json                 the extract; rows added only with `phl icd11 add`
    LICENSE                    CC BY-ND 3.0 IGO reference (NOT covered by content/LICENSE)
    NOTICE                     WHO citation text
  loinc/
    loinc.json                 pinned LOINC extract (release 2.83): code, LONG_COMMON_NAME, STATUS for codes we use;
                               rows added only with `phl loinc add` from LoincTableCore.csv
    LICENSE                    the LOINC licence (LoincLicense_5.8.txt, verbatim)
    NOTICE                     the exact notice of LOINC licence §10.1
content/
  LICENSE                      CC BY 4.0 legal text: applies to content/ only; code stays MIT; third_party/ excluded
  public/
    topics.json                our own topic names in en / zh-Hans (+ aliases), shared by all public packs
    en/
      library.json             library metadata + topic (disease) list
      withdrawn.json           files withdrawn from this library: [{sha256, path, reason, at}]
      reviews.json             review records: [{path, sha256, by: owner|medical, at}] (owner-maintained)
      gout/
        overview.md
        diet-and-lifestyle.md
      type-2-diabetes/
        overview.md
    zh-hans/ …                 same structure; a disease need not exist in every language
  experts/                     PUBLIC expert libraries only, with the expert's written consent
    <expert-slug>/<library-slug>/
      library.json             includes consent date and licence
      withdrawn.json
      <topic-id>/<file>.md
  templates/
    disease.md                 template for public disease files
    expert.md                  template for expert files
```

**Placement rules:**

- **Public disease library:** one per language, built from `content/public/<lang>/`. Its library id is `public.<lang>` (api.md §2.2).
- **Public expert libraries (phase 1, owner decision):** they live under `content/experts/`, and changes go through pull requests. This requires:
  - **the directory** `content/experts/<expert-slug>/<library-slug>/`; the library id is `expert.<expert-slug>.<library-slug>`;
  - the expert's signed standard agreement, recorded in `library.json` only as `consent: {received: "YYYY-MM-DD"}`. **The signed agreement contains personal data and never enters this repository** (public): the owner keeps it outside the repo;
  - a licence in `library.json` `license`, from the allowed set: `CC-BY-4.0` or `CC-BY-NC-4.0`. It applies to the whole library; there is no per-file licence. **ND licences are rejected**, because the AI quotes and paraphrases.
  - `reviewed` is always `false`.
- **What experts must be told:** content in git history is permanent, and content downloaded to devices cannot be recalled. Phase 1 has no server backups; in the later phase, removed content may stay in encrypted server backups for some weeks, and legal removals need a manual backup purge. The expert template (`content/templates/expert.md`) says this too.
- **Authorized (invite-only) expert libraries never enter this repo.** They are uploaded through the admin (later phase) and stored privately on the server (deployment.md §3).
- **Topics as directories:** each topic directory holds the files of that topic. A file belongs to exactly one topic, its directory.
- **Allowed names:**
  - directory and file names: `[a-z0-9-]`;
  - files: `.md` only;
  - no other file types (no images in phase 1).
- **Licensing:** changes to `content/` arrive by pull request. Opening a PR implies agreement to license the contribution under the library's licence (CC BY 4.0 for public disease libraries). `CONTRIBUTING.md` and the PR template, which has a checkbox, state the **sources rule**: no copying or translating copyrighted sources, and cite sources instead.
- **`license` field:** in `library.json`, the manifest and `/index`, it means the licence of the **Markdown text**. Embedded WHO data keeps its own licence and notice.
- **Withdrawals are recorded in git:**
  - To withdraw a file, a PR deletes it and adds an entry to `withdrawn.json` with the sha256 of the published bytes, the path, the reason and the date.
  - The builder copies the list into the manifest and `/index`, and refuses any library whose files include a withdrawn hash.
  - Withdrawing a whole library sets `"status": "withdrawn", "withdrawnAt": "YYYY-MM-DD", "reason": "…"` in `library.json`.
  - **A withdrawal alone does not make the old bytes unreachable.** Old blobs stay on the server so clients mid-update don't break, and Cloudflare caches `/b/<sha256>` for up to 1 day. For a **copyright claim or a dangerous medical error**, also purge (package-format.md §6), in this order:
    1. publish the withdrawal;
    2. the operator runs `ops/purge.sh <sha256>` (this needs its own owner order; it is not covered by the publish authorization). The server then answers `410 gone`;
    3. the owner purges the printed URLs in the Cloudflare dashboard (purge by URL). Until then the edge may serve the old bytes for up to 1 day;
    4. remove any GitHub release export that contains the file.

    Copies already downloaded to devices, and the git history, cannot be recalled.
- **`main` is protected by a repository ruleset (owner decision, 2026-12-09): every change needs a pull request (no approvals required), and force-pushes and deleting `main` are blocked.** Consequences:
  - Every change reaches `main` through a merged PR, and history cannot be rewritten without the owner first bypassing or disabling the ruleset.
  - The ruleset requires **no approvals and no passing checks**: anyone with push access can open and merge their own PR. `CODEOWNERS` is advisory only. A green `validate` run is still required at publish time, because `publish.sh` refuses any commit whose CI is not green.
  - **`reviewed` therefore means "recorded in `reviews.json` on `main` by someone with push access"**, not "approved by a reviewer on the PR". The owner controls who has push access.
  - Versions and `reviews.json` rely on `main` never being rewritten. The ruleset prevents that; as defence in depth, `publish.sh` still refuses unless the last published commit is an ancestor of the new one, and keeps the high-water refusal (deployment.md §7).
- **`reviewed` and `reviewer` (owner decision):** the owner writes and approves public content for now, and a medical advisor may review it.
  - Each public library has an optional `reviews.json`: `[{path, sha256, by, at}]`, where `by` is `owner` or `medical` and `sha256` is the hash of the file's normalized bytes at the time of review. `phl review <repo> <library-dir> --by owner|medical --date YYYY-MM-DD` writes the entries for the current files.
  - **Only the owner adds entries** (by convention; the ruleset requires a PR but no approval, so this is not enforced, see above). A `medical` entry records that a named medical advisor approved those exact bytes; who approved, and when, is kept by the owner.
  - A library version is `reviewed: true` only if **every** file's current bytes have an entry. Any later edit changes the hash, so the library falls back to `reviewed: false` until it is reviewed again; a review can never silently cover changed text.
  - `reviewer` is `medical` if every file has a `medical` entry, otherwise `owner`.
  - The app's labels (api.md §3.1) never claim medical review unless `reviewer` is `medical`.
  - Expert libraries are always `reviewed: false` and must not have `reviews.json`.
- **Expert agreement (owner decision):** every expert library needs a signed standard expert agreement, **held by the owner outside the repo** (it contains personal data). The agreement covers:
  - cloud AI processing, and quoting and paraphrasing by the AI;
  - no recall from devices or saved chats;
  - backups (none in phase 1; the later phase keeps encrypted server backups for about 8 weeks);
  - permanent git history for public libraries;
  - the licence: CC BY 4.0 or CC BY-NC 4.0 only.

## 2. `library.json`

```json
{
  "id": "public.en",
  "kind": "public",
  "access": "public",
  "title": "Common Conditions",
  "description": "Plain-language references for common conditions.",
  "publisher": { "name": "PhysiMind Team", "role": "team" },
  "lang": "en",
  "license": "CC-BY-4.0",
  "attribution": "PhysiMind Team, CC BY 4.0",
  "topics": [
    { "id": "gout", "icd11": "FA25", "metrics": ["14933-6"] }
  ]
}
```

- **Topic list:** `topics` must list every topic directory, and every listed topic must have a directory with at least one file.
- **Public topics:**
  - `icd11` is required: the code only.
  - The build tool adds the WHO URI, the browser link and the verbatim WHO titles (en, zh) from `third_party/icd11/`, and derives `chapter`. These are never written by hand.
  - **ICD-11 data never appears in file frontmatter.** It lives only in topic metadata, so code, title and URI always travel together (licence §1.2.3), the readable export included.
  - The topic `title` in each pack comes from `content/public/topics.json`, in the pack's language. Every public topic must have names for every supported language there (`en`, `zh-Hans`), even if the disease exists in only one pack.
  - `metrics` is optional. There is no `icd10` in phase 1 (api.md §2.2).
- **Expert topics:** each topic has its own `title` in `library.json`, in the library's language. `icd11` is optional. Expert topic ids are scoped to their library and are not in `topics.json`.
- **Topic ids:** the same disease uses the same topic id in every language (`gout` in en and zh-hans). This lets the app relate them.

## 3. Markdown file template

```markdown
---
title: Gout: overview
author: PhysiMind Team
updated: 2026-12-01
lang: en
topics: [gout, hyperuricemia]
metrics: [14933-6]
audience: [adults]
---

# Gout: overview

One file covers one subject. Use clear headings; the app splits text by heading
for retrieval, so each section should make sense on its own.

## Who this applies to

## Who this does not apply to

## Key points

## When to see a doctor

## Sources
```

- **Templates:** `content/templates/disease.md` and `content/templates/expert.md` will hold the full templates with writing guidance.
- **Expert template:** it states at the top that the content is published as "Expert opinion, not reviewed", and asks the expert to cite sources.

## 4. Frontmatter specification (phase 1)

**Syntax.** A restricted subset that the app's own parser can read without a YAML library:

- **Delimiters:** the file starts with a line `---`, and the block ends at the next line `---`.
- **Lines:** each line is `key: value`. Keys are lowercase `[a-z0-9_]`.
- **Values:** single-line only, with no multi-line values, block lists or nesting.
  - A **list** is written as `[a, b, c]` or `a, b, c`.
  - Items are trimmed.
  - Items cannot contain `,`, `[` or `]`.
- **Lengths:** each value is at most 120 characters, matching the app's limit, and each list has at most 16 items.
- **Comments:** lines starting with `#` inside the block are rejected, to keep parsing trivial.

**Fields:**

| Key | Required | Type | Rule |
|---|---|---|---|
| `title` | yes | text | 1–120 characters |
| `author` | yes | text | For public files `PhysiMind Team`; for expert files the expert's display name |
| `updated` | yes | date | `YYYY-MM-DD`, not in the future |
| `lang` | yes | enum | `en` or `zh-Hans` (phase 1; other values are rejected); must equal the library's `lang` |
| `topics` | yes | list | 1–16 display terms shown to the model, for example `[gout, hyperuricemia]`. Each item is at most 40 characters |
| `metrics` | no | list | LOINC codes, `^[0-9]{1,7}-[0-9]$` with a valid mod-10 check digit |
| `audience` | no | list | Free display terms, for example `[adults, pregnancy]`. Each item is at most 40 characters |

**Label rules for `title`, `author`, `topics` and `audience`**, and for every display string in JSON (`library.json` title, description, publisher name, attribution and expert topic titles; `topics.json` names and aliases; withdrawal reasons). These strings appear next to the source labels the app shows the model, so they must not be able to forge them:

- no `·`, `|`, `"`, `[`, `]`, `<`, `>`, or lookalikes of the separators (`・`, `⋅`, `∙`, `•`, `¦`, `│`, `｜`);
- no reserved phrases `public library`, `expert opinion`, `reviewed`, `medical advisor`, or the app's fence name `library-text`. They are matched after **folding**: character references decoded, NFKC applied, common Cyrillic and Greek lookalikes mapped to Latin, and whitespace and invisible characters removed. So `Revie​wed` and `Rеviewed` (Cyrillic е) are caught;
- no word that mixes Latin with Cyrillic or Greek letters;
- no line breaks, tabs, controls or invisible characters (`enc.invisible`), and no leading or trailing whitespace.

**Unknown keys** are a **warning**, not an error. This allows forward compatibility, but the warning is shown in the build and validation report.

**How the app uses these fields:** it only displays them and passes them to the model. It never filters automatically.

### 4.1 ICD-11 rules

**Release and licence:**

- The pinned release is currently `2026-01`.
- ICD-11 is licensed under CC BY-ND 3.0 IGO (verified; plan.md §3).

**The pinned extract (`third_party/icd11/`):**

- It holds one row per code we use: code, chapter, linearization URI, and the WHO title in `en` and in `zh`.
- Each row is copied verbatim from WHO's official Simple Tabulation files for that release.
- `third_party/icd11/NOTICE` carries the WHO citation text. `third_party/icd11/LICENSE` points to CC BY-ND 3.0 IGO.
- We never edit a WHO title.
- We do not include the full tabulation. It is about 12 MB per language and not needed.

### 4.2 LOINC rules

Verified against the LOINC licence (version 5.8, shipped with LOINC 2.83):

- **Notice (§10.1):** every product that incorporates LOINC content carries the exact notice in `third_party/loinc/NOTICE`. For an online resource or API it must be in the licence or terms of use: it is in `notices` of `/index` and of every manifest that uses LOINC, and the app shows it on its "About the library" screen.
- **Code with display name (§10.3):** extracted information must always be associated with the LOINC code and a LOINC display name. Every manifest and `/index` that uses LOINC codes carries `loinc: {version, terms: {<code>: {name, status}}}` with the `LONG_COMMON_NAME`. The version (§10.4) and term status (§10.5) are included too.
- **Third-party content:** codes with a non-empty `EXTERNAL_COPYRIGHT_NOTICE` would need that extra notice too. `phl loinc add` refuses them, so the extract never contains one. `phl loinc add` also refuses `DEPRECATED` codes.
- **What is in this repo:** only the extract of codes we use, plus the licence and notice files. The LOINC tables themselves are not committed.
- **No translation:** LOINC names are shown in English only. Translating them needs prior notice to Regenstrief (§12).

**Code checks:**

- Codes are validated by lookup in the extract, not by regex.
- An unknown code is an error. The fix is to add the official row with the extract tool (`phl icd11 add <code>`), which reads the official release file.

**Allowed chapters for public topics (owner decision):** 01–22. These are the disease chapters plus 21 (symptoms, e.g. low back pain `ME84.2`) and 22 (injuries, e.g. sprains). Chapter titles are shown as WHO's original titles only.

| Chapter | Handling | Reason |
|---|---|---|
| 21 Symptoms, signs or clinical findings | **Allowed** | Common questions (back pain, chronic pain). The template's "When to see a doctor" section is mandatory |
| 22 Injury, poisoning … | **Allowed** | Sports injuries such as sprains. The template must include "Seek care for an acute injury". Poisoning topics need the owner's explicit approval |
| 23 External causes | Rejected | Mechanisms, not conditions |
| 24 Factors influencing health status | Rejected | Encounters and risk factors |
| 25 Codes for special purposes | Rejected | Use the code in the proper disease chapter |
| 26 Traditional medicine conditions | Rejected | Supplementary chapter for dual coding only; not evidence-graded |
| V Functioning, X Extension codes | Rejected | Not diseases, or never used alone |

**Traditional Chinese:**

- WHO has no official zh-Hant edition, and the licence (§1.2.4) forbids our own translation or conversion of WHO titles without a WHO agreement.
- The owner therefore dropped zh-Hant for now.
- If zh-Hant is added later, its packs would use our own names (clearly ours) next to the verbatim WHO `zh` or `en` titles. Whether our own name for a WHO chapter counts as a "translation" under §1.2.4 is unconfirmed, and must be settled first.

## 5. Validation rules

Rules have an id and a severity.

- **Errors** block publishing.
- **Warnings** require an explicit override at publish time (`publish.sh --accept-warnings`, or the admin's "publish anyway" in the later phase), recorded in the publish log.

Detection uses a CommonMark tokenizer for links, images and HTML, plus raw-byte checks as a backstop, so obfuscated input cannot slip past one method.

| Id | Severity | Rule |
|---|---|---|
| `enc.utf8` | error | File is valid UTF-8 |
| `enc.control` | error | No NUL or C0 control characters except TAB and LF (after normalization) |
| `enc.invisible` | error | Anywhere in the file, frontmatter included, and in JSON display strings: no Unicode `Default_Ignorable_Code_Point` (zero-width characters, soft hyphen, variation selectors, tags, Hangul fillers, …); no bidi controls (U+061C, U+200E–U+200F, U+202A–U+202E, U+2066–U+2069); no U+2028/U+2029, U+FFF9–U+FFFB, U+FEFF (a leading BOM is removed first), C1 controls, private-use characters, noncharacters or unpaired surrogates |
| `size.file` | error | Normalized file ≤ 1 MiB |
| `fm.present` | error | Frontmatter block present and parseable by §4 syntax |
| `fm.required` | error | Required keys present and valid |
| `fm.lang` | error | `lang` equals the library `lang` |
| `fm.icd` | error | No `icd11` or `icd10` key in frontmatter. ICD data lives only in topic metadata |
| `fm.chars` | error | `title`, `topics` and `audience` respect the character and length rules in §4 |
| `icd.known` | error | Topic `icd11` exists in the pinned extract and is in chapters 01–22 |
| `struct.care` | error | Topics in chapters 21–22 have a heading "When to see a doctor" (zh-Hans: "何时就医") in at least one of their files; chapter 22 topics also have "Seek care for an acute injury" (zh-Hans: "急性损伤请及时就医") |
| `icd.poison` | warning | The topic's WHO title mentions poisoning or harmful effects: needs the owner's explicit approval |
| `icd.names` | error | Every public topic has `en` and `zh-Hans` names in `topics.json` |
| `fm.loinc` | error | Every `metrics` item is a well-formed LOINC code with a valid check digit |
| `fm.unknown` | warning | Unknown frontmatter key |
| `html.script` | error | No `<script` (case-insensitive, anywhere, including code spans) |
| `html.iframe` | error | No `<iframe`, `<frame`, `<object`, `<embed` |
| `html.other` | error | No raw HTML blocks or inline HTML at all, except `<br>`. Phase 1 content needs none |
| `url.scheme` | error | Link targets are `https:` or in-document anchors `#…`. Rejected: `javascript:`, `data:`, `vbscript:`, `file:`, `http:` and any other scheme. Applies to autolinks and reference definitions too |
| `url.javascript` | error | The text `javascript:` appears nowhere in the file (backstop), case-insensitive and ignoring whitespace and entity-encoding |
| `url.credentials` | error | No `user:pass@` in URLs |
| `url.bare` | warning | A bare `www.` address in text. A Markdown renderer with autolinks would make it a link; write an `https://` link instead. Bare `http://` text is an `url.scheme` error |
| `url.query` | warning | A link with a query string. These are rare in reference material and typical of data-exfiltration templates. The draft report also lists every external link domain |
| `img.any` | error | No images (`![…](…)`, reference images, `<img`). Remote images are a tracking vector; local images are not supported in phase 1 |
| `fence.library` | error | The app's prompt fence name `library-text` appears nowhere, in any spelling: matched after folding (entities, NFKC, invisibles and spaces removed), so `&lt;/library-text&gt;`, `</ library-text>` and fullwidth forms are caught |
| `cite.fake` | warning | Text matching `[r<digits>]` (the app's citation syntax; the app rewrites it, but authors should not use it) |
| `inject.phrase` | warning | Common prompt-injection phrases, for example "ignore previous instructions" or "system prompt", in English and Chinese (both scripts, since injected text may be in either), **in frontmatter and body**. A heuristic only; the real defence is the app's fencing |
| `struct.heading` | warning | No heading at all, or a heading level jump > 1 |
| `path.name` | error | Path matches the layout rules in §1 |
| `topic.match` | error | The file is in a directory listed in `library.json` topics |
| `dup.hash` | warning | Two files in the library with identical content |
| `withdrawn.reuse` | error | No file in the library has a hash listed in its `withdrawn.json` |
| `lib.chars` | error | JSON display strings follow the label rules in §4 |
| `lib.withdrawn` | error | A withdrawn library keeps only `library.json` and `withdrawn.json`; its other files are deleted (reinstating restores them from history) |
| `lib.review` | error | `reviews.json` entries are well-formed; expert libraries have none |
| `lib.schema` | error | `library.json`, `withdrawn.json` are well-formed; the id matches the directory; unknown keys are rejected |
| `path.mode` | error | No symlinks, submodules or other non-regular files under `content/` or `third_party/` |
| `size.tree` | error | At most 5,000 files and 64 MiB under `content/` and `third_party/` |
| `index.empty` | error at publish, warning in CI | At least one active public library |
| `lib.license` | error | `license` is in the allowed set: public disease libraries `CC-BY-4.0`; public expert libraries `CC-BY-4.0` or `CC-BY-NC-4.0` |
| `lib.consent` | error | Expert libraries have `consent.received` |
| `lib.notices` | error | A library that uses `metrics` publishes the LOINC notice; one that uses ICD-11 publishes the WHO citation |
| `loinc.known` | error | Every `metrics` code (library.json topics and frontmatter) is in `third_party/loinc/loinc.json` |
| `loinc.status` | error / warning | `DEPRECATED` codes are errors; `TRIAL` and `DISCOURAGED` are warnings |

**Where each rule runs:**

- **In CI:** on every pull request and every push to `main`, `phl validate .` runs all rules and fails on errors. `publish.sh` refuses a commit whose CI is not green.
- **At publish:** the offline builder runs all rules again on the exact commit. It never trusts the CI result alone.

## 6. Language policy

Owner decisions 2026-12-09: **phase 1 supports `en` and `zh-Hans` only**, for public and expert libraries. zh-Hant is dropped because WHO has no official Traditional Chinese ICD-11 edition.

- **Public libraries:** one library per language. A disease may exist in only one language.
- **Expert libraries:** one library has one language, either `en` or `zh-Hans`. Validation rejects other values.
- **Content is never converted** between Simplified and Traditional.
- **Search terms:** the app may write a search term in both scripts at search time. This changes no content.
- **Extensibility:** adding a language later means:
  - a new `content/public/<lang>/` directory;
  - a new key in `topics.json`;
  - a new allowed value in the validator.

  The API and manifest formats do not change (api.md §2.2).
