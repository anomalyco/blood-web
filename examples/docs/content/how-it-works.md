---
title: How it works
nav: How it works
description: What happens on the first load, on a click and on a save.
---

![Only loading and saving data goes back to the server. The page is readable before any script runs.](diagram:page-life)

## First load: the server draws the page

Your `draw` function runs on the server, or once at build time for a static site. Its output is plain HTML, so people can read the page and follow links before any script arrives.

An interactive part of the page is called an **island**. The server writes its HTML too. It also marks the element around it with the address of the WebAssembly file and the starting data.

```blood sample=samples/ui/islands.blood#page tab="You write"
```
```html tab="The browser receives"
<h1>Counter</h1>
<div data-bw-island="counter" data-bw-props="5a66a6b4071fe107" data-bw-build="1"
     data-bw-src="/counter.wasm" data-bw-boot="eager">
  <button type="button">-</button><span>0</span><button type="button">+</button>
</div>
```

## Waking up: the browser takes over the HTML

When the island loads, the browser runs the same `init` and `draw` with the same starting data. The result matches the HTML that is already on the page, so the framework attaches to those elements and creates none. It finds them by position and tag name, which is why the HTML carries no extra marker comments.

This is ordinary hydration, and it has the ordinary cost. The code has to download and run once before the first click works. A few frameworks avoid that step by resuming from saved state, but blood-web doesn't.

> [!WARNING]
> If the browser's first draw differs from the server's, the framework throws away the server's HTML, draws the island again and logs `SSR mismatch; remounting island`. Put anything that only the browser knows, such as the time, in [`on_mount`](/state/#starting-data).

## A click: everything stays in the tab

WebAssembly can't touch the page. It can only compute and write to its own memory, so something has to carry its changes to the DOM. The usual answer is one JavaScript call for each change.

![The same update both ways. On the right, WebAssembly hands over once, however many changes there are.](diagram:command-buffer)

blood-web writes all the changes for an update into one compact list in WebAssembly's memory. Then a small script, which ships with the framework, reads the list and applies it in one pass. The list never leaves the browser tab.

The `.wasm` file imports nothing and exports one function. An event goes in and a list of changes comes out.

## Two ways to find the changes

![One click on the counter, in each style.](diagram:diff-vs-direct)

With **App**, you describe the whole component and never say what changed. The framework calls `draw` again and compares the result with the last one. Most components should [start here](/state/).

With **Slots**, you name the parts that can change and write to them directly. There is nothing to compare, so it is smaller and does less work, but keeping the page correct is your job. Use [Slots](/slots/) for one tiny widget, or for a list with thousands of rows.

## A save: one typed request

The server takes part in an interaction only when you load or save something. Both sides share one definition of each request. If you rename a field, the code that still uses the old name stops compiling on both sides. [Data and typed RPC](/rpc/) shows how.

## No surprises in your UI code

A Blood function lists the services it uses, such as the clock, the disk or the network. `draw` and `on` list none, so reading the clock inside `draw` doesn't compile:

```text
rejected service_wiring: this call needs `std.sys.Clock`, which the enclosing
definition does not hold
```

This is what lets the same function run on the server, in the browser and in a test, and give the same answer in all three. When a component needs the outside world, it [asks with a command](/state/#commands).
