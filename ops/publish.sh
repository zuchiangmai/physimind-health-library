#!/usr/bin/env bash
# Publish one reviewed commit of the public repo (deployment.md §7).
#
#   publish.sh <full 40-hex commit> [--accept-warnings]
#
# Layout (all relative to ROOT, the parent of this script's directory):
#   pub/blobs/<aa>/<sha256>     content-addressed manifests and bundles (append-only)
#   pub/releases/<commit>/      index.json + release.json of one published commit
#   pub/current                 relative symlink -> releases/<commit>
#   pub/purged                  purged blob hashes (see purge.sh)
#   state/versions.json         high-water guard (versions themselves are derived from git)
#   state/publish.log           append-only publish log
#   git/                        bare clone of the public repo (main only)
#   publish.conf                LIB_IMAGE=<image@digest>   (root-owned, written at deploy)
#   state/stage.*               temporary build output, removed on exit
#
# ROOT itself, ops/ and publish.conf are root-owned and not writable by the deploy user;
# the script writes only under pub/, state/ and git/.
#
# Host requirements: bash, git, curl, coreutils, flock, and `sudo -n docker run` only.
# Everything that parses JSON or Markdown runs inside the deployed image with --network none.
set -euo pipefail
umask 022

REPO_SLUG="zuchiangmai/physimind-health-library"
REPO_URL="https://github.com/${REPO_SLUG}.git"
REQUIRED_CHECK="validate"

die() { printf 'publish: %s\n' "$*" >&2; exit 1; }

[[ $# -ge 1 && $# -le 2 ]] || die "usage: publish.sh <40-hex commit> [--accept-warnings]"
COMMIT="$1"
ACCEPT=""
if [[ $# -eq 2 ]]; then
  [[ "$2" == "--accept-warnings" ]] || die "unknown option: $2"
  ACCEPT="--accept-warnings"
fi
# Validate before git or anything else sees the argument.
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "commit must be a full 40-character lowercase hex SHA"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
PUB="$ROOT/pub"
GIT="$ROOT/git"
STATE="$ROOT/state"
CONF="$ROOT/publish.conf"
[[ -d "$PUB/blobs" && -d "$PUB/releases" && -d "$STATE" ]] || die "missing $PUB/blobs, $PUB/releases or $STATE"
[[ -f "$CONF" ]] || die "missing $CONF"
# Read the image name without sourcing (no code execution from the config file).
IMAGE="$(sed -n 's/^LIB_IMAGE=\([A-Za-z0-9][A-Za-z0-9._/:@-]*\)$/\1/p' "$CONF" | head -n1)"
[[ -n "$IMAGE" ]] || die "LIB_IMAGE is not set in $CONF"

exec 9>"$STATE/publish.lock"
flock -n 9 || die "another publish is running"

run_image() {
  sudo -n docker run --rm --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user "$(id -u):$(id -g)" --tmpfs /tmp "$@"
}

# 1. Fetch main, read-only, no credentials, fixed refspec.
if [[ ! -f "$GIT/HEAD" ]]; then
  git init --bare --quiet "$GIT"
fi
git --git-dir="$GIT" -c protocol.allow=never -c protocol.https.allow=always \
  fetch --quiet --no-tags --no-recurse-submodules "$REPO_URL" "+refs/heads/main:refs/remotes/origin/main"

# 2. The commit must exist and be reachable from main (fork-only or unmerged commits fail).
git --git-dir="$GIT" cat-file -e "${COMMIT}^{commit}" 2>/dev/null || die "commit $COMMIT is not on main"
# Only commits on main's first-parent chain: a commit inside a merged PR branch is an
# ancestor of main but was never main's state (and its version count follows the branch).
# (No pipe into grep -q: under pipefail an early grep exit kills rev-list with SIGPIPE.)
FIRST_PARENTS="$(git --git-dir="$GIT" rev-list --first-parent refs/remotes/origin/main)"
grep -qxF "$COMMIT" <<<"$FIRST_PARENTS" \
  || die "commit $COMMIT is not on main's first-parent history (a commit inside a merged branch?)"

# 2b. History must never have been rewritten: the last published commit must be an
#     ancestor of (or equal to) the new one. main's ruleset already blocks force-pushes;
#     this is defence in depth (e.g. if the ruleset is bypassed or disabled). The bare cache keeps the old objects, so the check works
#     even after the old history vanished from GitHub.
if [[ -f "$STATE/versions.json" ]]; then
  PREV="$(sed -n 's/^{"commit":"\([0-9a-f]\{40\}\)".*$/\1/p' "$STATE/versions.json")"
  [[ -n "$PREV" ]] || die "cannot read the last published commit from $STATE/versions.json"
  git --git-dir="$GIT" cat-file -e "${PREV}^{commit}" 2>/dev/null \
    || die "last published commit $PREV is missing from the git cache; refusing (history rewritten?)"
  git --git-dir="$GIT" merge-base --is-ancestor "$PREV" "$COMMIT" \
    || die "last published commit $PREV is not an ancestor of $COMMIT: main was rewritten or $COMMIT is older. Fix main with a forward commit (docs: deployment.md §7); never publish around it"
fi

# 3. CI must be green. Unknown, pending, rate-limited or failed all mean refuse.
CI_JSON="$(curl -fsS --proto '=https' --max-time 20 -H 'Accept: application/vnd.github+json' \
  "https://api.github.com/repos/${REPO_SLUG}/commits/${COMMIT}/check-runs?per_page=100")" || die "CI status unknown (GitHub API unreachable or rate-limited)"
printf '%s' "$CI_JSON" | run_image -i "$IMAGE" node /app/src/cli.ts ci-check --require "$REQUIRED_CHECK" || die "CI is not green for $COMMIT"

# 4. Build offline with the deployed image's builder. Content is read from git as data.
STAGE="$(mktemp -d "$STATE/stage.XXXXXX")"   # ROOT is root-owned; state/ belongs to the deploy user
trap 'rm -rf "$STAGE"' EXIT
STATE_ARGS=()
if [[ -f "$STATE/versions.json" ]]; then
  STATE_ARGS=(--state /state/versions.json)
fi
run_image -v "$GIT:/repo:ro" -v "$STATE:/state:ro" -v "$STAGE:/out" "$IMAGE" \
  node /app/src/cli.ts build --git /repo --commit "$COMMIT" --out /out/build "${STATE_ARGS[@]}" $ACCEPT \
  || die "build refused"
OUT="$STAGE/build"

# 5. Install blobs (append-only; an existing blob must be byte-identical).
while IFS= read -r -d '' f; do
  h="$(basename "$f")"
  [[ "$h" =~ ^[0-9a-f]{64}$ ]] || die "unexpected build output $f"
  [[ "$(sha256sum "$f" | cut -d' ' -f1)" == "$h" ]] || die "hash mismatch in build output $h"
  if [[ -f "$PUB/purged" ]] && grep -qxF "$h" "$PUB/purged"; then die "build output $h was purged; it must not be published again"; fi
  dest="$PUB/blobs/${h:0:2}/$h"
  if [[ -e "$dest" ]]; then
    cmp -s "$f" "$dest" || die "existing blob $h differs from the build"
  else
    mkdir -p "$PUB/blobs/${h:0:2}"
    cp "$f" "$dest.tmp.$$"
    mv "$dest.tmp.$$" "$dest"
  fi
done < <(find "$OUT/blobs" -type f -print0)

# 6. Install the release. Republishing a commit must reproduce it byte for byte.
REL="$PUB/releases/$COMMIT"
if [[ -d "$REL" ]]; then
  cmp -s "$OUT/release/index.json" "$REL/index.json" && cmp -s "$OUT/release/release.json" "$REL/release.json" \
    || die "release $COMMIT already exists with different content (non-reproducible build?)"
else
  cp -R "$OUT/release" "$REL.tmp.$$"
  mv "$REL.tmp.$$" "$REL"
fi
sync

# 7. Record the new high-water state durably, then switch atomically.
cp "$OUT/versions.json" "$STATE/versions.json.tmp"
sync
mv "$STATE/versions.json.tmp" "$STATE/versions.json"
ln -s "releases/$COMMIT" "$PUB/current.tmp.$$"
mv -T "$PUB/current.tmp.$$" "$PUB/current"
sync

# 8. Log. The service picks up the new release within a second.
printf '%s\t%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${SUDO_USER:-$(id -un)}" "$COMMIT" "${ACCEPT:-strict}" >> "$STATE/publish.log"
printf 'published %s\n' "$COMMIT"
