#!/usr/bin/env bash
# End-to-end test of ops/publish.sh and the server. Linux only (GNU mv -T, flock).
#   bash test/e2e/publish-e2e.sh
set -euo pipefail
APP="$(cd "$(dirname "$0")/../.." && pwd -P)"
export APP
W="$(mktemp -d)"
trap 'kill $SERVER_PID 2>/dev/null || true; chmod -R u+w "$W" 2>/dev/null; rm -rf "$W"' EXIT
SERVER_PID=""
pass() { printf 'ok   %s\n' "$*"; }
failt() { printf 'FAIL %s\n' "$*" >&2; exit 1; }
expect_fail() { local name="$1"; shift; if "$@" >"$W/out" 2>&1; then cat "$W/out"; failt "$name (should have failed)"; else pass "$name: $(tail -n1 "$W/out")"; fi; }

mkdir -p "$W/bin" "$W/root/ops" "$W/root/pub/blobs" "$W/root/pub/releases" "$W/root/state" "$W/root/git"
cp "$APP/test/e2e/fake-sudo.sh" "$W/bin/sudo"; cp "$APP/test/e2e/fake-curl.sh" "$W/bin/curl"; chmod +x "$W/bin/"*
cp "$APP/ops/publish.sh" "$APP/ops/purge.sh" "$W/root/ops/"
echo "LIB_IMAGE=example/library@sha256:$(printf '0%.0s' {1..64})" > "$W/root/publish.conf"
echo "LIB_PUBLIC_BASE=https://api.example.invalid" >> "$W/root/publish.conf"
export PATH="$W/bin:$PATH"
# As on the server: ROOT, ops/ and publish.conf are not writable by the deploy user
# (only meaningful when not running as root; CI runs as an unprivileged user).
chmod 444 "$W/root/publish.conf"; chmod 555 "$W/root/ops" "$W/root"
if [[ $EUID -eq 0 ]]; then
  # CI must exercise the production permissions; a root runner would hide that class of bug.
  [[ -z "${GITHUB_ACTIONS:-}" ]] || failt "the e2e must run unprivileged in CI"
  echo "note: running as root, so the read-only ROOT is not enforced" >&2
fi

read -r C1 C2 CB < <(node "$APP/test/e2e/make-repo.ts" "$W/src" 2)
# Point the hard-coded GitHub URL at the local fixture repo (test only).
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0="url.$W/src/.git.insteadOf" GIT_CONFIG_VALUE_0="https://github.com/zuchiangmai/physimind-health-library.git"
export GIT_CONFIG_KEY_1="protocol.file.allow" GIT_CONFIG_VALUE_1="always"
P="$W/root/ops/publish.sh"

expect_fail "short sha refused" bash "$P" "${C1:0:12}"
expect_fail "option injection refused" bash "$P" "--upload-pack=x"
expect_fail "unknown option refused" bash "$P" "$C1" --force
expect_fail "unmerged branch commit refused" bash "$P" "$CB"
CI_STATE=pending expect_fail "pending CI refused" bash "$P" "$C1"
CI_STATE=down expect_fail "unknown CI refused" bash "$P" "$C1"
CI_STATE=fail expect_fail "failed CI refused" bash "$P" "$C1"
[[ ! -e "$W/root/pub/current" ]] || failt "nothing may be switched by refused runs"

bash "$P" "$C1" >/dev/null || failt "publish C1"; pass "publish C1"
[[ "$(readlink "$W/root/pub/current")" == "releases/$C1" ]] || failt "current must be a relative link to releases/C1"
bash "$P" "$C1" >/dev/null || failt "republish C1 is idempotent"; pass "republish C1 is idempotent"

# Start the service on the pub dir.
PORT=18999 HOST=127.0.0.1 PUB_DIR="$W/root/pub" node "$APP/src/server/main.ts" > "$W/server.log" &
SERVER_PID=$!
for _ in $(seq 50); do curl_out="$(node -e "fetch('http://127.0.0.1:18999/h/1/lib/ping').then(r=>r.text()).then(t=>console.log(t),()=>process.exit(1))" 2>/dev/null)" && break; sleep 0.1; done
[[ "$curl_out" == '{"ok":true,"intact":true}' ]] || failt "ping: $curl_out"
idx() { node -e "fetch('http://127.0.0.1:18999/h/1/lib/index',{headers:{'cf-connecting-ip':'192.0.2.1'}}).then(async r=>{if(r.headers.get('x-zu-lib')!=='1')process.exit(1);const j=await r.json();console.log(j.packs[0].version+' '+j.packs[0].manifest.sha256)})"; }
read -r V1 M1 < <(idx)
[[ "$V1" == 1 ]] || failt "version after C1: $V1"
pass "server serves C1 (v$V1)"

bash "$P" "$C2" >/dev/null || failt "publish C2"; pass "publish C2"
sleep 1.2
read -r V2 M2 < <(idx)
[[ "$V2" == 2 && "$M2" != "$M1" ]] || failt "server did not pick up C2 ($V2)"
pass "server picked up C2 without restart (v$V2)"
node -e "fetch('http://127.0.0.1:18999/h/1/lib/b/$M2').then(async r=>{const b=Buffer.from(await r.arrayBuffer());const h=require('crypto').createHash('sha256').update(b).digest('hex');process.exit(h==='$M2'?0:1)})" || failt "manifest hash"; pass "manifest blob hash verifies"

expect_fail "older commit refused (rollback must be a revert commit)" bash "$P" "$C1"
[[ "$(readlink "$W/root/pub/current")" == "releases/$C2" ]] || failt "refused run must not switch"

# Force-push simulation: rewrite main so it no longer contains the published C2.
(cd "$W/src" && git -c user.name=t -c user.email=t@example.invalid reset -q --hard "$C1" \
  && echo rewritten > README.md && git add README.md \
  && git -c user.name=t -c user.email=t@example.invalid commit -q -m rewritten)
CR="$(git -C "$W/src" rev-parse HEAD)"
expect_fail "rewritten main refused (last published commit not an ancestor)" bash "$P" "$CR"
[[ "$(readlink "$W/root/pub/current")" == "releases/$C2" ]] || failt "refused run must not switch"
# Recovery (deployment.md §7): merge the rewritten main into the last published commit,
# with C2 as the first parent; main moves forward by fast-forward; publish the merge.
(cd "$W/src" && git checkout -q --detach "$C2" \
  && git -c user.name=t -c user.email=t@example.invalid merge -q --no-edit -m recover "$CR" \
  && git merge-base --is-ancestor "$CR" HEAD && git branch -q -f main HEAD && git checkout -q main)
CM="$(git -C "$W/src" rev-parse HEAD)"
bash "$P" "$CM" >/dev/null || failt "forward-fix merge publishes"; pass "forward-fix merge publishes"
sleep 1.2
read -r V3 M3 < <(idx)
[[ "$V3" == 2 && "$M3" == "$M2" ]] || failt "recovery changed the unchanged library ($V3)"
pass "recovery keeps public.en at v2 with the same manifest"

# Reproducibility: rebuild from scratch (server lost, no backups) gives identical bytes.
snap() { (cd "$W/root/pub" && find blobs "releases/$C2" -type f -print0 | sort -z | xargs -0 sha256sum); }
snap | grep -v " blobs/" > "$W/before.rel"
cp -R "$W/root/pub/blobs" "$W/blobs.before"
rm -rf "$W/root/pub/blobs"/* "$W/root/pub/releases"/* "$W/root/pub/current" "$W/root/state/versions.json"
bash "$P" "$C2" >/dev/null
snap | grep -v " blobs/" > "$W/after.rel"
cmp -s "$W/before.rel" "$W/after.rel" || failt "release not reproducible"
for f in $(cd "$W/root/pub/blobs" && find . -type f); do cmp -s "$W/root/pub/blobs/$f" "$W/blobs.before/$f" || failt "blob $f differs"; done
pass "rebuild from git reproduces C2 byte for byte"
grep -q "$C2" "$W/root/state/publish.log" || failt "publish log"; pass "publish log written"

# A commit inside a merged PR branch is an ancestor of main but not main's state: refused.
G=(-c user.name=t -c user.email=t@example.invalid)
(cd "$W/src" && git checkout -q -b pr && echo "# PR edit" >> content/public/en/gout/overview.md && git add -A \
  && git "${G[@]}" commit -q -m "pr commit" && git checkout -q main && git "${G[@]}" merge -q --no-ff -m "merge pr" pr)
CPR="$(git -C "$W/src" rev-parse pr)"
CMG="$(git -C "$W/src" rev-parse main)"
expect_fail "commit inside a merged branch refused" bash "$P" "$CPR"
bash "$P" "$CMG" >/dev/null || failt "the merge commit on main publishes"; pass "the merge commit on main publishes"

# Long history: thousands of first-parent commits, publish the head (guards against
# `rev-list | grep -q` dying of SIGPIPE under pipefail).
HEAD0="$(git -C "$W/src" rev-parse main)"
{ for i in $(seq 3000); do
    printf 'commit refs/heads/main\ncommitter t <t@example.invalid> %d +0000\ndata 4\nnop\n' "$((1780500000 + i))"
    [[ $i -eq 1 ]] && printf 'from %s\n' "$HEAD0"
    printf '\n'
  done; } | git -C "$W/src" fast-import --quiet
(cd "$W/src" && git reset -q --hard main)
CLONG="$(git -C "$W/src" rev-parse main)"
bash "$P" "$CLONG" >/dev/null || failt "publishing the head of a 3000-commit history works"; pass "publishing the head of a 3000-commit history works"

# Purge: refused while the file is still current.
H="$(node -e "const j=require('$W/root/pub/releases/$C2/index.json');" -e "" 2>/dev/null; sha256sum "$W/src/content/public/en/gout/overview.md" | cut -d' ' -f1)"
expect_fail "purge refused for a file not yet withdrawn" bash "$W/root/ops/purge.sh" "$H"

grep -E '"(index|blob)"' "$W/server.log" >/dev/null || true
if grep -E "192\.0\.2\.1|$M2" "$W/server.log"; then failt "server log contains request data"; fi
pass "server log has no request data"
echo "all publish e2e checks passed"
