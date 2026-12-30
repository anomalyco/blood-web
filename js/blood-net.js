// blood-net.js — fetch, SSE (EventSource), timers, and client-side routing for blood-web v4.
const te = new TextEncoder();

export function createNet(host, emitTrace) {
  const fetches = new Map(); // reqId (BigInt) -> AbortController
  const streams = new Map(); // key -> { es, timer, closed }
  const timers = new Map();  // key -> timeoutId
  let routeOn = false;
  let shortcuts = [];
  let shortcutGen = 0;
  let keyDownOn = false;
  let keyUpOn = false;

  function isEditableTarget(t) {
    if (!t || t.nodeType !== 1) return false;
    const tag = t.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    return !!t.isContentEditable;
  }

  function matchShortcuts(e, isUp) {
    if (!shortcuts.length || !host.isCurrentGen(shortcutGen)) return;
    if (e.isComposing || e.keyCode === 229) return;
    const rawKey = typeof e.key === "string" ? e.key : "";
    const ek = rawKey.length === 1 ? rawKey.toLowerCase() : rawKey;
    const editable = isEditableTarget(e.target);
    for (const s of shortcuts) {
      const f = s.flags;
      if (!!(f & 128) !== isUp) continue;
      if (e.repeat && !(f & 64)) continue;
      if ((f & 32) && editable) continue;
      if (!!e.shiftKey !== !!(f & 1)) continue;
      if (!!e.ctrlKey !== !!(f & 2)) continue;
      if (!!e.altKey !== !!(f & 4)) continue;
      if (!!e.metaKey !== !!(f & 8)) continue;
      const sk = s.key.length === 1 ? s.key.toLowerCase() : s.key;
      if (ek !== sk) continue;
      if (f & 16) e.preventDefault?.();
      host.sendShortcut(s.id, e);
      return;
    }
  }

  const onKeyDown = (e) => matchShortcuts(e, false);
  const onKeyUp = (e) => matchShortcuts(e, true);

  function setShortcuts(list, gen) {
    shortcuts = Array.isArray(list) ? list : [];
    shortcutGen = gen;
    const wantDown = shortcuts.some((s) => !(s.flags & 128));
    const wantUp = shortcuts.some((s) => !!(s.flags & 128));
    if (typeof window === "undefined") return;
    if (wantDown !== keyDownOn) {
      keyDownOn = wantDown;
      if (wantDown) window.addEventListener("keydown", onKeyDown);
      else window.removeEventListener("keydown", onKeyDown);
    }
    if (wantUp !== keyUpOn) {
      keyUpOn = wantUp;
      if (wantUp) window.addEventListener("keyup", onKeyUp);
      else window.removeEventListener("keyup", onKeyUp);
    }
  }

  function onPopState() {
    if (!routeOn) return;
    host.sendRoute(location.pathname + location.search);
  }

  function onDocClick(e) {
    if (!routeOn || e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target?.closest?.("a[href]");
    if (!a || !host.root.contains(a)) return;
    if (a.hasAttribute("data-native") || a.hasAttribute("download") || a.target) return;
    const href = a.getAttribute("href") || "";
    if (!href.startsWith("/") || href.startsWith("//")) return;
    const url = new URL(href, location.origin);
    if (url.origin !== location.origin) return;
    if (url.searchParams.get("nojs") === "1") return;
    const next = url.pathname + url.search;
    const cur = location.pathname + location.search;
    if (next === cur && url.hash) return;
    e.preventDefault();
    if (next !== cur) {
      history.pushState(null, "", next + url.hash);
      host.sendRoute(next);
    }
  }

  function setRouteSub(on) {
    if (on === routeOn) return;
    routeOn = on;
    if (on) {
      window.addEventListener("popstate", onPopState);
      document.addEventListener("click", onDocClick);
    } else {
      window.removeEventListener("popstate", onPopState);
      document.removeEventListener("click", onDocClick);
    }
  }

  async function runFetch(reqId, method, url, contentType, bodyBytes, extraHeaders) {
    const id = typeof reqId === "bigint" ? reqId : BigInt(reqId);
    const prev = fetches.get(id);
    if (prev) prev.abort();
    const ac = new AbortController();
    fetches.set(id, ac);
    const release = () => {
      if (fetches.get(id) === ac) fetches.delete(id);
    };
    const isAlive = () => (host.isMounted ? host.isMounted() : true);
    const t0 = performance.now();
    const headers = {};
    if (contentType) headers["Content-Type"] = contentType;
    if (Array.isArray(extraHeaders)) {
      for (const [k, v] of extraHeaders) headers[k] = v;
    }
    const init = { method, headers, signal: ac.signal, cache: "no-store" };
    if (bodyBytes && bodyBytes.byteLength > 0 && method !== "GET" && method !== "HEAD") {
      init.body = bodyBytes;
    }
    try {
      const resp = await fetch(url, init);
      const buf = new Uint8Array(await resp.arrayBuffer());
      const ms = Math.round(performance.now() - t0);
      release();
      if (!isAlive()) return;
      emitTrace("http", () => ({
        method, url, status: resp.status, bytes: buf.byteLength, ms,
        kind: "c.fetch",
        preview: new TextDecoder().decode(buf.subarray(0, 180)),
      }));
      host.sendFetch(id, 1, resp.status, buf);
    } catch (err) {
      release();
      if (!isAlive()) return;
      if (err?.name === "AbortError") return;
      const ms = Math.round(performance.now() - t0);
      emitTrace("http", { method, url, status: 0, bytes: 0, ms, kind: "error", preview: String(err) });
      host.sendFetch(id, 0, 0, new Uint8Array(0));
    }
  }

  function abortFetch(reqId) {
    const id = typeof reqId === "bigint" ? reqId : BigInt(reqId);
    const ac = fetches.get(id);
    if (ac) {
      fetches.delete(id);
      ac.abort();
    }
  }

  function liveFetchIds() {
    return Array.from(fetches.keys());
  }

  function closeStreamEntry(entry) {
    entry.closed = true;
    if (entry.timer !== null) { clearTimeout(entry.timer); entry.timer = null; }
    if (entry.es) { entry.es.close(); entry.es = null; }
  }

  function openSse(key, url, events, gen) {
    closeSse(key);
    const names = [...new Set(Array.isArray(events) && events.length > 0 ? events : ["message"])];
    const entry = { es: null, timer: null, closed: false };
    let retries = 0;
    const connect = () => {
      if (entry.closed || !host.isCurrentGen(gen)) return;
      const es = new EventSource(url);
      entry.es = es;
      es.addEventListener("open", () => {
        if (entry.closed || !host.isCurrentGen(gen)) return;
        retries = 0;
        emitTrace("sse", { name: "open", url, data: "connected" });
        host.sendSse(key, 0, "", "", "");
      });
      for (const name of names) {
        es.addEventListener(name, (ev) => {
          if (entry.closed || !host.isCurrentGen(gen)) return;
          const id = ev.lastEventId || "";
          const data = typeof ev.data === "string" ? ev.data : "";
          emitTrace("sse", () => ({ name, id, data: data.slice(0, 200) }));
          host.sendSse(key, 1, id, name, data);
        });
      }
      es.addEventListener("error", () => {
        if (entry.closed || !host.isCurrentGen(gen)) return;
        retries += 1;
        const closedState = typeof EventSource.CLOSED === "number" ? EventSource.CLOSED : 2;
        if (es.readyState === closedState) {
          es.close();
          if (entry.es === es) entry.es = null;
          host.sendSse(key, 3, "", "", "", 0);
          if (entry.closed || !host.isCurrentGen(gen)) return;
          const delay = Math.min(30000, 1000 * (2 ** Math.min(retries - 1, 5)));
          entry.timer = setTimeout(() => {
            entry.timer = null;
            connect();
          }, delay);
        } else {
          host.sendSse(key, 2, "", "", "", retries);
        }
      });
    };
    streams.set(key, entry);
    connect();
  }

  function closeSse(key) {
    const entry = streams.get(key);
    if (entry) { streams.delete(key); closeStreamEntry(entry); }
  }

  function setTimer(key, ms, gen) {
    cancelTimer(key);
    const id = setTimeout(() => {
      timers.delete(key);
      if (host.isCurrentGen(gen)) host.sendTimer(key);
    }, ms);
    timers.set(key, id);
  }

  function cancelTimer(key) {
    const id = timers.get(key);
    if (id !== undefined) { clearTimeout(id); timers.delete(key); }
  }

  function navigate(url, replace) {
    const parsed = new URL(url, location.origin);
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
    host.sendRoute(parsed.pathname + parsed.search);
  }

  function stopSubs() {
    for (const entry of streams.values()) closeStreamEntry(entry);
    streams.clear();
    for (const id of timers.values()) clearTimeout(id);
    timers.clear();
    setRouteSub(false);
    setShortcuts([], 0);
  }

  function stopAll() {
    for (const ac of fetches.values()) ac.abort();
    fetches.clear();
    stopSubs();
  }

  return { runFetch, abortFetch, liveFetchIds, openSse, closeSse, setTimer, cancelTimer, navigate, setRouteSub, setShortcuts, stopSubs, stopAll, te };
}