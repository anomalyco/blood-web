---
title: State and events
nav: State and events
description: Keep state in one struct, change it in one function and draw it in another.
---

```blood sample=samples/ui/state.blood#timer title=timer.blood
```

- `State` holds everything that can change.
- `Msg` lists everything that can happen.
- `on` handles a message. It is the only place that changes the state.
- `draw` writes the HTML for the current state.

A click sends a message, `on` updates the state, `draw` runs again and the browser gets the differences. There are no hooks and no dependency lists.

## Commands

`on` can't reach the browser or the network by itself. It asks through `c`, and the framework does the work after `on` returns. The timer above uses `c.focus` to move the keyboard focus. You'll use the same `c` to [fetch data](/rpc/), [open a dialog](/browser/#dialogs-and-popovers) or [save a draft](/browser/#storage-and-clipboard).

To send another message from `on`, use `c.send(.Reset)`.

## Subscriptions

A command asks for one thing now. A subscription listens for as long as you want it: a timer, a keyboard shortcut, a live stream or a reply from the server.

```blood sample=samples/ui/state.blood#listen
```

`listen` runs after every change and lists what should be active in the current state. When `running` turns false, the timer is no longer on the list, so the framework stops it. You never clean up by hand.

## Starting data

Use `App.from` when the component starts from data that the page passes in.

```blood sample=samples/ui/props.blood#props title=inbox.blood
```

`init` runs on the server and again in the browser, so it has to give the same answer in both. `on_mount` runs only in the browser, after the framework has taken over the server's HTML. That makes it the right place to read the clock, the address bar or saved data.

> [!WARNING]
> `Props` travel inside the page's HTML, where anyone can read them. Don't put secrets there.

## Lists

```blood sample=samples/ui/parts.blood#each
```

`v.each` takes a key for every item. When a row moves, its key lets the framework move the existing element, so it keeps its focus and its text cursor.

If you look items up by ID, store them in `web.Keyed`. It keeps their order and edits one in place.

```blood sample=samples/ui/parts.blood#keyed
```

## State that only the view needs

Some state isn't worth a message, such as whether a help text is open. Keep it next to the element that uses it.

```blood sample=samples/ui/parts.blood#local
```

It disappears when the view stops asking for it. Anything you want to save, share or test belongs in `State`.

## Splitting a screen

A component with its own state and messages can sit inside a bigger one. The parent passes a function that wraps the child's messages in its own.

```blood sample=samples/ui/parts.blood#lift
```

The parent's `on` hands `.Filter(m)` to `on_filter`, along with the part of the state it owns.

## Skipping unchanged parts

Drawing a few hundred elements takes no time you would notice. For a long list, `v.memo` skips a part whose version number is the same as last time.

```blood sample=samples/ui/parts.blood#memo
```

Raise `rev` whenever the item changes. A `rev` of 0 turns the memo off.

## Testing

`web.TestApp` runs a component without a browser.

```blood sample=samples/ui/state.blood#test
```

Send messages with `send`, fire a timer with `tick` and answer a request with `reply_json`. Then check `state()` or `render_html()`. These tests run with `blood test` in milliseconds.
