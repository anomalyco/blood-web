---
title: Auth & security
nav: Auth and security
description: Passwords, sessions, API tokens and sign-in with another service, with safe defaults.
---

blood-web has the pieces of a sign-in system. You write the routes that put them together, and this page builds them in order. If a hosted login suits you better, skip to [signing in with another service](#signing-in-with-another-service).

## Set up

```blood sample=samples/server/auth.blood#tables
```

`web.auth.sql` keeps sessions and tokens in your database. The table of users is yours.

## Passwords

```blood sample=samples/server/auth.blood#sign-up
```

Passwords are hashed with Argon2id. Every attempt takes 19 MB of memory and a moment of work, which makes guessing expensive. A password needs at least 8 characters.

## Signing in

```blood sample=samples/server/auth.blood#sign-in tab="Sign in"
```
```blood sample=samples/server/auth.blood#check tab="Check the password"
```

The browser gets a random token in a cookie, and the database keeps only a hash of it. Someone who steals the database can't sign in with what they find.

The cookie is called `__Host-bw_session`. Browsers accept a name that starts with `__Host-` only over HTTPS and only from your exact address. Scripts can't read it, and other websites can't send it along with a form.

> [!NOTE]
> Some browsers refuse this cookie on `http://localhost`. While you develop, pass `.{ name: "bw_session", secure: false }` and give `extract_credential` the same name.

## Who is asking

Start every route that needs a person with this:

```blood sample=samples/server/auth.blood#who
```

1. `extract_credential` finds the token. If there is an `Authorization` header, it counts and the cookie doesn't, even when the header is wrong.
2. `check_mutation_csrf` refuses a change that another website started with your visitor's cookie. Reads and API tokens pass, because neither can be abused that way.
3. `authenticate_credential` looks the token up and returns the person.

If people reach your site at several addresses, list them with `.{ allowed_origin: "https://app.example, https://admin.example" }`.

You get back a `Principal`:

```blood api=pkg/web/auth/lib.blood#Principal,ActorKind
```

`actor_kind` tells you whether a person, an AI agent or another program is asking.

## What they may do

```blood sample=samples/server/auth.blood#guard
```

| Guard | Lets through |
| --- | --- |
| `require_scope`, `require_any_scope` | Someone with that permission |
| `require_role` | Someone with that role |
| `require_cookie` | A person in a browser, never an API token |

Names have to match exactly. `"notes:*"` is just a name and allows nothing else.

## Signing out

```blood sample=samples/server/auth.blood#sign-out
```

The session is gone from the database, so a copy of the cookie stops working too. `delete_user_sessions` signs someone out everywhere, and `delete_expired_sessions` clears old rows. Run it once a day.

## API tokens

Scripts and agents can't fill in a password form. Give them a token with only the permissions they need.

```blood sample=samples/server/auth.blood#token
```

They send it as `Authorization: Bearer notes_…`. The prefix makes a leaked token easy to spot, and `preview` is the part you can show in a list later. The full token can't be shown twice, because you only keep its hash.

## The routes

```blood sample=samples/server/auth.blood#routes
```

`auth_error_response` answers 401 when it doesn't know who is asking and 403 when it knows and the answer is no.

## Signing in with another service

This is OAuth 2.0 with PKCE. The visitor leaves with a secret that only this browser holds, and comes back with a code that works only together with it.

```blood sample=samples/server/oauth.blood#config tab=Settings
```
```blood sample=samples/server/oauth.blood#start tab="Send them away"
```
```blood sample=samples/server/oauth.blood#callback tab="Welcome them back"
```

The reply holds an access token. Use it to ask the service who this is, then start a session as above.

## Content security policy

A content security policy tells the browser what a page may load, so injected code has nowhere to run. [`web.http.page`](/deploy/#servers) sends one that fits the page:

| Page | May run | May connect to |
| --- | --- | --- |
| `.Static` | Nothing | Nothing |
| `.Tap` | Scripts from your site | Your site |
| `.Island` | Scripts and WebAssembly from your site | Your site |

To load an image or open a socket on another domain, write the policy yourself and set the header on the response.

> [!WARNING]
> Inline scripts are blocked on every page, and `.Static` and `.Tap` block inline styles too. Put your CSS in a file.

## What you still need

- A limit on sign-in attempts. Nothing here slows down someone who tries a thousand passwords. Blood's `ratelimit` package can, but you have to call it.
- Password reset and email confirmation.
- Passkeys and two-factor codes.
