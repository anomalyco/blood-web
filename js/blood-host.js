// blood-host.js — opt-in lazy browser hooks chunk for blood-web v4 (OP_CMD_HOST = 47, IN_HOST = 11).
// Loaded only when an island declares a host subscription, emits a host command, or sets data-bw-feat="host".
const td = new TextDecoder("utf-8", { ignoreBOM: true });
const te = new TextEncoder();
const EMPTY = new Uint8Array(0);
const ALIGN = ["start", "center", "end", "nearest"];
const SAFE_ATTR_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_COLON_ATTR_RE = /^(?:data-|xml:|xlink:)[A-Za-z0-9._:-]+$/i;
const MAX_MEASURED = 4096;

function isSafeAttrName(name) {
  if (typeof name !== "string" || !name) return false;
  const lo = name.toLowerCase();
  if (lo.startsWith("on") || lo === "srcdoc") return false;
  return SAFE_ATTR_RE.test(name) || SAFE_COLON_ATTR_RE.test(name);
}

class R {
  constructor(u8) {
    this.b = u8;
    this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    this.p = 0;
  }
  u8() { return this.b[this.p++]; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  i32() { const v = this.dv.getInt32(this.p, true); this.p += 4; return v; }
  u64() { const v = this.dv.getBigUint64(this.p, true); this.p += 8; return v; }
  f32() { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  bytes() { const n = this.u32(); const s = this.b.subarray(this.p, this.p + n); this.p += n; return s; }
  str() { return td.decode(this.bytes()); }
}

class W {
  constructor(cap = 32) {
    this.b = new Uint8Array(cap);
    this.dv = new DataView(this.b.buffer);
    this.p = 0;
  }
  grow(n) {
    if (this.p + n <= this.b.length) return;
    let c = this.b.length * 2;
    while (c < this.p + n) c *= 2;
    const nb = new Uint8Array(c);
    nb.set(this.b.subarray(0, this.p));
    this.b = nb;
    this.dv = new DataView(nb.buffer);
  }
  u8(v) { this.grow(1); this.b[this.p++] = v & 255; return this; }
  u16(v) { this.grow(2); this.dv.setUint16(this.p, v, true); this.p += 2; return this; }
  i16(v) { this.grow(2); this.dv.setInt16(this.p, v, true); this.p += 2; return this; }
  u32(v) { this.grow(4); this.dv.setUint32(this.p, v >>> 0, true); this.p += 4; return this; }
  i64(v) { this.grow(8); this.dv.setBigInt64(this.p, v, true); this.p += 8; return this; }
  f32(v) { this.grow(4); this.dv.setFloat32(this.p, v, true); this.p += 4; return this; }
  str(s) {
    const eb = te.encode(s);
    this.u32(eb.byteLength);
    this.grow(eb.byteLength);
    this.b.set(eb, this.p);
    this.p += eb.byteLength;
    return this;
  }
  done() { return this.b.subarray(0, this.p); }
}

function getDpr() {
  return (typeof window !== "undefined" && window.devicePixelRatio) || 1;
}

function getStorage(kind) {
  if (typeof window === "undefined") return null;
  try { return kind === 1 ? window.sessionStorage : window.localStorage; } catch { return null; }
}

function isEditable(t) {
  if (!t || t.nodeType !== 1) return false;
  const tag = t.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return !!t.isContentEditable;
}

function encodeResize(w, h) {
  return new W(12).f32(w || 0).f32(h || 0).f32(getDpr()).done();
}

function encodePointer(e) {
  const pt = e.pointerType;
  const pk = pt === "touch" ? 1 : pt === "pen" ? 2 : pt === "mouse" || pt === undefined ? 0 : 3;
  const mods = (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0);
  return new W(33)
    .u8(e.button || 0).f32(e.clientX || 0).f32(e.clientY || 0).u8(pk)
    .u16(e.buttons || 0).u32(e.pointerId | 0).u8(mods)
    .f32(0).f32(0).f32(0).f32(0).done();
}

export function createHost(host) {
  const subs = new Map(); // `${kind}:${key}` -> { closed, stop }

  const alive = (gen) => (!host.isMounted || host.isMounted()) && host.isCurrentGen(gen);
  const defer = (gen, kind, key, payload) => {
    queueMicrotask(() => {
      if (alive(gen)) host.sendHost(kind, key, payload);
    });
  };

  function resolveTarget(r) {
    const tag = r.u8();
    if (tag === 0) return host.nodeByKey(r.u64());
    if (tag === 1) return host.root;
    if (tag === 2) {
      const sel = r.str();
      if (!sel) return host.root;
      try { return host.root?.querySelector?.(sel) || null; } catch { return null; }
    }
    if (tag === 3) {
      const sel = r.str();
      if (!sel || typeof document === "undefined") return null;
      try { return document.querySelector?.(sel) || null; } catch { return null; }
    }
    return null;
  }

  function delSub(kind, key) {
    const id = `${kind}:${key}`;
    const prev = subs.get(id);
    if (prev) {
      subs.delete(id);
      prev.closed = true;
      prev.stop?.();
    }
  }

  function setSub(kind, key, spec, gen) {
    delSub(kind, key);
    const id = `${kind}:${key}`;
    const entry = { closed: false, stop: null };
    const send = (pl = EMPTY) => {
      if (!entry.closed && alive(gen)) host.sendHost(kind, key, pl);
    };
    const r = new R(spec);

    if (kind === 1) { // HK_RESIZE
      const el = resolveTarget(r);
      if (!el || typeof ResizeObserver !== "function") return;
      const ro = new ResizeObserver((entries) => {
        if (entry.closed || !alive(gen)) return;
        const last = entries[entries.length - 1];
        const cr = last?.contentRect || el.getBoundingClientRect?.();
        if (cr) send(encodeResize(cr.width, cr.height));
      });
      ro.observe(el);
      entry.stop = () => ro.disconnect();
    } else if (kind === 2) { // HK_INTERSECT
      const el = resolveTarget(r);
      const threshold = r.f32();
      const rootMargin = r.str();
      if (!el || typeof IntersectionObserver !== "function") return;
      const opts = rootMargin ? { threshold, rootMargin } : { threshold };
      const io = new IntersectionObserver((entries) => {
        if (entry.closed || !alive(gen)) return;
        const last = entries[entries.length - 1];
        if (!last) return;
        send(new W(5).u8(last.isIntersecting ? 1 : 0).f32(last.intersectionRatio || 0).done());
      }, opts);
      io.observe(el);
      entry.stop = () => io.disconnect();
    } else if (kind === 3) { // HK_MEDIA
      const query = r.str();
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
      const mql = window.matchMedia(query);
      const fn = (e) => send(new Uint8Array([e.matches ? 1 : 0]));
      mql.addEventListener?.("change", fn);
      entry.stop = () => mql.removeEventListener?.("change", fn);
      const init = mql.matches ? 1 : 0;
      queueMicrotask(() => send(new Uint8Array([init])));
    } else if (kind === 4) { // HK_FONTS_READY
      const ready = typeof document !== "undefined" && document.fonts?.ready;
      if (!ready || typeof ready.then !== "function") return;
      ready.then(() => send(EMPTY), () => {});
    } else if (kind === 5) { // HK_WIN_RESIZE
      if (typeof window === "undefined") return;
      const fn = () => send(encodeResize(window.innerWidth, window.innerHeight));
      window.addEventListener("resize", fn);
      entry.stop = () => window.removeEventListener("resize", fn);
    } else if (kind === 6) { // HK_WIN_SCROLL
      if (typeof window === "undefined") return;
      const fn = () => {
        const de = typeof document !== "undefined" ? document.documentElement : null;
        send(new W(16)
          .f32(window.scrollY || 0).f32(window.scrollX || 0)
          .f32(de?.scrollHeight || 0).f32(window.innerHeight || de?.clientHeight || 0).done());
      };
      window.addEventListener("scroll", fn, { passive: true });
      entry.stop = () => window.removeEventListener("scroll", fn);
    } else if (kind === 7) { // HK_WIN_BLUR
      if (typeof window === "undefined") return;
      const fn = () => send(EMPTY);
      window.addEventListener("blur", fn);
      entry.stop = () => window.removeEventListener("blur", fn);
    } else if (kind === 8) { // HK_WIN_KEY
      if (typeof window === "undefined") return;
      const flags = spec.byteLength ? r.u8() : 0;
      const name = (flags & 1) ? "keyup" : "keydown";
      const cap = !!(flags & 2);
      const fn = (e) => {
        const t = e.target;
        const composing = !!(e.isComposing || e.keyCode === 229);
        const mods = (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0)
          | (e.metaKey ? 8 : 0) | (composing ? 16 : 0) | (e.repeat ? 32 : 0);
        const ed = isEditable(t);
        const ctrl = ed || !!t?.closest?.("button,a[href],summary");
        const dlg = !!t?.closest?.("dialog,[popover],[role=\"dialog\"]");
        const cf = (ed ? 1 : 0) | (ctrl ? 2 : 0) | (dlg ? 4 : 0);
        send(new W(32).str(e.key || "").u8(mods).u8(cf).done());
      };
      window.addEventListener(name, fn, cap);
      entry.stop = () => window.removeEventListener(name, fn, cap);
    } else if (kind === 9) { // HK_WIN_POINTER_DOWN
      if (typeof window === "undefined") return;
      const fn = (e) => send(encodePointer(e));
      window.addEventListener("pointerdown", fn, { passive: true });
      entry.stop = () => window.removeEventListener("pointerdown", fn);
    } else if (kind === 10 || kind === 11) { // HK_WIN_WHEEL / HK_WIN_TOUCH_START
      if (typeof window === "undefined") return;
      const name = kind === 10 ? "wheel" : "touchstart";
      const fn = () => send(EMPTY);
      window.addEventListener(name, fn, { passive: true });
      entry.stop = () => window.removeEventListener(name, fn);
    } else {
      return;
    }
    subs.set(id, entry);
  }

  function exec(sub, data, gen) {
    if (!alive(gen)) return;
    const r = new R(data);
    switch (sub) {
      case 1: { const k = r.u8(), key = r.str(), spec = r.bytes(); setSub(k, key, spec, gen); break; }
      case 2: { const k = r.u8(), key = r.str(); delSub(k, key); break; }
      case 3: { // HC_DIALOG
        const el = host.nodeByKey(r.u64()), mode = r.u8(), rv = r.str();
        if (!el) break;
        try {
          if (mode === 0) { if (!el.open) el.showModal?.(); }
          else if (mode === 1) { if (!el.open) el.show?.(); }
          else if (rv) el.close?.(rv);
          else el.close?.();
        } catch {}
        break;
      }
      case 4: { // HC_POPOVER
        const el = host.nodeByKey(r.u64()), mode = r.u8();
        if (!el) break;
        try {
          if (mode === 0) el.showPopover?.();
          else if (mode === 1) el.hidePopover?.();
          else el.togglePopover?.();
        } catch {}
        break;
      }
      case 5: { // HC_SCROLL_INTO_VIEW
        const el = resolveTarget(r), block = ALIGN[r.u8()] || "nearest", inline = ALIGN[r.u8()] || "nearest", smooth = r.u8() === 1;
        el?.scrollIntoView?.({ block, inline, behavior: smooth ? "smooth" : "instant" });
        break;
      }
      case 6: { // HC_SCROLL_TO
        const x = r.f32(), y = r.f32(), smooth = r.u8() === 1;
        if (typeof window !== "undefined") window.scrollTo?.({ left: x, top: y, behavior: smooth ? "smooth" : "instant" });
        break;
      }
      case 7: { // HC_FOCUS
        const el = resolveTarget(r), flags = r.u8();
        if (!el) break;
        if ((flags & 2) && !el.hasAttribute?.("tabindex")) el.setAttribute?.("tabindex", "-1");
        el.focus?.((flags & 1) ? { preventScroll: true } : undefined);
        break;
      }
      case 8: { // HC_POINTER_CAPTURE
        const el = resolveTarget(r), pid = r.i32(), cap = r.u8() === 1;
        if (!el) break;
        try {
          if (cap) el.setPointerCapture?.(pid);
          else el.releasePointerCapture?.(pid);
        } catch {}
        break;
      }
      case 9: { // HC_DOC_ATTR
        const name = r.str(), set = r.u8() === 1, val = r.str();
        const de = typeof document !== "undefined" ? document.documentElement : null;
        if (!de || !isSafeAttrName(name)) break;
        if (set) de.setAttribute?.(name, val);
        else de.removeAttribute?.(name);
        break;
      }
      case 10: { // HC_DOC_STYLE
        const prop = r.str(), val = r.str();
        const st = typeof document !== "undefined" ? document.documentElement?.style : null;
        if (!st || !prop) break;
        if (val === "") st.removeProperty?.(prop);
        else st.setProperty?.(prop, val);
        break;
      }
      case 11: { // HC_TITLE
        const title = r.str();
        if (typeof document !== "undefined") document.title = title;
        break;
      }
      case 12: { // HC_MEASURE
        const key = r.str(), el = resolveTarget(r);
        const rc = el?.getBoundingClientRect?.();
        const pl = rc
          ? new W(17).u8(1).f32(rc.left || 0).f32(rc.top || 0).f32(rc.width || 0).f32(rc.height || 0).done()
          : new Uint8Array([0]);
        defer(gen, 32, key, pl);
        break;
      }
      case 13: { // HC_MEASURE_VIEWPORT
        const key = r.str();
        const win = typeof window !== "undefined" ? window : null;
        const de = typeof document !== "undefined" ? document.documentElement : null;
        const pl = new W(24)
          .f32(win?.innerWidth || 0).f32(win?.innerHeight || 0)
          .f32(win?.scrollX || 0).f32(win?.scrollY || 0)
          .f32(de?.scrollHeight || 0).f32(getDpr()).done();
        defer(gen, 33, key, pl);
        break;
      }
      case 14: { // HC_MEASURE_ALL
        const key = r.str(), sel = r.str(), isDoc = r.u8() === 1;
        const scope = isDoc ? (typeof document !== "undefined" ? document : null) : host.root;
        let list = [];
        if (scope && sel) {
          try { list = scope.querySelectorAll?.(sel) || []; } catch { list = []; }
        }
        const n = Math.min(list.length, MAX_MEASURED);
        const w = new W(4 + n * 24).u32(n);
        for (let i = 0; i < n; i++) {
          const el = list[i];
          const rc = el?.getBoundingClientRect?.();
          w.f32(rc?.left || 0).f32(rc?.top || 0).f32(rc?.width || 0).f32(rc?.height || 0).str(el?.id || "");
        }
        defer(gen, 34, key, w.done());
        break;
      }
      case 15: { // HC_STORAGE_GET
        const st = getStorage(r.u8()), key = r.str();
        let val = null;
        if (st) { try { val = st.getItem(key); } catch { val = null; } }
        const pl = val === null ? new Uint8Array([0]) : new W(5 + val.length * 3).u8(1).str(val).done();
        defer(gen, 35, key, pl);
        break;
      }
      case 16: { // HC_STORAGE_SET
        const st = getStorage(r.u8()), key = r.str(), val = r.str();
        if (st) { try { st.setItem(key, val); } catch {} }
        break;
      }
      case 17: { // HC_STORAGE_REMOVE
        const st = getStorage(r.u8()), key = r.str();
        if (st) { try { st.removeItem(key); } catch {} }
        break;
      }
      case 18: { // HC_CLIPBOARD_WRITE
        const replyKey = r.str(), text = r.str();
        const cb = typeof navigator !== "undefined" ? navigator.clipboard : null;
        const reply = (ok) => { if (replyKey && alive(gen)) host.sendHost(36, replyKey, new Uint8Array([ok ? 1 : 0])); };
        if (!cb || typeof cb.writeText !== "function") {
          if (replyKey) defer(gen, 36, replyKey, new Uint8Array([0]));
          break;
        }
        Promise.resolve().then(() => cb.writeText(text)).then(() => reply(true), () => reply(false));
        break;
      }
      case 19: { // HC_CLOCK
        const key = r.str();
        const d = new Date();
        const pl = new W(15)
          .i64(BigInt(d.getTime())).i16(d.getTimezoneOffset())
          .u8(d.getHours()).u8(d.getMinutes()).u8(d.getSeconds()).u16(d.getMilliseconds()).done();
        defer(gen, 37, key, pl);
        break;
      }
    }
  }

  function stopSubs() {
    for (const entry of subs.values()) {
      entry.closed = true;
      entry.stop?.();
    }
    subs.clear();
  }

  return { exec, stopSubs, stop: stopSubs };
}
