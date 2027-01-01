#!/usr/bin/env bash
set -euo pipefail

: "${ANDROID_SERIAL:?set ANDROID_SERIAL to the phone serial from adb devices}"
lab_lock="${BACKCHAT_CHECKOUT:-$HOME/humourtrack}/e2e/lab_lock.py"
if [[ ! -f "$lab_lock" ]]; then
  echo "set BACKCHAT_CHECKOUT to the checkout that provides e2e/lab_lock.py" >&2
  exit 2
fi
for arg in "$@"; do
  case "$arg" in
  --device | --device=* | -d* | --)
    echo "select the device with ANDROID_SERIAL" >&2
    exit 2
    ;;
  esac
done
# shellcheck disable=SC2016 # The reserved child expands the serial and arguments.
exec python3 "$lab_lock" reserve "$ANDROID_SERIAL" "CoachJack Android ($PWD)" -- bash -c '
  adb -s "$ANDROID_SERIAL" get-state >/dev/null &&
    exec expo run:android --device "$ANDROID_SERIAL" --no-bundler "$@"
' runner "$@"
