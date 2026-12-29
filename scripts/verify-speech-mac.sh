#!/bin/bash
set -euo pipefail
contents="$1/Contents"
for name in LICENSE NOTICE desktop/LICENSE-speech.txt; do
  cmp "$name" "$contents/Resources/app/$name"
done
speech="$contents/Helpers/speech"
if [[ "$(lipo -archs "$contents/MacOS/Pleiad")" == arm64 ]]; then
  test -x "$speech"
  test "$(lipo -archs "$speech")" = arm64
  codesign --verify --strict "$speech"
  details=$(codesign -dv --verbose=4 "$speech" 2>&1)
  grep -q '^Authority=Developer ID Application:' <<< "$details"
  grep -q 'flags=.*runtime' <<< "$details"
  if [[ "$(uname -m)" = arm64 ]]; then "$speech" --version; fi
else
  test ! -e "$speech"
fi
