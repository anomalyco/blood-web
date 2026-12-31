---
title: Static sites & servers
nav: Static sites and servers
description: Build a folder of files for any host, run your own server, or run on Cloudflare Workers.
---

| Your site has… | Use |
| --- | --- |
| pages that look the same for everyone | [A static site](#static-sites) |
| accounts, a database or live updates | [A server](#servers) |
| a small API or redirects that should run close to visitors | [A Cloudflare Worker](#cloudflare-workers) |

## Static sites

Describe the site in a small Blood program and run it. You get a folder that any web host can serve. This site is built the same way.

```blood sample=samples/server/site.blood#build title=build.blood
```

`add_asset` puts a fingerprint of the contents into the file name. Browsers can then keep the file for a year, and a new version gets a new name. `build` adds the framework's scripts to the pages that need them. Here the home page gets one and the About page gets none.

It also writes `sitemap.xml`, `robots.txt` and `_headers`, removes files from earlier builds and returns a table with the size of every page.

### Choices for one page

```blood sample=samples/server/site.blood#routes
```

`route_island` tells browsers to fetch the WebAssembly file early on every page under `/admin/`. Use it when the island starts right away. `.SlotsPure` loads a smaller script ({{boot-slots}} instead of {{boot}}) on a page where every island uses [Slots](/slots/).

### Security headers

The builder doesn't add a [content security policy](/auth/#content-security-policy). Add one before you call `build`:

```blood sample=samples/server/site.blood#headers
```

Cloudflare Pages and Netlify read the `_headers` file. On other hosts, copy the rules into the host's settings.

## Servers

[Step 5 of the tutorial](/tutorial/#the-server) has a complete server. To run one for real, leave out `--dev` and make the WebAssembly file as small as it gets:

```sh
blood build tasks.bw_call -o target/tasks.wasm --emit cdylib \
  --target wasm32-unknown-unknown --opt z --lto full
blood build tasks.main -o target/tasks
```

Those two files are all you copy to the server. The framework's own scripts are inside the program.

### Compress and cache

```blood sample=samples/server/serve.blood#release title=server.blood
```

`precompress_file` writes a Brotli and a gzip copy next to the file. With `false` as its last argument, `serve_file_request` sends the smallest one the browser accepts and tells it to keep the file for a year. That's only safe when the address changes with the contents, which is what `content_hash` is for. The tutorial passes `true`, which always sends the current file.

### HTTPS

The server speaks plain HTTP. Put Caddy, nginx or your host's own proxy in front of it. `http.serve` listens only on the same machine, which suits a proxy that runs there too. In a container, listen on every address:

```blood sample=samples/server/serve.blood#listen
```

> [!WARNING]
> The proxy has to pass on the `Host` header. nginx replaces it by default. The server then thinks every save comes from another website and answers 403.

### Send the first part early

If one slow query holds up a page, send the heading first and the rest when it's ready.

```blood sample=samples/server/stream.blood#parts
```

The browser shows the heading while the query runs. You keep the page open between the two calls yourself, so this is more work than `web.http.page` and needs an `http.Exchange`. The [tests](https://github.com/anomalyco/blood-web/blob/dev/pkg/web/http/stream_tests.blood) include a small server that does it.

## Cloudflare Workers

A Worker can use blood-web too. This one looks up a short link in a D1 database.

```blood sample=samples/worker/links.blood#file tab=links.blood
```
```js tab=worker.js
import { createWorker } from "./blood-worker.min.js"
import wasm from "./links.wasm"

export default createWorker(wasm)
```
```toml tab=wrangler.toml
name = "links"
main = "worker.js"
compatibility_date = "2026-12-01"

[[d1_databases]]
binding = "DB"
database_name = "links"
database_id = "your-database-id"
```

WebAssembly can't wait in the middle of a function. Instead, `on_fetch` returns a question for Cloudflare, and `on_resume` gets the answer. If you need several, keep your place in the struct that both functions share.

Build it with the same flags as an [island](/islands/#build-the-webassembly-file), but name `bw_worker_call` instead of `bw_call`. Then copy `js/blood-worker.min.js` from the repository next to the result. `worker.js` is the only JavaScript you write in blood-web, and it's always these lines.

You can call D1, R2 (including large uploads in parts), Pipelines, other websites and the Worker's signing and hashing functions. `Handler.scheduled` runs a job on a timer.

## Reload while you edit

`web.dev` watches your files, builds what changed and swaps it into the open page without losing its state. For now it only knows the layout of the to-do app in `examples/fullstack-todo`. To see it work, clone the repository and run:

```sh
blood build todo.wasm.bw_call -o target/todo.wasm --emit cdylib \
  --target wasm32-unknown-unknown --dev
blood build todo.dev.main -o target/todo-dev --dev
./target/todo-dev
```

In your own app, build again and reload the page.
