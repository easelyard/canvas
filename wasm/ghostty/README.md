# Ghostty VT WebAssembly

Build the Kitty Graphics-enabled WASI module with Zig 0.17.1, `curl`, `openssl`, `jq`, `patch` and
`tar`:

```sh
ZIG=/path/to/zig npm run build:wasm
```

The script fetches Ghostty `vt-1.0.2`, applies the WASI support patch, and writes
`ghostty-vt.wasm` here. The WASM and third-party notices are generated together. Canvas embeds both in
`dist/canvas.mjs`, including the single-file copy sent over SSH.
