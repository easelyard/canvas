#!/usr/bin/env bash
# Build the server's terminal engine from the upstream release.
set -euo pipefail
cd "$(dirname "$0")"
output_dir=$PWD
ghostty_tag=vt-1.0.2
ghostty_sha256=c5c138c4a5673999b6678a4c7b48791c195ea86376cbb2221460a826eeaa16fc
uucode_sha256=9e574f5b72c07f426eb31e2604860f22ba0fc5f9ccb44ef44e3212a5e9001828
if [[ ghostty-vt.wasm -nt build.sh && ghostty-vt.wasm -nt wasi.patch && -f LICENSE ]]; then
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
# Ghostty's packaging manifest identifies the inputs for this WASI build.
# Zig strips uucode's licenses/ directory when caching the dependency.
manifest=deps/libghostty-vt-third-party.json
uucode_url=$(jq -r '.third_party[] | select(.name == "uucode").url' "$manifest")
download "$uucode_url" "$uucode_sha256" "$build_dir/uucode.tar.gz"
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
