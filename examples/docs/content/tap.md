---
title: Without Wasm (Tap)
nav: Without Wasm (Tap)
description: Copy buttons, tabs, menus and a theme switch for {{tap}} of script and no WebAssembly.
---

Some interactions don't need a component. A copy button only has to copy. `v.tap_button` covers the four most common ones with HTML attributes and one small script. The tabs, copy buttons, menu and theme switch on this site all use it.

The [static site builder](/deploy/#static-sites) adds the script to every page that has a tap button.

## Copy

```blood sample=samples/ui/tap.blood#copy
```

The label changes to "Copied" for a moment. Set `done` to use another word. If the button holds an icon, the label stays as it is, and you can style `[data-bw-copied]` instead.

## Tabs

```blood sample=samples/ui/tap.blood#tabs title=install.blood
```

The two highlighted attributes connect a panel to its tab. The arrow keys, `Home` and `End` move between tabs. With `query: "os"`, the choice goes into the address, so a link to `?os=linux` opens the Linux tab.

> [!WARNING]
> Give every set of tabs its own `group`. Two sets that share one can't both show a selected tab.

## Show and hide

```blood sample=samples/ui/tap.blood#toggle
```

`target` is the `id` of the element to show or hide. The button also tells screen readers whether that element is open, and it starts out as closed. If yours starts open, add `v.attr("aria-expanded", "true")` inside the button.

## Theme

```blood sample=samples/ui/tap.blood#theme
```

A click sets `data-theme="light"` on the `<html>` element, and your CSS does the rest:

```css
:root { --background: #111; }
:root[data-theme="light"] { --background: #fff; }
```

`remember: true` stores the choice in the browser and restores it on the next page. `DocAttr` works for any attribute that starts with `data-`, such as a text size or a compact layout.

> [!WARNING]
> The stored choice is restored after the first paint, so a visitor who picked the light theme sees a dark flash on each page load.

## When to move on

Tap has no state and runs none of your code. When a click has to count, check or save something, write a [component](/state/). Both can be on the same page.
