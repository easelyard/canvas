#!/usr/bin/env bash
# Build the server's terminal engine from the upstream release.
set -euo pipefail
cd "$(dirname "$0")"
output_dir=$PWD
ghostty_tag=vt-1.0.2
ghostty_sha256=c5c138c4a5673999b6678a4c7b48791c195ea86376cbb2221460a826eeaa16fc
if [[ ghostty-vt.wasm -nt build.sh && ghostty-vt.wasm -nt wasi.patch ]]; then
  exit 0
fi
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT
cd "$build_dir"
download() { # url, sha256, file
  curl -fsSL --retry 3 "$1" -o "$3"
  if [[ $(openssl dgst -sha256 -r "$3" | cut -d' ' -f1) != "$2" ]]; then
    echo "$1 does not have the expected checksum" >&2
    exit 1
  fi
}
download "https://codeload.github.com/ghostty-org/ghostty/tar.gz/refs/tags/$ghostty_tag" "$ghostty_sha256" source.tar.gz
tar xzf source.tar.gz
cd "ghostty-$ghostty_tag"
patch -s -p1 < "$output_dir/wasi.patch"
"${ZIG:-zig}" build -Demit-lib-vt=true -Dtarget=wasm32-wasi -Doptimize=ReleaseSmall
mv zig-out/bin/ghostty-vt.wasm "$output_dir/ghostty-vt.wasm"
