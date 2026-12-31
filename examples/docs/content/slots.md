---
title: Direct mode (Slots)
nav: Direct mode (Slots)
description: Skip the comparison and write to the page yourself, for tiny widgets and very long lists.
---

These two counters do the same thing in different ways. Click them.

![Each counter loads its code when you first touch it.](demo:counters)

```blood sample=demos/app/app.blood#counter tab=App
```
```blood sample=demos/slots/slots.blood#counter tab=Slots
```

With App, you describe the counter and the framework finds what changed. With Slots, you do that part:

1. `mount` builds the HTML once. `text_slot` and `element_slot` mark the places you will come back to.
2. `on` changes the state and then writes to those places.

Nothing else runs. If you forget to write, the page keeps showing the old value.

## Which one to use

| | App | Slots |
| --- | --- | --- |
| Framework script plus the smallest counter | {{app-counter+boot}} | {{slots-counter+boot-slots}} |
| Work for one changed row | Draw the component and compare it | Write that row |
| Keeping the page in step with the state | The framework does it | You do it |
| Requests, timers, animation, browser features | Yes | No, only events on elements |
| Mounting on a page | `v.mount` | [By hand](#mounting) |

Start with App. Move a component to Slots when its size matters more than its code, or when it shows thousands of rows and drawing them all is measurably slow.

> [!NOTE]
> The smallest Slots counter writes its template as an HTML string. The builder shown above is easier to read and brings the total to {{slots-builder+boot-slots}}.

## Lists

```blood sample=samples/ui/rows.blood#list title=table.blood
```

`sync_spawn` compares keys, never HTML. It creates a row for each new task, calls your second function for the ones it knows, moves what changed place and removes the rest.

## Writing only when a value changed

The `sync_` functions remember the last value and skip the write if it is the same.

```blood sample=samples/ui/rows.blood#sync
```

There is one for text, numbers, attributes, classes and properties.

## Mounting

The entry function has the same shape as for an App, with the three functions passed in directly:

```blood sample=demos/slots/slots.blood#export
```

`v.mount` only accepts an App, so write the element around the island yourself:

```blood sample=site/diagrams.blood#slots-island
```
