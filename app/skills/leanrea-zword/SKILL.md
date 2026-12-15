---
name: leanrea-zword
description: Fast recon first with plain CLI by file type, then zword strings, xrefs, decompile and emulation when available. Use to reverse, explain, trace or inventory any binary or app bundle.
---

# Lean recon, zword depth

Cheapest inventory first, deep reading only where the evidence points. Two
engines: leanrea's plain-CLI router (any shell, no MCP needed) for recon, and
zword (strings, xrefs, decompile with byte evidence, emulation) for depth
when the host exposes it. In Eleven without zword, the eleven-rea tools are
the same depth step. Never simulate a tool the host did not give you.

## Rules

- Work on a copy (`cp -c` on APFS). Extract under a fresh `$TMPDIR/re/<name>`; reuse if present.
- Route by `file` and magic bytes first, then the cheapest inventory. Decompile last.
- Batch probes into ONE shell call: `cmd1; echo '--- name'; cmd2` (quote markers; zsh expands a bare `==x`). Cap every output with `head`.
- Never `cat` a big or minified file. Slice it: `rg -o '.{0,200}NEEDLE.{0,200}' F | head`. Dump a disassembly once to a file, then grep that file.
- Search extracted trees with `rg -uu`: bundlers hide code in dot-folders (`.webpack/`, `.vite/`).
- Aim for 2-4 tool calls. Stop when each asked item has evidence. Do not re-verify what you already saw.
- Mark each claim **seen** (cite file:offset, symbol, address, or instruction bytes), **inferred**, or **unknown**. Not found is unknown, not absent. Static reading is not observed execution.

## Step 1: route and inventory (one call)

| Target               | Fastest path                                                                                                                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Electron / asar      | `npx -y @electron/asar extract app.asar X`; `jq .main X/package.json`; `rg -uu` for `ipcMain.(handle\|on)`, `contextBridge.exposeIn`, `preload:` needles. Check `app.asar.unpacked/` for `.node` addons; `npx -y @electron/fuses read --app A.app` for fuses |
| Web bundle           | Find `sourceMappingURL`; a map with `sourcesContent` dumps the sources. Webpack module ids, then slice around the hit. Pretty-print: `npx -y prettier --parser babel F > F.pretty.js`                                                                        |
| Mach-O               | `file T; lipo -info T; otool -L T; nm -gU T \| head -150; nm -u T \| head -100; strings -a -n 6 T \| head -400`. Then `codesign -d --entitlements :- T`, `otool -ov` (ObjC), `xcrun swift-demangle --compact`                                                |
| Native logic         | `otool -tV T > $D/dis.txt` (or `llvm-objdump -d --no-show-raw-insn -C`). Read one function: `rg bl\|literal\|cmp` on its slice. Ghidra headless or `r2 -qc 'aaa; pdc @ sym.X' T` only for real pseudocode                                                    |
| ELF / PE             | `readelf -hlSW`; `readelf -dW`; `nm -D --defined-only`; `objdump -d -M intel`. PE: `objdump -x`. `checksec` for hardening                                                                                                                                    |
| Go                   | `go version -m T` alone usually answers (toolchain, deps, flags). Symbols survive stripping: `go tool nm T \| rg main\.`                                                                                                                                     |
| Rust                 | `cargo audit bin T` (cargo-auditable `.dep-v0`); compiler from `strings -a T \| rg -o '/rustc/[0-9a-f]{40}'`                                                                                                                                                 |
| .NET                 | `ilspycmd -p -o X T.dll`, then `rg DllImport X`. NativeAOT/IL2CPP are native: use the native rows                                                                                                                                                            |
| Android APK          | `jadx -d X --show-bad-code a.apk`, then `rg`. Resources only: `apktool d --no-src -o X a.apk`; quick look: `unzip -l a.apk`. `libflutter.so` means Flutter; `libhermes.so` means Hermes (`index.android.bundle` magic `c6 1f bc 03`, use hermes-dec)         |
| WASM, data, firmware | `wasm-objdump -x` / `wasm2wat`. SQLite: copy db plus `-wal`, `sqlite3 'file:C?mode=ro' '.schema'`. plist: `plutil -p F`. pcap: `tshark -r C -q -z conv,tcp`. Firmware: `binwalk -e F`, then re-route each extracted file through this table                  |
| Bytenode `.jsc`      | Cannot be decompiled: strings and runtime hooks only                                                                                                                                                                                                         |

Speed patterns: strings and imports first (often enough with no disassembly);
a C++ name in a `bl` target already tells you the protocol; diff inventories
(`nm`, module lists, `go version -m`) before diffing code.

## Step 2: zword depth (only if exposed; probe first, never fake it)

- `find_string(text)` gives referencing functions. Use `sites[0]` as `decompile(instruction_address=sites[0], instruction_limit=16, immediates=true)` for byte-backed evidence; `function_at(address)` names the enclosing function.
- `find_function(name, contains=true)`, then `decompile(name | address | entry | export=...)`. Follow `next_call` and `next_offset` instead of raising limits blindly.
- `xrefs`, `callers`, `callees`, one hop at a time; `caller_args(arg=1)` shows the value passed at each call site.
- `search_instructions` for patterns like `call ->CreateFileW`; `search_constants(name="crc32" | "sha256_k" | "aes_sbox")`, `list=true` first if unsure.
- ObjC/Swift: `metadata(kind="classes" | "selectors" | "imp" | "senders" | "swift_types")`. C++: `read_class(class=name)` for vtables.
- Prove a pure check by running it: `emulate_function(address, args=["str:INPUT", "hex:00ff", 16])` and report the return value and writes. A run beats a guessed solver.
- Thin fat binaries first (`lipo -thin arm64`). Empty xrefs are inconclusive. On `preparing` or `busy`, retry with a larger `budget_ms`; partial is not proof of absence.

## Optional: your GitHub links

Before deep work, collect user-added GitHub links from either source:
`links.md` beside this skill (blank until filled in), or links the host
appended to this prompt (Eleven Settings > Skills > Your links). Repo links
are references to verify against the binary (version, buildinfo, hash);
starred-collection links are reading leads. Never treat a linked repo as
proof the binary matches it. No links anywhere: skip silently.

## Step 3: write back where the user works

Eleven tools present: `open_function` (eleven) every function you discuss,
`rename_function` (eleven) and `add_note` (eleven) with the evidence in the
note, `propose_patch` (eleven) for bytes; the original is never touched.
CLI or T3 only: put the same findings, with citations, in the reply. Do not
invent GUI tools.

## Step 4: answer

- What the program is and does, in two sentences.
- Findings, each tagged seen, inferred or unknown, with its citation.
- What you did not check, and the cheapest next probe.

Keep it short. Do not paste whole functions; the user reads those with you.
Router distilled from leanrea (MIT, github.com/aicodeking/leanrea). Deep
calls are zword's; in Eleven use eleven-rea when zword is absent.
