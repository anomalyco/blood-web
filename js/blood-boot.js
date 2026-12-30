// blood-boot.js — discovers `[data-bw-island]` roots and hydrates zero-import WASM islands.
import { loadWasmInstance, mountIsland, hexToBytes, preloadFeatures } from "./blood-core.js";

// Compile-time feature flag rewritten by scripts/build-js.mjs (false in blood-boot-slots-pure.min.js,
// where `data-bw-boot="interact"` still wakes on first pointerenter/focusin/click without replaying it).
const BW_REPLAY = true;

const rtCache = new Map();
let nextId = 1;

function getRuntime(src, noStore) {
  let p = rtCache.get(src);
  if (!p) {
    p = loadWasmInstance(src, { noStore }).catch((err) => {
      if (rtCache.get(src) === p) rtCache.delete(src);
      throw err;
    });
    rtCache.set(src, p);
  }
  return p;
}

function getRegistry() {
  if (typeof window === "undefined") return [];
  return (window.__bwIslands = window.__bwIslands || []);
}

export async function bootIsland(root) {
  if (!root || root.getAttribute("data-bw-hydrated") === "1") return null;
  if (root.__bwBooting) return root.__bwBootP;
  const name = root.getAttribute("data-bw-island");
  const src = root.getAttribute("data-bw-src");
  if (!src) {
    console.error(`blood-boot: missing data-bw-src on island "${name}"`);
    return null;
  }
  root.__bwBooting = true;
  return (root.__bwBootP = (async () => {
    const props = hexToBytes(root.getAttribute("data-bw-props") || "");
    const feat = root.getAttribute("data-bw-feat") || "";
    try {
      const noStore = root.hasAttribute("data-bw-dev");
      let p = getRuntime(src, noStore);
      let [rt] = await Promise.all([p, preloadFeatures(feat)]);
      if (rt.retired) {
        if (rtCache.get(src) === p) rtCache.delete(src);
        p = getRuntime(src, noStore);
        rt = await p;
      }
      if (root.isConnected === false) return null;
      let handle;
      try {
        handle = mountIsland(root, rt, nextId++, name, props);
      } catch (err) {
        if (rt.retired && rtCache.get(src) === p) rtCache.delete(src);
        throw err;
      }
      getRegistry().push(handle);
      return handle;
    } catch (err) {
      console.error(`blood-boot: failed to hydrate "${name}"`, err);
      return null;
    } finally {
      root.__bwBooting = false;
      root.__bwBootP = null;
    }
  })());
}

function isInside(root, node) {
  if (!root || !node) return false;
  if (typeof root.contains === "function") return root.contains(node);
  for (let cur = node; cur; cur = cur.parentNode) {
    if (cur === root) return true;
  }
  return false;
}

function captureTarget(root, el) {
  if (!el || !isInside(root, el)) return null;
  const path = [];
  let cur = el;
  while (cur && cur !== root) {
    const par = cur.parentNode;
    const kids = par?.childNodes;
    if (!kids) return { el, path: null, tag: el.tagName || "" };
    let idx = -1;
    for (let i = 0; i < kids.length; i++) {
      if (kids[i] === cur) { idx = i; break; }
    }
    if (idx < 0) return { el, path: null, tag: el.tagName || "" };
    path.push(idx);
    cur = par;
  }
  path.reverse();
  return { el, path, tag: el.tagName || "" };
}

function resolveTarget(root, snap) {
  if (!snap) return null;
  if (snap.el && snap.el.isConnected !== false && isInside(root, snap.el)) return snap.el;
  if (!snap.path) return null;
  let cur = root;
  for (let i = 0; i < snap.path.length; i++) {
    cur = cur?.childNodes?.[snap.path[i]];
    if (!cur) return null;
  }
  if (snap.tag && cur.tagName !== snap.tag) return null;
  return cur;
}

// 0 = ignore (let browser handle), 1 = capture, 2 = capture + preventDefault (action-less owned form submit).
function classifyClick(root, ev) {
  if (!ev || ev.__bwReplayed || ev.defaultPrevented) return 0;
  if (ev.button != null && ev.button !== 0) return 0;
  if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return 0;
  const t = ev.target;
  if (!t || !isInside(root, t)) return 0;
  let submitEl = null;
  for (let cur = t; cur; cur = cur.parentNode) {
    const tag = cur.tagName ? String(cur.tagName).toUpperCase() : "";
    if (tag === "A" && (cur.hasAttribute?.("href") || cur.getAttribute?.("href") != null)) return 0;
    if (!submitEl && (tag === "BUTTON" || tag === "INPUT")) {
      const type = String(cur.getAttribute?.("type") ?? "").toLowerCase();
      if ((tag === "BUTTON" && (type === "" || type === "submit")) ||
          (tag === "INPUT" && (type === "submit" || type === "image"))) {
        submitEl = cur;
      }
    }
    if (tag === "FORM" && submitEl) {
      // Progressive-enhancement forms with an explicit action submit natively once; do not replay.
      const act = cur.getAttribute?.("action");
      if (act != null && act !== "") return 0;
      // Island-owned form without an action: suppress the premature GET reload until hydrated.
      return 2;
    }
    if (cur === root) break;
  }
  // Do not replay a submit button owned by a <form> outside this island.
  if (submitEl?.form && !isInside(root, submitEl.form)) return 0;
  return 1;
}

function makeReplayEvent(type, init) {
  let ev;
  if (type === "click" && typeof MouseEvent === "function") {
    ev = new MouseEvent("click", {
      bubbles: true, cancelable: true,
      button: init.button, clientX: init.clientX, clientY: init.clientY,
    });
  } else if (type === "focusin" && typeof FocusEvent === "function") {
    ev = new FocusEvent("focusin", { bubbles: true, cancelable: false });
  } else if (typeof Event === "function") {
    ev = new Event(type, { bubbles: true, cancelable: type === "click" });
    if (type === "click") {
      ev.button = init.button;
      ev.clientX = init.clientX;
      ev.clientY = init.clientY;
    }
  } else {
    ev = { type, bubbles: true, cancelable: type === "click", ...init };
  }
  ev.__bwReplayed = true;
  return ev;
}
/// Schedules `start(root)` according to `data-bw-boot` (`eager`, `visible`, `idle`, `interact`, `manual`).
/// Returns a Promise for `eager` (or unsupported-API fallback) starts so `bootAll` can await them in parallel.
export function scheduleBoot(root, start = bootIsland) {
  const mode = (root.getAttribute("data-bw-boot") || "eager").toLowerCase();
  if (mode === "manual") return null;
  if (mode === "idle") {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => start(root));
    else setTimeout(() => start(root), 200);
    return null;
  }
  if (mode === "visible") {
    if (typeof IntersectionObserver === "function") {
      const io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            io.disconnect();
            start(root);
            return;
          }
        }
      });
      io.observe(root);
      return null;
    }
    return start(root);
  }
  if (!BW_REPLAY && mode === "interact") {
    const wake = () => {
      root.removeEventListener("pointerenter", wake);
      root.removeEventListener("focusin", wake);
      root.removeEventListener("click", wake);
      start(root);
    };
    const opt = { once: true, passive: true };
    root.addEventListener("pointerenter", wake, opt);
    root.addEventListener("focusin", wake, opt);
    root.addEventListener("click", wake, opt);
    return null;
  }
  if (BW_REPLAY && mode === "interact") {
    let started = false;
    let pendingClick = null;
    let pendingFocus = null;
    const isHydrated = () => root.getAttribute?.("data-bw-hydrated") === "1";
    const cleanup = () => {
      root.removeEventListener("pointerenter", onPointer);
      root.removeEventListener("focusin", onFocus);
      root.removeEventListener("click", onClick);
    };
    const replay = (handle) => {
      const fc = pendingFocus;
      const ck = pendingClick;
      pendingFocus = null;
      pendingClick = null;
      cleanup();
      if (handle === null || handle === false) return;
      if (root.isConnected === false) return;
      if (handle && typeof handle.unmount === "function" && !isHydrated()) return;
      if (fc && typeof document !== "undefined") {
        const ft = resolveTarget(root, fc);
        const active = document.activeElement;
        if (ft && typeof ft.dispatchEvent === "function" &&
            (active === ft || (ft !== fc.el && active === fc.el))) {
          ft.dispatchEvent(makeReplayEvent("focusin"));
        }
      }
      if (ck) {
        const ct = resolveTarget(root, ck.snap);
        if (ct && typeof ct.dispatchEvent === "function") {
          ct.dispatchEvent(makeReplayEvent("click", ck.init));
        }
      }
    };
    const begin = () => {
      if (started) return;
      started = true;
      root.removeEventListener("pointerenter", onPointer);
      let p;
      try {
        p = start(root);
      } catch {
        pendingClick = null;
        pendingFocus = null;
        cleanup();
        return;
      }
      Promise.resolve(p).then(replay, () => {
        pendingClick = null;
        pendingFocus = null;
        cleanup();
      });
    };
    const onPointer = () => begin();
    const onFocus = (ev) => {
      if (ev && !ev.__bwReplayed && !isHydrated()) {
        const snap = captureTarget(root, ev.target);
        if (snap) pendingFocus = snap;
      }
      if (!ev?.__bwReplayed) begin();
    };
    const onClick = (ev) => {
      if (ev && !isHydrated()) {
        const kind = classifyClick(root, ev);
        if (kind > 0) {
          if (kind === 2) ev.preventDefault?.();
          const snap = captureTarget(root, ev.target);
          if (snap) {
            pendingClick = {
              snap,
              init: { button: ev.button || 0, clientX: ev.clientX || 0, clientY: ev.clientY || 0 },
            };
          }
        }
      }
      if (!ev?.__bwReplayed) begin();
    };
    root.addEventListener("pointerenter", onPointer, { once: true, passive: true });
    root.addEventListener("focusin", onFocus, { passive: true });
    // Non-passive so an action-less island-owned <form> submit can call preventDefault() until hydrated.
    root.addEventListener("click", onClick);
    return null;
  }
  return start(root);
}

export async function bootAll(doc = document, start = bootIsland) {
  const roots = doc.querySelectorAll("[data-bw-island]");
  const eager = [];
  for (const root of roots) {
    if (root.getAttribute("data-bw-hydrated") === "1" || root.__bwBooting || root.__bwScheduled) continue;
    root.__bwScheduled = true;
    const p = scheduleBoot(root, start);
    if (p) eager.push(p);
  }
  if (eager.length) await Promise.all(eager);
}

if (typeof window !== "undefined") {
  getRegistry();
  window.__bwBoot = bootIsland;
}
if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => bootAll(), { once: true });
  } else {
    bootAll();
  }
}
