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
# Ghostty's packaging manifest identifies the inputs for this WASI build.
# Zig strips uucode's licenses/ directory when caching the dependency.
manifest=deps/libghostty-vt-third-party.json
uucode_url=$(jq -r '.third_party[] | select(.name == "uucode").url' "$manifest")
curl -fsSL --retry 3 "$uucode_url" -o "$build_dir/uucode.tar.gz"
tar xzf "$build_dir/uucode.tar.gz" -C "$build_dir"
wuffs=$(jq -r '.third_party[] | select(.name == "wuffs").hash' "$manifest")
zig_lib=$("${ZIG:-zig}" env | sed -n 's/^ *\.lib_dir = "\(.*\)",/\1/p')
wasi="$zig_lib/libc/wasi"
{
  cat LICENSE zig-pkg/"$wuffs"/LICENSE-MIT zig-pkg/uucode-*/LICENSE.md
  cat "$build_dir"/uucode-*/licenses/LICENSE_* zig-pkg/translate_c-*/LICENSE
  cat "$wasi"/LICENSE{,-MIT,-APACHE,-APACHE-LLVM} "$wasi"/libc-{bottom-half/cloudlibc/LICENSE,top-half/musl/COPYRIGHT}
} > "$build_dir/notices"
mv "$build_dir/notices" "$output_dir/LICENSE"
mv zig-out/bin/ghostty-vt.wasm "$output_dir/ghostty-vt.wasm"
