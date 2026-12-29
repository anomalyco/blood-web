# blood-web

Web framework for Blood (`v4` branch, Blood `0.0.26`). The active workspace (`workspace.blood`) contains `pkg/web`, `pkg/web/http`, `pkg/web/dev`, and the full-stack To-Do showcase (`examples/fullstack-todo`: `todo`, `todo.ui`, `todo.wasm`, `todo.server`, `todo.dev`). Unmigrated v1 packages (`pkg/web_build`, `examples/{counter,todo,crud,landing,blood-lang}`) remain on disk outside `workspace.blood`. `docs/research.md` is the original historical design note, not a description of the code.

## Invariants

- **Pure core:** `pkg/web` is `caps: []`, zero `unsafe`, zero FFI, and compiles to both native and freestanding `wasm32-unknown-unknown`. Keep `InstanceTable`, `Store`, `Tree`, and `Reconciler` free of bare `fn` pointers so they stay `std.Storable` for `std.hot`. Do not put `Storable` bounds on `M` in `View.*`, `Cmds.*`, or `Part.*` (only on `Bundle.add`).
- **Small core:** `Part<S, M, P>`, `View<M>`, `Cmds<M>`, `@derive(web.Wire)`, `Store`, and `web.abi.serve` (`bw_call`). No `"use client"`/`"use server"`, no JSX/RSX. Option structs use `*Options` (not `*Opts`).
- **Honest claims:** islands hydrate, they do not resume: the client downloads the WASM, runs `init`, builds the view, and adopts server DOM nodes in place by position/tag with zero `<!--b:N-->` comment markers. "0 user JS" means no user-written JS/TS; the framework ships its own dependency-free JS in `js/`.
- **v4 JS runtime (4-file Tier 2):** `js/blood-tap.js` is Tier 1 (declarative tabs/copy, 0 WASM). Tier 2 loads `js/blood-boot.js`, which imports `js/blood-core.js`, which statically imports `js/blood-motion.js` and `js/blood-net.js` (serve all four for hydrated islands). `js/blood-dev.js` is dev-only HMR. `bw:trace` events are gated behind `window.__bwTrace = true`.
- **One wire format:** `BWOP` v4 binary opcode stream consumed by `js/blood-core.js` (zero-import WASM, zero Node/npm/Vite required for apps). Keep `pkg/web/diff.blood` and `js/blood-core.js` opcode layouts in sync (including `OP_CMD_FETCH` headers `OP_CMD_SSE_OPEN` event names, and `OP_CMD_SHORTCUTS`).
- **Pre-alpha:** no backwards-compatibility shims; keep every `.blood` file concise and under 800 lines.
- **Branches:** `dev` is the default branch (no `main`).

## Commands

```sh
blood check pkg/web/ examples/fullstack-todo/
blood lint pkg/web/ examples/fullstack-todo/
blood test --engine native pkg/web/web_tests.blood pkg/web/http/http_tests.blood examples/fullstack-todo/ui/todo_app_tests.blood examples/fullstack-todo/server/server_tests.blood
bun js/test-v4.mjs

# Full-stack To-Do WASM island + dev supervisor (with HMR)
blood build todo.wasm.bw_call -o target/todo.wasm --emit cdylib --target wasm32-unknown-unknown --dev
blood build todo.wasm.bw_call -o target/todo.release.wasm --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
blood build todo.dev.main -o target/todo-dev --dev
```
