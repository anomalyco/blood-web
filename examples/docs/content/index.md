---
title: Websites and apps in Blood
nav: Introduction
description: Write the page, the interactive parts and the server in one language. You write no JavaScript, and each page downloads only what it uses.
---

```blood sample=samples/ui/intro.blood#counter title=counter.blood
```

This is a complete interactive component. The server calls `draw` to write the HTML, so people can read the page right away. The browser then downloads the same code as WebAssembly and answers every click itself. No click waits for the network.

## If you know another framework

| You know | What will feel familiar |
| --- | --- |
| React | State goes in and a view comes out. The framework compares it with the last one and changes only what differs. Every update goes through one function, like a reducer. |
| Next.js | Pages render on the server. The browser calls your server through types that both sides share. |
| Astro | Pages are plain HTML. Only the parts you mark as interactive load any code. |

> [!NOTE]
> This isn't HTMX or LiveView. Those ask the server what to show after an interaction. Here the server is involved only when you load or save data.

## Pay for what a page does

![Framework JavaScript plus WebAssembly for the smallest interactive page at each level, compressed with Brotli.](diagram:ladder)

Every page picks its own level, so an article can stay at 0 B on a site whose editor uses `App`. Use the first level that does the job.

| If the page… | Use | Learn it in |
| --- | --- | --- |
| shows text, links and forms that post to a server | HTML | [Views](/views/) |
| needs tabs, copy buttons, a menu or a theme switch | Tap | [Without Wasm](/tap/) |
| has one small widget, or a list with thousands of rows | Slots | [Direct mode](/slots/) |
| has state, forms, data or live updates | App | [State and events](/state/) |

## Start here

Install Blood on macOS or Linux:

```sh
curl -fsSL https://blood-lang.org/install.sh | sh
```

Then [build a task list](/tutorial/). It starts as a static page and ends as an app that saves to a database and updates in every open tab. If you'd rather see the machinery first, read [how it works](/how-it-works/).

> [!WARNING]
> blood-web is experimental, and any release can break your code. [What's missing](/limits/) lists the gaps.
