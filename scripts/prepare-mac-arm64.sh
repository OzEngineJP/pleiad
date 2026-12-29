#!/bin/bash
set -euo pipefail

# ビルドと試験は Intel のまま。試験後に配布用の依存だけを同じ lockfile から差し替える。
target=$(mktemp -d)
trap 'rm -rf "$target"' EXIT
cp package.json package-lock.json "$target/"
npm ci --prefix "$target" --omit=dev --ignore-scripts --cpu=arm64 --no-audit --no-fund
for prefix in @koromix/koffi @napi-rs/canvas sherpa-onnx; do
  package="$prefix-darwin"
  if [[ -d "node_modules/$package-x64" || -d "$target/node_modules/$package-arm64" ]]; then
    rm -rf "node_modules/$package-x64"
    cp -R "$target/node_modules/$package-arm64" "node_modules/$package-arm64"
  fi
done
if [[ -d node_modules/keytar ]]; then
  cd node_modules/keytar
  ../.bin/prebuild-install --runtime=napi --arch=arm64
  lipo build/Release/keytar.node -verify_arch arm64
fi
