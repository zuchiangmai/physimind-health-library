# physimind-health-library

Markdown health knowledge library for PhysiMind: common-condition references and expert packs from nutritionists, coaches and medical advisors, plus manifests and packaging tools. For reference only, not medical advice.

## What is here

| Path | Contents |
|---|---|
| `content/` | Public library content (CC BY 4.0 unless a library says otherwise), templates |
| `third_party/` | WHO ICD-11 extract (CC BY-ND 3.0 IGO) and the LOINC notice. Not covered by the repo's licences |
| `src/core/` | Validator and builder: Markdown → manifest + bundle + catalog |
| `src/server/` | Public read-only API (`/h/1/lib/index`, `/b/<sha256>`, `/ping`) |
| `src/cli.ts` | `phl` command line: validate, build, review, link/QR, ICD-11 extract |
| `ops/` | `publish.sh` and `purge.sh`, run on the server |
| `docs/` | API contract, package format, content spec, deployment, plan |

## Common tasks

Requires Node.js 24.

```sh
npm ci
npm test                         # unit, integration and git-based tests
node src/cli.ts validate .       # validate content (CI runs this on every PR)
node src/cli.ts review . content/public/en --by owner --date 2026-12-09
node src/cli.ts link public.en --svg public-en.svg
bash test/e2e/publish-e2e.sh     # publish.sh end to end (Linux)
```

Adding an ICD-11 code: download WHO's official Simple Tabulation files for the pinned release, then

```sh
node src/cli.ts icd11 add FA25 --en SimpleTabulation-ICD-11-MMS-en.txt --zh SimpleTabulation-ICD-11-MMS-zh.txt
```

## Container image

The published image is [`jayden4sudo/physimind-health-library`](https://hub.docker.com/r/jayden4sudo/physimind-health-library) on Docker Hub, built from this repo's `Dockerfile`. The `latest` tag is only for discovery. A deployment always pins the image by digest (`jayden4sudo/physimind-health-library@sha256:…`), and that same `image@digest` goes in `publish.conf` as `LIB_IMAGE`. See [docs/deployment.md](docs/deployment.md).

## Contributing content

Changes to `content/` go through pull requests and must pass `validate`. Read [docs/content-spec.md](docs/content-spec.md) and use the templates in `content/templates/`. Never commit personal health data, signed expert agreements, secrets or invite codes: this repository is public.

## Licences

Code: MIT (`LICENSE`). Content: see `content/LICENSE`. ICD-11 data: see `third_party/icd11/LICENSE`.
