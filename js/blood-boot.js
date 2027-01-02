// blood-boot.js — discovers `[data-bw-island]` roots and hydrates zero-import WASM islands.
import { loadWasmInstance, mountIsland, hexToBytes, preloadFeatures } from "./blood-core.js";

// Compile-time feature flags rewritten by scripts/build-js.mjs (all false in blood-boot-slots-pure.min.js,
// where `data-bw-boot="interact"` still wakes on first pointerenter/focusin/click without replaying it).
const BW_DEV = true;
const BW_EXT = true;
const BW_REPLAY = true;

const rtCache = new Map();
let nextId = 1;

function getRuntime(src, noStore) {
  let p = rtCache.get(src);
  if (!p) {
    p = (BW_DEV ? loadWasmInstance(src, { noStore }) : loadWasmInstance(src)).catch((err) => {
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
    let feat = BW_EXT ? (root.getAttribute("data-bw-feat") || "") : "";
    if (BW_EXT && BW_REPLAY && !feat.includes("net") && (root.getAttribute("data-bw-key") || "").trim()) {
      feat = feat ? `${feat},net` : "net";
    }
    try {
      const noStore = BW_DEV && root.hasAttribute("data-bw-dev");
      let p = getRuntime(src, noStore);
      let rt = BW_EXT ? (await Promise.all([p, preloadFeatures(feat)]))[0] : await p;
      if (rt.retired) {
        if (rtCache.get(src) === p) rtCache.delete(src);
        p = getRuntime(src, noStore);
        rt = await p;
      }
      if (root.isConnected === false) return null;
      let handle;
      try {
        handle = BW_REPLAY
          ? mountWithSync(root, rt, nextId++, name, props)
          : mountIsland(root, rt, nextId++, name, props);
      } catch (err) {
        if (rt.retired && rtCache.get(src) === p) rtCache.delete(src);
        throw err;
      }
      if (!BW_REPLAY) getRegistry().push(handle);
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

function isOwned(root, el) {
  if (!isInside(root, el)) return false;
  for (let cur = el; cur && cur !== root; cur = cur.parentNode) {
    if (cur.getAttribute?.("data-bw-island") != null) return false;
  }
  return true;
}

function inputType(el) {
  return String(el.type || el.getAttribute?.("type") || "text").toLowerCase();
}

function isCheckType(type) {
  return type === "checkbox" || type === "radio";
}

function sameControl(a, b) {
  if (a === b) return true;
  const tag = String(a.tagName || "").toUpperCase();
  if (tag !== String(b.tagName || "").toUpperCase()) return false;
  if ((a.id || "") !== (b.id || "") || (a.name || "") !== (b.name || "")) return false;
  if (tag === "INPUT") return inputType(a) === inputType(b);
  if (tag === "SELECT") return !!a.multiple === !!b.multiple;
  return true;
}

function isSelectDirty(el, opts) {
  if (!el.multiple) {
    let def = -1;
    for (let i = 0; i < opts.length; i++) if (opts[i].defaultSelected) def = i;
    if (def < 0 && !(el.size > 1)) def = opts.findIndex((o) => !o.disabled && !(o.parentElement !== el && o.parentElement?.disabled));
    return opts.some((o, i) => !!o.selected !== (i === def));
  }
  return opts.some((o) => !!o.selected !== !!o.defaultSelected);
}

function defaultInputValue(el, t) {
  if ((t === "color" || t === "range") && typeof document !== "undefined" && document.createElement) {
    const tmp = document.createElement("input");
    // Copy constraints/value before setting type so range sanitizes to the real midpoint, not clamped 50.
    for (const a of ["min", "max", "step", "value"]) {
      if (el.hasAttribute?.(a)) tmp.setAttribute?.(a, el.getAttribute(a));
    }
    tmp.setAttribute?.("type", t);
    if (typeof tmp.value === "string") return tmp.value;
  }
  return el.defaultValue;
}

// Snapshots dirty owned form controls (typing/autofill before hydration) and focus/selection,
// mounts the island, then restores/dispatches before bootIsland resolves (ahead of click/submit replay).
function mountWithSync(root, rt, id, name, props) {
  const dirty = [];
  let focus;
  if (root.childNodes?.length) {
    for (const el of root.querySelectorAll?.("input,textarea,select") || []) {
      if (!isOwned(root, el)) continue;
      const tag = String(el.tagName || "").toUpperCase();
      if (tag === "SELECT") {
        const opts = Array.from(el.options || []);
        if (isSelectDirty(el, opts)) {
          dirty.push([captureTarget(root, el), 2, "", el.value, [opts.map((o) => o.value), opts.map((o) => !!o.selected)]]);
        }
      } else {
        const t = tag === "INPUT" ? inputType(el) : "";
        if (/^(file|button|submit|reset|image|hidden)$/.test(t)) continue;
        if (isCheckType(t)) {
          if (typeof el.defaultChecked === "boolean" && el.checked !== el.defaultChecked) {
            dirty.push([captureTarget(root, el), 1, t, el.checked]);
          }
        } else if (typeof el.defaultValue === "string" && el.value !== defaultInputValue(el, t)) {
          dirty.push([captureTarget(root, el), 0, t, el.value]);
        }
      }
    }
    const a = typeof document !== "undefined" ? document.activeElement : null;
    if (a && isOwned(root, a)) {
      let s = null, e = null, d;
      try {
        if (typeof a.selectionStart === "number") {
          s = a.selectionStart; e = a.selectionEnd; d = a.selectionDirection;
        }
      } catch {}
      focus = [captureTarget(root, a), s, e, d];
    }
  }
  const handle = mountIsland(root, rt, id, name, props);
  getRegistry().push(handle);
  if (root.getAttribute?.("data-bw-hydrated") !== "1") return handle;
  for (const [snap, k, t, v, sel] of dirty) {
    const el = resolveTarget(root, snap);
    if (!el || !isOwned(root, el) || !sameControl(snap.el, el)) continue;
    if (!k) {
      if (el.value !== v) el.value = v;
    } else if (k === 1) {
      if (el.checked !== v) el.checked = v;
      if (t === "radio" && !v) continue;
    } else if (el !== snap.el) {
      if (!el.options) continue;
      const [oldVals, oldSel] = sel;
      const nopts = Array.from(el.options);
      const newVals = nopts.map((o) => o.value);
      if (oldVals.length === newVals.length && oldVals.every((x, i) => x === newVals[i])) {
        nopts.forEach((o, i) => { o.selected = oldSel[i]; });
      } else {
        const vals = oldVals.filter((_, i) => oldSel[i]);
        const count = (arr, x) => arr.filter((y) => y === x).length;
        if (vals.some((x) => count(newVals, x) !== 1 || count(oldVals, x) !== 1)) continue;
        const want = new Set(vals);
        nopts.forEach((o) => { o.selected = want.has(o.value); });
      }
      if (!el.multiple && el.value !== v) el.value = v;
    }
    el.dispatchEvent?.(makeReplayEvent("input"));
    if (k) el.dispatchEvent?.(makeReplayEvent("change"));
  }
  if (focus) {
    const [snap, s, e, d] = focus;
    const ft = resolveTarget(root, snap);
    if (ft && isOwned(root, ft) && sameControl(snap.el, ft)) {
      const rep = ft !== snap.el;
      if (rep) {
        ft.focus?.({ preventScroll: true });
        if (typeof document !== "undefined" && document.activeElement === ft) root.__bwRestoredFocus = ft;
      }
      if (s !== null && e != null && ft.value?.length >= e) {
        try {
          if (rep || ft.selectionStart !== s || ft.selectionEnd !== e) ft.setSelectionRange?.(s, e, d);
        } catch {}
      }
    }
  }
  return handle;
}

function isNativeSubmit(form, submitter) {
  const fa = submitter?.getAttribute?.("formaction");
  if (fa != null && fa !== "") return true;
  const act = form.getAttribute?.("action");
  if (act != null && act !== "") return true;
  const method = submitter?.getAttribute?.("formmethod") || form.getAttribute?.("method") || "";
  return String(method).toLowerCase() === "dialog";
}

// 0 = ignore (let browser handle), 1 = capture, 2 = capture + preventDefault (action-less owned form submit).
function classifyClick(root, ev) {
  if (!ev || ev.__bwReplayed || ev.defaultPrevented) return 0;
  if (ev.button != null && ev.button !== 0) return 0;
  if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return 0;
  const t = ev.target;
  if (!t || !isOwned(root, t)) return 0;
  let submitEl = null;
  for (let cur = t; cur; cur = cur.parentNode) {
    const tag = cur.tagName ? String(cur.tagName).toUpperCase() : "";
    if (tag === "A" && (cur.hasAttribute?.("href") || cur.getAttribute?.("href") != null)) return 0;
    if (!submitEl && (tag === "BUTTON" || tag === "INPUT")) {
      const type = tag === "INPUT" ? inputType(cur) : String(cur.getAttribute?.("type") ?? "").toLowerCase();
      // Browser already toggled checkbox/radio natively; mountWithSync syncs it without double-toggling.
      if (tag === "INPUT" && isCheckType(type)) return 0;
      if ((tag === "BUTTON" && (type === "" || type === "submit")) ||
          (tag === "INPUT" && (type === "submit" || type === "image"))) {
        submitEl = cur;
      }
    }
    if (!submitEl && tag === "LABEL" && cur.control && isCheckType(inputType(cur.control))) return 0;
    if (tag === "FORM" && submitEl && (!submitEl.form || submitEl.form === cur)) {
      // Progressive-enhancement and dialog forms submit natively once; do not replay.
      if (isNativeSubmit(cur, submitEl)) return 0;
      // Island-owned form without an action: suppress the premature GET reload until hydrated.
      return 2;
    }
    if (cur === root) break;
  }
  const own = submitEl?.form;
  if (own) {
    if (!isOwned(root, own)) return 0;
    if (isNativeSubmit(own, submitEl)) return 0;
    return 2;
  }
  return 1;
}

function makeReplayEvent(type, init) {
  let ev;
  const cancelable = type !== "focusin" && type !== "input" && type !== "change";
  if (type === "click" && typeof MouseEvent === "function") {
    ev = new MouseEvent("click", {
      bubbles: true, cancelable: true,
      button: init.button, clientX: init.clientX, clientY: init.clientY,
    });
  } else if (type === "submit" && typeof SubmitEvent === "function") {
    try {
      ev = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: init?.submitter || null });
    } catch {
      ev = new Event("submit", { bubbles: true, cancelable: true });
      if (init?.submitter) ev.submitter = init.submitter;
    }
  } else if (type === "keydown" && typeof KeyboardEvent === "function") {
    ev = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  } else if (type === "focusin" && typeof FocusEvent === "function") {
    ev = new FocusEvent("focusin", { bubbles: true, cancelable: false });
  } else if (typeof Event === "function") {
    ev = new Event(type, { bubbles: true, cancelable });
    if (type === "click") {
      ev.button = init.button;
      ev.clientX = init.clientX;
      ev.clientY = init.clientY;
    } else if (type === "submit" && init?.submitter) {
      ev.submitter = init.submitter;
    } else if (type === "keydown") {
      Object.assign(ev, init);
    }
  } else {
    ev = { type, bubbles: true, cancelable, ...init };
  }
  ev.__bwReplayed = true;
  return ev;
}


function actionlessForm(root, ev) {
  if (!ev || ev.__bwReplayed || ev.defaultPrevented) return null;
  const form = ev.target;
  if (!form || !isOwned(root, form)) return null;
  const tag = form.tagName ? String(form.tagName).toUpperCase() : "";
  if (tag !== "FORM") return null;
  return isNativeSubmit(form, ev.submitter) ? null : form;
}

let wakeFns;
let wakeReg;
function watchWakeKey(doc, root, fn) {
  if (!wakeFns) {
    wakeFns = new WeakMap();
    wakeReg = typeof FinalizationRegistry === "function"
      ? new FinalizationRegistry((off) => off())
      : null;
  }
  const ref = new WeakRef(root);
  let active = true;
  const off = () => {
    if (!active) return;
    active = false;
    doc.removeEventListener?.("keydown", onKey);
    wakeReg?.unregister(ref);
    const el = ref.deref();
    if (el) wakeFns.delete(el);
  };
  const onKey = (ev) => {
    const el = ref.deref();
    const cb = el && el.isConnected !== false ? wakeFns.get(el) : null;
    if (!cb) return off();
    cb(ev);
  };
  wakeFns.set(root, fn);
  wakeReg?.register(root, off, ref);
  doc.addEventListener?.("keydown", onKey);
  return off;
}

function scheduleBootReplay(root, mode, start) {
  const isInteract = mode === "interact";
  let started = false;
  let bootP = null;
  let io = null;
  let pendingClick = null;
  let pendingFocus = null;
  let pendingSubmit = null;
  let pendingKey = null;
  const isHydrated = () => root.getAttribute?.("data-bw-hydrated") === "1";
  const keySpecs = isInteract && typeof document !== "undefined" && !isHydrated()
    ? (root.getAttribute?.("data-bw-key") || "").trim() : "";
  let removeKey = () => {};
  const cleanup = () => {
    if (io) { io.disconnect(); io = null; }
    root.removeEventListener?.("submit", onSubmit);
    root.removeEventListener?.("focusin", onFocus);
    root.removeEventListener?.("click", onClick);
    if (isInteract) {
      root.removeEventListener("pointerenter", onPointer);
      root.removeEventListener("input", onPointer);
      removeKey();
    }
  };
  const clearPending = () => {
    pendingClick = null;
    pendingFocus = null;
    pendingSubmit = null;
    pendingKey = null;
  };
  const replay = (handle) => {
    const fc = pendingFocus;
    const ck = pendingClick;
    const sb = pendingSubmit;
    const ky = pendingKey;
    const rf = root.__bwRestoredFocus;
    delete root.__bwRestoredFocus;
    clearPending();
    cleanup();
    if (handle === null || handle === false) return;
    if (root.isConnected === false) return;
    if (handle && typeof handle.unmount === "function" && !isHydrated()) return;
    if (fc && typeof document !== "undefined") {
      const ft = resolveTarget(root, fc);
      const active = document.activeElement;
      if (ft && ft !== rf && isOwned(root, ft) && sameControl(fc.el, ft) &&
          typeof ft.dispatchEvent === "function" &&
          (active === ft || (ft !== fc.el && active === fc.el))) {
        ft.dispatchEvent(makeReplayEvent("focusin"));
      }
    }
    if (ck) {
      const ct = resolveTarget(root, ck.snap);
      if (ct && isOwned(root, ct) && typeof ct.dispatchEvent === "function") {
        ct.dispatchEvent(makeReplayEvent("click", ck.init));
      }
    }
    if (sb && isHydrated()) {
      const st = resolveTarget(root, sb.snap);
      if (st && isOwned(root, st) && typeof st.dispatchEvent === "function") {
        const submitter = sb.sub ? resolveTarget(root, sb.sub) : null;
        st.dispatchEvent(makeReplayEvent("submit", {
          submitter: submitter && isOwned(root, submitter) && submitter.form === st ? submitter : null,
        }));
      }
    }
    if (ky && typeof window !== "undefined") window.dispatchEvent?.(makeReplayEvent("keydown", ky));
  };
  const begin = () => {
    if (started) return bootP;
    started = true;
    if (io) { io.disconnect(); io = null; }
    if (isInteract) {
      root.removeEventListener("pointerenter", onPointer);
      root.removeEventListener("input", onPointer);
    }
    try {
      bootP = start(root);
    } catch (err) {
      delete root.__bwRestoredFocus;
      clearPending();
      cleanup();
      if (isInteract) return null;
      throw err;
    }
    Promise.resolve(bootP).then(replay, () => {
      delete root.__bwRestoredFocus;
      clearPending();
      cleanup();
    });
    return bootP;
  };
  const onSubmit = (ev) => {
    if (isHydrated()) return;
    const form = actionlessForm(root, ev);
    if (!form) return;
    ev.preventDefault?.();
    const snap = captureTarget(root, form);
    if (snap) {
      const sub = ev.submitter && isOwned(root, ev.submitter) ? captureTarget(root, ev.submitter) : null;
      pendingSubmit = { snap, sub };
      if (pendingClick?.isSubmit) pendingClick = null;
    }
    begin();
  };
  const isIgnored = (ev) => ev?.__bwReplayed || (ev?.target && !isOwned(root, ev.target));
  const onPointer = (ev) => { if (!isIgnored(ev)) begin(); };
  const onFocus = (ev) => {
    if (isIgnored(ev)) return;
    if (ev && !isHydrated()) {
      const snap = captureTarget(root, ev.target);
      if (snap) pendingFocus = snap;
    }
    begin();
  };
  const onClick = (ev) => {
    if (isIgnored(ev)) return;
    if (ev && !isHydrated()) {
      const kind = classifyClick(root, ev);
      if (kind > 0) {
        if (kind === 2) ev.preventDefault?.();
        if (!(kind === 2 && pendingSubmit)) {
          const snap = captureTarget(root, ev.target);
          if (snap) {
            pendingClick = {
              snap,
              isSubmit: kind === 2,
              init: { button: ev.button || 0, clientX: ev.clientX || 0, clientY: ev.clientY || 0 },
            };
          }
        }
      }
    }
    begin();
  };
  if (!isHydrated() && typeof root.addEventListener === "function") {
    root.addEventListener("submit", onSubmit);
    root.addEventListener("focusin", onFocus, { passive: true });
    // Non-passive so an action-less island-owned <form> submit can call preventDefault() until hydrated.
    root.addEventListener("click", onClick);
  }
  if (mode === "idle") {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => begin());
    else setTimeout(() => begin(), 200);
    return null;
  }
  if (mode === "visible") {
    if (typeof IntersectionObserver === "function") {
      io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            begin();
            return;
          }
        }
      });
      io.observe(root);
      return null;
    }
    return begin();
  }
  const onKey = (ev) => {
    if (isHydrated()) return removeKey();
    if (!ev || ev.__bwReplayed || ev.defaultPrevented || ev.repeat || ev.isComposing) return;
    const k = ev.key?.toLowerCase?.();
    if (!k) return;
    const s = !!ev.shiftKey, c = !!ev.ctrlKey, a = !!ev.altKey, g = !!ev.metaKey, t = ev.target;
    if (!keySpecs.split(",").some((raw) => {
      const ps = raw.trim().toLowerCase().split("+");
      if (ps.pop() !== k) return false;
      let m = 0;
      for (const p of ps) {
        const i = ["shift", "ctrl", "alt", "meta", "mod"].indexOf(p);
        if (i < 0) return false;
        m |= 1 << i;
      }
      return s === !!(m & 1) && a === !!(m & 4) &&
        (m & 16 ? g !== c : c === !!(m & 2) && g === !!(m & 8)) &&
        (m || !(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(t.tagName))));
    })) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    removeKey();
    pendingKey = { key: ev.key, code: ev.code || "", ctrlKey: c, metaKey: g, altKey: a, shiftKey: s };
    begin();
  };
  if (isInteract) {
    root.addEventListener("pointerenter", onPointer, { once: true, passive: true });
    root.addEventListener("input", onPointer, { passive: true });
    if (keySpecs) removeKey = watchWakeKey(document, root, onKey);
    return null;
  }
  return begin();
}

/// Schedules `start(root)` according to `data-bw-boot` (`eager`, `visible`, `idle`, `interact`, `manual`).
/// Returns a Promise for `eager` (or unsupported-API fallback) starts so `bootAll` can await them in parallel.
export function scheduleBoot(root, start = bootIsland) {
  const mode = (root.getAttribute("data-bw-boot") || "eager").toLowerCase();
  if (mode === "manual") return null;
  if (BW_REPLAY) return scheduleBootReplay(root, mode, start);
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
  if (mode === "interact") {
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
