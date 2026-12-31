# The docs site

The blood-web docs, built with blood-web: 16 static pages, `/llms.txt`, a search box and a few live demos.

## Build it

From the root of the repository:

```sh
mkdir -p target
for island in docs.search demo.app demo.slots demo.tasks demo.kit; do
  blood build "$island.bw_call" -o "target/$(echo "$island" | tr . -).wasm" \
    --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
done
blood build docs.site.main -o target/docs-site-build
./target/docs-site-build
```

The site is now in `target/docs-dist/`. To look at it, run `bun js/serve.mjs target/docs-dist 4173`.

### As part of a bigger site

Name the folder to write, the path the docs will have and the address of the site:

```sh
./target/docs-site-build dist/docs/web --base-path /docs/web --origin https://example.com
```

Every link, script and search result then starts with `/docs/web`, and the sidebar links back to `/`. The bigger site keeps its own `robots.txt` and headers. It has to allow WebAssembly (`script-src 'self' 'wasm-unsafe-eval'`), and it can cache `/docs/web/assets/*` forever, since those names contain a hash.

## What is where

| Folder | |
| --- | --- |
| `content/` | The pages, in Markdown |
| `samples/`, `demos/`, `tutorial/` | The code those pages show |
| `site/` | This site: navigation, diagrams, download sizes and styles |
| `search/` | The search box |
| `kit/` | The docs generator: parser, highlighter, page layout and search index. It knows nothing about this site, so other projects can use it |

## Write a page

1. Add `content/<name>.md`, starting with a `title`, a `nav` label and a `description`.
2. Add `<name>` to `groups()` in `site/main.blood`.

Code comes from files that compile. Put `// docs:start card` and `// docs:end card` around the lines, then name them:

````md
```blood sample=samples/ui/views.blood#card title=card.blood
```
````

`api=pkg/web/query.blood#Query.load` prints a declaration from the framework's source instead. A Blood example with neither stops the build. End a line with `//!hl` to highlight it.

Never type a download size. Write `{{app-counter+boot}}` and keep the numbers in `site/sizes.blood`.
