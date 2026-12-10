#!/usr/bin/env bash
# Test shim for `sudo -n docker run ... IMAGE cmd...`: runs cmd locally with container
# paths mapped to the host paths given by -v. Refuses anything else.
set -euo pipefail
[[ "$1" == "-n" && "$2" == "docker" && "$3" == "run" ]] || { echo "fake sudo: unexpected $*" >&2; exit 99; }
shift 3
declare -a FROM=() TO=() RO=() RW=()
net=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rm|--read-only|-i) shift ;;
    --network) net="$2"; shift 2 ;;
    --cap-drop|--security-opt|--user|--tmpfs) shift 2 ;;
    -v) IFS=: read -r h c m <<<"$2"; FROM+=("$c"); TO+=("$h")
        if [[ "$m" == "ro" ]]; then RO+=("$h"); else RW+=("$h"); fi; shift 2 ;;
    -*) echo "fake sudo: unknown docker option $1" >&2; exit 99 ;;
    *) break ;;
  esac
done
[[ "$net" == "none" ]] || { echo "fake sudo: --network none missing" >&2; exit 99; }
shift # image
args=()
for a in "$@"; do
  mapped=""
  for i in "${!FROM[@]}"; do
    if [[ "$a" == "${FROM[$i]}" || "$a" == "${FROM[$i]}/"* ]]; then mapped="${TO[$i]}${a#"${FROM[$i]}"}"; fi
  done
  if [[ -n "$mapped" ]]; then a="$mapped"; elif [[ "$a" == /app/* ]]; then a="$APP/${a#/app/}"; fi
  args+=("$a")
done
# Emulate read-only mounts: nothing under a :ro host path may change (a writable mount
# nested inside it, such as the stage dir under state/, is excluded, as in Docker).
snapshot() {
  local h r prune
  for h in "${RO[@]}"; do
    prune=()
    for r in "${RW[@]}"; do [[ "$r" == "$h"/* ]] && prune+=(-path "$r" -prune -o); done
    find "$h" "${prune[@]}" -printf '%p %s %T@ %m\n' | LC_ALL=C sort
  done | sha256sum
}
before="$(snapshot)"
rc=0; "${args[@]}" || rc=$?
[[ "$(snapshot)" == "$before" ]] || { echo "fake sudo: the container wrote to a read-only mount" >&2; exit 98; }
exit "$rc"
