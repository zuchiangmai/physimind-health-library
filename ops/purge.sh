#!/usr/bin/env bash
# Purge every blob that contains a withdrawn file's hash (package-format.md §6).
#
#   purge.sh <file sha256>
#
# Run only after a version without the file has been published and listed in withdrawn.json.
# Prints the URLs the owner must purge in Cloudflare (the server holds no Cloudflare token).
set -euo pipefail
die() { printf 'purge: %s\n' "$*" >&2; exit 1; }
[[ $# -eq 1 && "$1" =~ ^[0-9a-f]{64}$ ]] || die "usage: purge.sh <64-hex file hash>"
H="$1"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
PUB="$ROOT/pub"
CONF="$ROOT/publish.conf"
BASE="$(sed -n 's/^LIB_PUBLIC_BASE=\(https:\/\/[A-Za-z0-9.:/_-]*\)$/\1/p' "$CONF" 2>/dev/null | head -n1)"
[[ -n "$BASE" ]] || die "LIB_PUBLIC_BASE is not set in $CONF"
exec 9>"$ROOT/state/publish.lock"
flock -n 9 || die "a publish is running"
CUR="$PUB/current/index.json"
[[ -f "$CUR" ]] || die "no current release"
# The current catalog must already list the hash as withdrawn and must not serve it.
grep -q "\"$H\"" "$CUR" || die "the current catalog does not list $H in withdrawnFiles; publish the withdrawal first"
# File entries in bundles ("sha256":H,"text") and manifests ("sha256":H,"bytes"); withdrawn
# entries ("sha256":H,"path") are not matched, so current manifests are not hit.
mapfile -t HITS < <(grep -rlE "\"sha256\":\"$H\",\"(text|bytes)\"" "$PUB/blobs" || true)
[[ ${#HITS[@]} -gt 0 ]] || die "no blob contains $H"
for f in "${HITS[@]}"; do
  b="$(basename "$f")"
  if grep -qF "\"sha256\":\"$b\"" "$CUR"; then die "blob $b is referenced by the current catalog; refusing"; fi
done
for f in "${HITS[@]}"; do
  b="$(basename "$f")"
  printf '%s\n' "$b" >> "$PUB/purged"
  rm -f "$f"
  printf '%s/h/1/lib/b/%s\n' "$BASE" "$b"
done
sync
printf '%s\tpurge\t%s\t%d blob(s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$H" "${#HITS[@]}" >> "$ROOT/state/publish.log"
printf 'Purge the URLs above in Cloudflare, then remove any GitHub release export containing the file.\n' >&2
