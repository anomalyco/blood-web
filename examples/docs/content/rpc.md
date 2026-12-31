---
title: Data & typed RPC
nav: Data and typed RPC
description: Describe each request once and share the types between the browser and the server.
---

Write down every request in one file that the browser and the server both compile. Rename a field and both sides stop building, instead of failing in front of a visitor.

```blood sample=samples/ui/notes.blood#contract title=contract.blood
```

An `Endpoint` names what goes in, what comes back and what can go wrong. `Endpoint<(), Vec<Note>>` sends nothing and returns a list.

## Loading data

A `Query` holds a value that lives on the server. A `Mutation` follows a change on its way there.

```blood sample=samples/ui/notes.blood#state tab=State
```
```blood sample=samples/ui/notes.blood#listen tab=Replies
```

Ask for the list once the component is running:

```blood sample=samples/ui/notes.blood#load
```

The answer arrives as a message. Give it to the query, which decodes it and drops it if it belongs to an older request:

```blood sample=samples/ui/notes.blood#listed
```

Then draw whichever state you're in:

```blood sample=samples/ui/notes.blood#draw
```

`waiting` is true while a newer answer is on its way. A failed refresh doesn't lose the old value either. It's in `.Failed { prev, .. }`.

### When the page already has the data

If the server drew the list, pass the same list to the component and start from there. `load` sees that it has the answer and sends nothing.

```blood sample=samples/ui/notes.blood#seeded
```

### Search

Loading something different cancels the previous request, so a slow old answer can't replace a new one. `keep_previous` leaves the last results on screen until then.

```blood sample=samples/ui/notes.blood#search
```

## Saving a change

```blood sample=samples/ui/notes.blood#save tab=Send
```
```blood sample=samples/ui/notes.blood#saved tab=Receive
```

A second `run` is ignored while the first is still going, which is what you want when someone clicks Save twice. If every click counts, pass `single_flight: false`, and the newest one wins.

> [!WARNING]
> Call `cancel` before `refresh`. On its own, `refresh` does nothing while a request is running, and that request may have left before your change was saved.

For changes that should show up before the server answers, use a [synced room](/sync/).

## Showing what went wrong

```blood sample=samples/ui/notes.blood#form
```

`.Domain` holds the error type from your contract. The rest are the same for every request:

| Error | When |
| --- | --- |
| `.Unauthorized`, `.Forbidden` | 401 and 403 |
| `.NotFound`, `.Conflict`, `.RateLimited` | 404, 409 and 429 |
| `.BadRequest` | 400, 413, 415 and 422 |
| `.Server` | Any 5xx |
| `.Net` | Offline, timed out, cancelled or unreadable |

## Answering on the server

```blood sample=samples/server/notes.blood#create tab=Create
```
```blood sample=samples/server/notes.blood#list tab=List
```
```blood sample=samples/server/notes.blood#routes tab=Routes
```

`decode_json_req` turns bad requests away before your code runs:

| It refuses | With |
| --- | ---: |
| A request from another website | 403 |
| A body over 1 MB | 413 |
| The wrong content type | 415 |
| Broken JSON or a missing field | 400 |

Change the limits with options, such as `.{ max_body_bytes: 5_000_000 }`. Every reply says `no-store`, so nobody's data ends up in a cache.

> [!WARNING]
> Only the types are shared. The compiler doesn't know which handler answers `create_note()`, so the method, the input type and the reply type are yours to match. A test that calls the endpoint catches a mismatch.

## JSON or Wire

Endpoints use JSON unless you ask for `web.Wire`, blood-web's own binary format. Derive `web.Wire` on your types, add `.wire()` to the endpoint and use the `wire` version of each call.

| | JSON | Wire |
| --- | --- | --- |
| In the browser | `request_json`, `decode_json` | `request_wire`, `decode_wire` |
| On the server | `decode_json_req`, `encode_json_reply` | `decode_wire_req`, `encode_wire_reply` |
| Readable in the network panel | Yes | No |
| Old page, new server | Depends on what changed | Refused with 426 |

Stay with JSON when anyone else calls your API. Wire suits large or frequent messages between two halves that you ship together.

## Testing both halves

```blood sample=samples/ui/notes.blood#test tab=Browser
```
```blood sample=samples/server/notes.blood#test tab=Server
```

`blood test` runs both. The first needs no browser, and the second sends real requests to your routes without opening a port, with a database in memory.
