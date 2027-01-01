# The docs site

The blood-web docs, built with blood-web: 16 static pages, `/llms.txt`, a search box and a few live demos.

## Build it

From the root of the repository:

```sh
mkdir -p target
blood build web.docs.search.bw_call -o target/docs-search.wasm \
  --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
for island in demo.app demo.slots demo.tasks demo.kit; do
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
| `../../pkg/web/docs/` | The reusable docs generator (`web.docs`): parser, highlighter, page layout, search index and default stylesheet |
| `../../pkg/web/docs/search/` | The reusable search palette island (`web.docs.search`) |

## Write a page

1. Add `content/<name>.md`, starting with a `title`, a `nav` label and a `description`.
2. Add `<name>` to `groups()` in `site/main.blood`.

Code comes from files that compile. Put `// docs:start card` and `// docs:end card` around the lines, then name them:

````md
```blood sample=samples/ui/views.blood#card title=card.blood
```
````

`api=pkg/web/query.blood#Query.load` prints a declaration from the framework's source instead. A Blood example with neither stops the build, and so does a line of code over 86 characters, which wouldn't fit on a laptop. End a line with `//!hl` to highlight it.

Never type a download size. Write `{{app-counter+boot}}` and keep the numbers in `site/sizes.blood`.

## Draw a diagram

A diagram is a Blood function that draws SVG and returns a `Film`, its timeline in milliseconds. The build turns the timeline into CSS, so a moving diagram needs no script.

1. Add `site/diagrams/<name>.blood`. `stage` draws it twice: 694 units wide for a column of text and 324 for a phone.
2. Add it to `diagram` in `site/diagrams.blood`.
3. Put `![What it shows](diagram:<name>)` on a page.

The drawing itself is the still picture, and someone who asks for less motion sees only that. So it has to explain everything without moving. Every `track` starts and ends on it, and the build stops if one doesn't.

| To… | Call |
| --- | --- |
| draw a box that catches light | `card`. A `frame` stays dark |
| send a signal along a wire | `signal`. It lights the cards at both ends, and what it causes starts at `lands()` |
| light a card that no wire reaches | `lit`, for a press or a change |
| show a no | `.No` as the last argument of either. The light turns amber where it lands |
| change a text | `reads` |
| hide a part until its moment | `returns` |
| move a pointer and press a button | `pointer`, at `press_on(button)` |

Move one thing at a time, and only if it explains something. Coral marks what is running. Everything else stays gray.
