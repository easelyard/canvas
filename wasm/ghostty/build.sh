#!/usr/bin/env bash
# Build the server's terminal engine from the upstream release.
set -euo pipefail
cd "$(dirname "$0")"
output_dir=$PWD
ghostty_tag=vt-1.0.2
if [[ ghostty-vt.wasm -nt build.sh && ghostty-vt.wasm -nt wasi.patch && -f LICENSE ]]; then
  exit 0
fi
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT
cd "$build_dir"
curl -fsSL --retry 3 "https://codeload.github.com/ghostty-org/ghostty/tar.gz/refs/tags/$ghostty_tag" -o source.tar.gz
tar xzf source.tar.gz
cd "ghostty-$ghostty_tag"
patch -s -p1 < "$output_dir/wasi.patch"
"${ZIG:-zig}" build -Demit-lib-vt=true -Dtarget=wasm32-wasi -Doptimize=ReleaseSmall
cp LICENSE "$output_dir/LICENSE"
mv zig-out/bin/ghostty-vt.wasm "$output_dir/ghostty-vt.wasm"
