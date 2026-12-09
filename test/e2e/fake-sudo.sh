#!/usr/bin/env bash
# Test shim for `sudo -n docker run ... IMAGE cmd...`: runs cmd locally with container
# paths mapped to the host paths given by -v. Refuses anything else.
set -euo pipefail
[[ "$1" == "-n" && "$2" == "docker" && "$3" == "run" ]] || { echo "fake sudo: unexpected $*" >&2; exit 99; }
shift 3
declare -a FROM=() TO=()
net=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rm|--read-only|-i) shift ;;
    --network) net="$2"; shift 2 ;;
    --cap-drop|--security-opt|--user|--tmpfs) shift 2 ;;
    -v) IFS=: read -r h c _ <<<"$2"; FROM+=("$c"); TO+=("$h"); shift 2 ;;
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
exec "${args[@]}"
