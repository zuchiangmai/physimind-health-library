#!/usr/bin/env bash
# Test shim for the GitHub check-runs call. CI_STATE=green|pending|fail|down.
case "${CI_STATE:-green}" in
  green) echo '{"total_count":1,"check_runs":[{"name":"validate","status":"completed","conclusion":"success"}]}' ;;
  pending) echo '{"total_count":1,"check_runs":[{"name":"validate","status":"in_progress","conclusion":null}]}' ;;
  fail) echo '{"total_count":1,"check_runs":[{"name":"validate","status":"completed","conclusion":"failure"}]}' ;;
  down) exit 22 ;;
esac
