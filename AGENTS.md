# blood-web

Unified web framework for Blood (`pkg/web` + `pkg/web_build`): SSG, SSR, streaming, resumable islands, live server-driven UI, and pure SPA from one kernel. See `docs/research.md` and `docs/migrating-a-landing-page.md`.

## Invariants

- **Pure core:** `pkg/web` is `caps: []`, zero `unsafe`, zero FFI, and compiles to both native and freestanding `wasm32-unknown-unknown`. Keep `View<Msg>` and `Reconciler<Msg>` free of bare `fn` pointers so they stay `std.Storable` for `std.hot` and HMR.
- **Four-noun kernel:** `View<Msg>`, `State` + `Msg` + `on`, `Cell<T, E>`, and `App`/`Route`. No `"use client"`/`"use server"`, no JSX/RSX, no mode-config matrix.
- **One wire format:** `web.Op` (`BWOP` v1) binary opcode stream + UTF-8 string arena per batch, consumed by `js/blood-dom.js` (zero-import WASM, zero Node/npm/Vite required for apps). Rebuild `js/blood-dom.min.js` with `bun build js/blood-dom.js --minify --outfile js/blood-dom.min.js` when editing `js/blood-dom.js`.
- **One state, one owner:** server owns `.Live` state; browser owns local island/SPA state.
- **Pre-alpha:** no backwards-compatibility shims; keep files concise and under 800 lines.
- **Branches:** `dev` is the default branch (no `main`).

## Commands

```sh
blood test pkg/web/web_tests.blood pkg/web_build/build_tests.blood examples/todo/todo_tests.blood
blood check pkg/web/ pkg/web_build/ examples/counter/ examples/todo/ examples/landing/
blood lint
blood build counter.root -o target/counter.wasm --emit cdylib --target wasm32-unknown-unknown --opt z
blood build todo.root -o target/todo.wasm --emit cdylib --target wasm32-unknown-unknown --opt z
blood build landing.main -o target/landing-build && ./target/landing-build
bun js/test.mjs
# Windows x64 (PowerShell 5.1 or 7; downloads and SHA-256-verifies Blood 0.0.23):
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-windows.ps1
```
