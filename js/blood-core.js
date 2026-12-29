// blood-core.js — BWOP v4 microkernel, zero-create SSR adoption, and atomic HMR swap.
import { createMotion } from "./blood-motion.js";
import { createNet } from "./blood-net.js";

const MAGIC = 0x504f5742; // "BWOP"
const td = new TextDecoder("utf-8", { ignoreBOM: true });
const te = new TextEncoder();

const ABI = {
  INIT: 0, OPEN: 1, EVENT: 2, COMMIT: 3, FRAME: 4, LAYOUT: 5,
  ADOPT: 6, SNAPSHOT: 7, RESTORE: 8, CLOSE: 9, READ: 10,
};

const EV_NAMES = {
  1: "click", 2: "pointerdown", 3: "pointermove", 4: "pointerup", 5: "pointercancel",
  10: "keydown", 11: "keyup", 12: "input", 13: "change",
  14: "focusin", 15: "focusout", 36: "submit", 37: "dblclick",
};

const TRAP_NAMES = [
  "", "integer_overflow", "division_by_zero", "shift_out_of_bounds", "bounds_check",
  "requires_violation", "ensures_violation", "arena_out_of_memory", "step_budget_exceeded",
  "assertion_failed", "utf8_boundary", "heap_budget_exceeded",
];

export function isTracing() {
  return typeof window !== "undefined" && !!window.__bwTrace;
}

export function emitTrace(kind, detail) {
  if (!isTracing()) return;
  const payload = typeof detail === "function" ? detail() : detail;
  window.dispatchEvent(new CustomEvent("bw:trace", { detail: { kind, ts: Date.now(), ...payload } }));
}

export function hexToBytes(hex) {
  if (!hex || hex.length % 2 !== 0) return new Uint8Array(0);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

class Writer {
  constructor(cap = 128) { this.buf = new Uint8Array(cap); this.dv = new DataView(this.buf.buffer); this.p = 0; }
  grow(n) {
    if (this.p + n <= this.buf.length) return;
    let c = this.buf.length * 2;
    while (c < this.p + n) c *= 2;
    const nb = new Uint8Array(c);
    nb.set(this.buf.subarray(0, this.p));
    this.buf = nb;
    this.dv = new DataView(nb.buffer);
  }
  u8(v) { this.grow(1); this.buf[this.p++] = v & 255; return this; }
  u16(v) { this.grow(2); this.dv.setUint16(this.p, v, true); this.p += 2; return this; }
  u32(v) { this.grow(4); this.dv.setUint32(this.p, v >>> 0, true); this.p += 4; return this; }
  u64(v) { this.grow(8); this.dv.setBigUint64(this.p, BigInt(v), true); this.p += 8; return this; }
  f32(v) { this.grow(4); this.dv.setFloat32(this.p, v, true); this.p += 4; return this; }
  bytes(b) { this.u32(b.byteLength); this.grow(b.byteLength); this.buf.set(b, this.p); this.p += b.byteLength; return this; }
  str(s) { return this.bytes(te.encode(s)); }
  done() { return this.buf.subarray(0, this.p); }
}

class Reader {
  constructor(u8) { this.u8a = u8; this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); this.p = 0; }
  u8() { return this.u8a[this.p++]; }
  u16() { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  u64() { const v = this.dv.getBigUint64(this.p, true); this.p += 8; return v; }
  f32() { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  bytes() { const n = this.u32(); const s = this.u8a.subarray(this.p, this.p + n); this.p += n; return s; }
  str() { return td.decode(this.bytes()); }
}

export async function loadWasmInstance(url, opts = {}) {
  const resp = await fetch(url, opts.noStore ? { cache: "no-store" } : undefined);
  if (!resp.ok) throw new Error(`WASM fetch failed: HTTP ${resp.status} (${url})`);
  const bytes = await resp.arrayBuffer();
  const mod = await WebAssembly.compile(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length !== 0) {
    throw new Error(`blood-web: expected 0 WASM imports, got ${imports.length}`);
  }
  const inst = await WebAssembly.instantiate(mod, {});
  const ex = inst.exports;
  if (typeof ex.__wasm_call_ctors === "function") ex.__wasm_call_ctors();
  if (typeof ex.bw_call !== "function") throw new Error("blood-web: missing bw_call export");
  return createRuntime(ex, bytes.byteLength);
}

function createRuntime(ex, wasmBytes) {
  let inCap = 1024;
  let inPtr = ex.blood_alloc(inCap, 16) >>> 0;
  let outCap = 16384;
  let outPtr = ex.blood_alloc(outCap, 16) >>> 0;

  function guard(label, fn) {
    try { return fn(); } catch (err) {
      if (typeof ex.__blood_last_trap_ptr === "function" && ex.memory) {
        const ptr = ex.__blood_last_trap_ptr() >>> 0;
        const buf = ex.memory.buffer;
        if (ptr && ptr + 16 <= buf.byteLength) {
          const dv = new DataView(buf, ptr, 16);
          const kind = dv.getUint32(0, true);
          const exprId = dv.getInt32(4, true);
          const name = kind === 255 ? "unhandled_fail" : (TRAP_NAMES[kind] || `trap_${kind}`);
          throw new Error(`WASM trap [${label}] ${name} (expr=${exprId})`, { cause: err });
        }
      }
      throw err;
    }
  }

  function ensureIn(n) {
    if (n <= inCap) return;
    if (inPtr) ex.blood_free(inPtr, inCap);
    inCap = Math.max(n, inCap * 2);
    inPtr = ex.blood_alloc(inCap, 16) >>> 0;
  }

  function ensureOut(n) {
    if (n <= outCap) return;
    if (outPtr) ex.blood_free(outPtr, outCap);
    outCap = Math.max(n, outCap * 2);
    outPtr = ex.blood_alloc(outCap, 16) >>> 0;
  }

  const h = guard("INIT", () => ex.bw_call(ABI.INIT, 0n, 0, 0, 0, 0, 0));

  function call(op, arg, input = new Uint8Array(0), label = `op_${op}`) {
    ensureIn(input.byteLength);
    if (input.byteLength > 0) new Uint8Array(ex.memory.buffer, inPtr, input.byteLength).set(input);
    let need = Number(guard(label, () => ex.bw_call(op, h, arg, inPtr, input.byteLength, outPtr, outCap)));
    if (need > outCap) {
      ensureOut(need);
      need = Number(guard("READ", () => ex.bw_call(ABI.READ, h, arg, 0, 0, outPtr, outCap)));
    }
    if (need === 0) return new Uint8Array(0);
    return new Uint8Array(ex.memory.buffer, outPtr, need).slice();
  }

  return { ex, h, wasmBytes, call };
}

export function mountIsland(root, runtime, islandId, partName, propBytes) {
  let rt = runtime;
  let gen = 1;
  let epoch = 1;
  const nodes = new Map([[0, root]]);
  const keys = new Map(); // BigInt -> Node
  const nodeKeys = new WeakMap(); // Node -> BigInt
  const nodeHandles = new WeakMap(); // Node -> handle
  const listeners = new Map(); // handle -> Array<[evName, fn]>

  function trackNode(h, node) {
    nodes.set(h, node);
    nodeHandles.set(node, h);
  }

  function dropSubtree(el) {
    if (!el) return;
    let ch = el.firstChild;
    while (ch) {
      dropSubtree(ch);
      ch = ch.nextSibling;
    }
    const h = nodeHandles.get(el);
    if (h !== undefined) {
      clearListeners(h);
      nodes.delete(h);
      nodeHandles.delete(el);
    }
    const k = nodeKeys.get(el);
    if (k && keys.get(k) === el) keys.delete(k);
  }
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? 1 : 0;

  function setKey(node, keyId) {
    if (keyId && keyId !== 0n) {
      keys.set(keyId, node);
      nodeKeys.set(node, keyId);
    }
  }

  function clearListeners(h) {
    const list = listeners.get(h);
    const el = nodes.get(h);
    if (list && el) {
      for (const [ev, fn] of list) el.removeEventListener(ev, fn);
    }
    listeners.delete(h);
  }

  function encodeKeyPayload(e) {
    const composing = !!(e.isComposing || e.keyCode === 229);
    const m = (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0)
      | (e.metaKey ? 8 : 0) | (composing ? 16 : 0) | (e.repeat ? 32 : 0);
    return new Writer(32).str(e.key || "").u8(m).done();
  }

  function encodeDomPayload(evCode, e, el) {
    if ((evCode >= 1 && evCode <= 5) || evCode === 37) {
      return new Writer(16).u8(e.button || 0).f32(e.clientX || 0).f32(e.clientY || 0).done();
    }
    if (evCode === 10 || evCode === 11) {
      return encodeKeyPayload(e);
    }
    if (evCode === 12 || evCode === 13) {
      const composing = !!(e.isComposing || el._bwComposing);
      return new Writer(64).str(String(el.value ?? "")).u8(el.checked ? 1 : 0).u8(composing ? 1 : 0).done();
    }
    if (evCode === 36) {
      const fd = new FormData(el, e.submitter || undefined);
      const params = new URLSearchParams();
      for (const [k, v] of fd.entries()) {
        if (typeof v === "string") params.append(k, v);
      }
      return te.encode(params.toString());
    }
    return new Uint8Array(0);
  }

  function bindHandlers(h, specs) {
    clearListeners(h);
    const el = nodes.get(h);
    if (!el || !specs.length) return;
    const list = [];
    for (const { evCode, flags, id } of specs) {
      const name = EV_NAMES[evCode];
      if (!name) continue;
      const dispatch = (e) => {
        const pl = encodeDomPayload(evCode, e, el);
        const msg = new Writer(32 + pl.byteLength).u8(1).u32(epoch).u8(evCode).u64(id).bytes(pl).done();
        const patch = rt.call(ABI.EVENT, islandId, msg, `EVENT:${name}`);
        if (patch.byteLength) applyPatch(patch, `event:${name}`);
      };
      const fn = (e) => {
        if (flags & 1) e.preventDefault();
        if (flags & 2) e.stopPropagation();
        dispatch(e);
      };
      el.addEventListener(name, fn);
      list.push([name, fn]);
      if (evCode === 12) {
        // Track IME composition so SET_PROP_STR never clobbers preedit text, and flush
        // the committed value on compositionend (Safari/Firefox may omit a trailing input).
        const onStart = () => { el._bwComposing = true; };
        const onEnd = () => { el._bwComposing = false; dispatch({ isComposing: false }); };
        el.addEventListener("compositionstart", onStart);
        el.addEventListener("compositionend", onEnd);
        list.push(["compositionstart", onStart], ["compositionend", onEnd]);
      }
    }
    listeners.set(h, list);
  }

  const host = {
    root,
    isCurrentGen: (g) => g === gen,
    nodeByKey: (k) => keys.get(k) || null,
    sendLayout(buf) {
      const patch = rt.call(ABI.LAYOUT, islandId, buf, "LAYOUT");
      if (patch.byteLength) applyPatch(patch, "layout", true);
    },
    sendFrame(buf) {
      const patch = rt.call(ABI.FRAME, islandId, buf, "FRAME");
      if (!patch.byteLength) return false;
      applyPatch(patch, "frame", true);
      return true;
    },
    sendFetch(key, ok, status, body) {
      const inner = new Writer(8 + body.byteLength).u8(ok).u16(status).bytes(body).done();
      const msg = new Writer(16 + key.length + inner.byteLength).u8(2).str(key).bytes(inner).done();
      const patch = rt.call(ABI.EVENT, islandId, msg, `FETCH:${key}`);
      if (patch.byteLength) applyPatch(patch, `fetch:${key}`);
    },
    sendLoad(key, ok, status, body) {
      const msg = new Writer(16 + key.length + body.byteLength).u8(3).str(key).u8(ok).u16(status).bytes(body).done();
      const patch = rt.call(ABI.EVENT, islandId, msg, `LOAD:${key}`);
      if (patch.byteLength) applyPatch(patch, `load:${key}`);
    },
    sendSse(key, tag, id, name, data, retry = 0) {
      const iw = new Writer(64).u8(tag);
      if (tag === 1) iw.str(id).str(name).str(data);
      else if (tag === 2) iw.u32(retry);
      const inner = iw.done();
      const msg = new Writer(16 + key.length + inner.byteLength).u8(4).str(key).bytes(inner).done();
      const patch = rt.call(ABI.EVENT, islandId, msg, `SSE:${key}`);
      if (patch.byteLength) applyPatch(patch, `sse:${name || tag}`);
    },
    sendTimer(key) {
      const msg = new Writer(16 + key.length).u8(5).str(key).done();
      const patch = rt.call(ABI.EVENT, islandId, msg, `TIMER:${key}`);
      if (patch.byteLength) applyPatch(patch, `timer:${key}`);
    },
    sendRoute(path) {
      const msg = new Writer(16 + path.length).u8(6).str(path).done();
      const patch = rt.call(ABI.EVENT, islandId, msg, "ROUTE");
      if (patch.byteLength) applyPatch(patch, "route");
    },
    sendShortcut(id, e) {
      const pl = encodeKeyPayload(e);
      const msg = new Writer(16 + id.length + pl.byteLength).u8(8).str(id).bytes(pl).done();
      const patch = rt.call(ABI.EVENT, islandId, msg, `SHORTCUT:${id}`);
      if (patch.byteLength) applyPatch(patch, `shortcut:${id}`);
    },
  };

  const motion = createMotion(host);
  const net = createNet(host, emitTrace);

  function applyPatch(bytes, reason, quiet = false) {
    if (bytes.byteLength < 16) return { ok: true, adopted: 0, created: 0, ops: 0 };
    const r = new Reader(bytes);
    const magic = r.u32();
    const ver = r.u32();
    if (magic !== MAGIC || ver !== 4) throw new Error(`bad BWOP header (${magic.toString(16)} v${ver})`);
    epoch = r.u32();
    const count = r.u32();
    const aims = [];
    const postCmds = [];
    let needFrame = null;
    let needCommit = false;
    let adopted = 0;
    let created = 0;
    let mismatch = false;
    let restoreMeta = null;
    const curGen = gen;

    for (let i = 0; i < count; i++) {
      const op = r.u8();
      switch (op) {
        case 1: { // CREATE_EL
          const h = r.u32(), tag = r.str(), keyId = r.u64();
          const el = document.createElement(tag);
          trackNode(h, el);
          setKey(el, keyId);
          created++;
          break;
        }
        case 2: { // CREATE_TEXT
          const h = r.u32(), text = r.str();
          trackNode(h, document.createTextNode(text));
          created++;
          break;
        }
        case 3: { // CREATE_HTML
          const h = r.u32(), html = r.str();
          const span = document.createElement("span");
          span.innerHTML = html;
          trackNode(h, span);
          created++;
          break;
        }
        case 4: { // APPEND
          const p = nodes.get(r.u32()), c = nodes.get(r.u32());
          if (p && c) p.appendChild(c);
          break;
        }
        case 5: { // INSERT_BEFORE
          const p = nodes.get(r.u32()), c = nodes.get(r.u32()), b = nodes.get(r.u32());
          if (p && c) p.insertBefore(c, b || null);
          break;
        }
        case 6: { // REMOVE
          const h = r.u32();
          const el = nodes.get(h);
          if (el) {
            el.parentNode?.removeChild(el);
            dropSubtree(el);
          } else {
            clearListeners(h);
            nodes.delete(h);
          }
          break;
        }
        case 7: { // SET_TEXT
          const el = nodes.get(r.u32()), text = r.str();
          if (el && el.nodeValue !== text) el.nodeValue = text;
          break;
        }
        case 8: { // SET_ATTR
          const el = nodes.get(r.u32()), name = r.str(), val = r.str();
          if (el) el.setAttribute(name, val);
          break;
        }
        case 9: { // DEL_ATTR
          const el = nodes.get(r.u32()), name = r.str();
          if (el) el.removeAttribute(name);
          break;
        }
        case 10: { // SET_PROP_STR
          const el = nodes.get(r.u32()), name = r.str(), val = r.str();
          if (el && !(name === "value" && el._bwComposing) && el[name] !== val) el[name] = val;
          break;
        }
        case 11: { // SET_PROP_BOOL
          const el = nodes.get(r.u32()), name = r.str(), val = r.u8() === 1;
          if (el && el[name] !== val) el[name] = val;
          break;
        }
        case 12: { // SET_HANDLERS
          const h = r.u32(), n = r.u16();
          const specs = [];
          for (let j = 0; j < n; j++) specs.push({ evCode: r.u8(), flags: r.u8(), id: r.u64() });
          bindHandlers(h, specs);
          break;
        }
        case 13: { // ADOPT_EL
          const h = r.u32(), p = nodes.get(r.u32()), ci = r.u32(), tag = r.str(), keyId = r.u64();
          const el = p?.childNodes?.[ci];
          if (el && el.nodeType === 1 && el.tagName.toLowerCase() === tag.toLowerCase()) {
            trackNode(h, el);
            setKey(el, keyId);
            adopted++;
          } else {
            mismatch = true;
          }
          break;
        }
        case 14: { // ADOPT_TEXT
          const h = r.u32(), p = nodes.get(r.u32()), ci = r.u32(), text = r.str();
          let el = p?.childNodes?.[ci];
          if (!el && text === "" && p) {
            // Empty text node inside an element (e.g. unchecked checkmark span): create lazily only if missing.
            el = document.createTextNode("");
            p.appendChild(el);
            trackNode(h, el);
            adopted++;
          } else if (el && el.nodeType === 3) {
            trackNode(h, el);
            adopted++;
          } else {
            mismatch = true;
          }
          break;
        }
        case 15: { // SET_STYLE
          const el = nodes.get(r.u32()), prop = r.str(), val = r.str();
          if (el?.style) {
            const cur = el.style.getPropertyValue(prop);
            if (val === "") {
              if (cur !== "") el.style.removeProperty(prop);
            } else if (cur !== val) {
              el.style.setProperty(prop, val);
            }
          }
          break;
        }
        case 16: { // MEASURE_AIM
          aims.push({ springId: r.u64(), targetKey: r.u64(), containerKey: r.u64(), edge: r.u8() });
          break;
        }
        case 17: { // NEED_FRAME
          needFrame = r.u8() === 1;
          break;
        }
        case 18: { // CMD_FETCH
          const kind = r.u8(), key = r.str(), method = r.str(), url = r.str(), ct = r.str(), body = r.bytes().slice();
          const nh = r.u16(), hdrs = [];
          for (let j = 0; j < nh; j++) hdrs.push([r.str(), r.str()]);
          postCmds.push(() => net.runFetch(kind, key, method, url, ct, body, hdrs, curGen));
          break;
        }
        case 19: { const key = r.str(); postCmds.push(() => net.abortFetch(key)); break; }
        case 20: {
          const key = r.str(), url = r.str(), n = r.u16(), events = [];
          for (let j = 0; j < n; j++) events.push(r.str());
          postCmds.push(() => net.openSse(key, url, events, curGen));
          break;
        }
        case 21: { const key = r.str(); postCmds.push(() => net.closeSse(key)); break; }
        case 22: { const key = r.str(), ms = r.u32(); postCmds.push(() => net.setTimer(key, ms, curGen)); break; }
        case 23: { const key = r.str(); postCmds.push(() => net.cancelTimer(key)); break; }
        case 24: { const keyId = r.u64(); postCmds.push(() => keys.get(keyId)?.focus?.()); break; }
        case 25: { const url = r.str(), rep = r.u8() === 1; postCmds.push(() => net.navigate(url, rep)); break; }
        case 26: { const on = r.u8() === 1; postCmds.push(() => net.setRouteSub(on)); break; }
        case 27: { // CLEAR_ROOT
          for (const h of [...listeners.keys()]) clearListeners(h);
          nodes.clear();
          keys.clear();
          nodes.set(0, root);
          root.textContent = "";
          break;
        }
        case 28: { // META_RESTORE
          restoreMeta = { status: r.u8(), note: r.str() };
          break;
        }
        case 29: { // SET_COLLAPSE
          const el = nodes.get(r.u32()), p = r.f32();
          if (el?.style) {
            if (p >= 0.999) {
              if (el.style.height !== "") el.style.removeProperty("height");
              if (el.style.overflow !== "") el.style.removeProperty("overflow");
            } else {
              const inner = el.firstElementChild;
              const full = inner ? inner.offsetHeight : el.scrollHeight;
              const nextH = `${Math.max(0, full * p).toFixed(2)}px`;
              if (el.style.overflow !== "hidden") el.style.overflow = "hidden";
              if (el.style.height !== nextH) el.style.height = nextH;
            }
          }
          break;
        }
        case 30: { // NEED_COMMIT
          needCommit = true;
          break;
        }
        case 31: { // CMD_SHORTCUTS
          const n = r.u16(), list = [];
          for (let j = 0; j < n; j++) list.push({ id: r.str(), key: r.str(), flags: r.u8() });
          postCmds.push(() => net.setShortcuts(list, curGen));
          break;
        }
        default:
          throw new Error(`unknown BWOP opcode ${op}`);
      }
    }

    if (mismatch) return { ok: false, adopted, created, ops: count, restoreMeta };
    if (aims.length) motion.measure(aims);
    else if (!quiet && reason !== "layout" && reason !== "frame") motion.clearAims();
    if (needFrame !== null) motion.setNeedFrame(needFrame);
    for (const fn of postCmds) fn();
    if (needCommit && curGen === gen) {
      const cp = rt.call(ABI.COMMIT, islandId, new Uint8Array(0), "COMMIT:exit");
      if (cp.byteLength) applyPatch(cp, "exit-unmount", true);
    }
    if (!quiet) {
      emitTrace("bwop", { reason, ops: count, bytes: bytes.byteLength, adopted, created, epoch });
    }
    return { ok: true, adopted, created, ops: count, restoreMeta };
  }

  // Open + adopt SSR HTML (falling back to clean remount on mismatch).
  const openIn = new Writer(32 + propBytes.byteLength).str(partName).u8(reduced).bytes(propBytes).done();
  rt.call(ABI.OPEN, islandId, openIn, "OPEN");
  const hasSsr = root.childNodes.length > 0;
  let bootRes;
  if (hasSsr) {
    const adoptPatch = rt.call(ABI.ADOPT, islandId, new Uint8Array(0), "ADOPT");
    bootRes = applyPatch(adoptPatch, "adopt");
    if (!bootRes.ok) {
      console.warn("blood-web: SSR mismatch; remounting island", partName);
      const remount = rt.call(ABI.COMMIT, islandId, new Uint8Array([1]), "COMMIT:remount");
      bootRes = applyPatch(remount, "remount");
    }
  } else {
    const mountPatch = rt.call(ABI.COMMIT, islandId, new Uint8Array(0), "COMMIT:mount");
    bootRes = applyPatch(mountPatch, "mount");
  }
  root.setAttribute("data-bw-hydrated", "1");
  emitTrace("hydrated", {
    part: partName, adopted: bootRes.adopted, created: bootRes.created, wasmBytes: rt.wasmBytes,
  });

  // Atomic, rollback-safe WASM HMR swap: SNAPSHOT -> new instance -> RESTORE -> COMMIT.
  async function swap(url, meta = {}) {
    const t0 = performance.now();
    const nextRt = await loadWasmInstance(url, { noStore: true });
    const instMs = Math.round(performance.now() - t0);

    // Capture focus, caret, and scroll before patching.
    const active = document.activeElement;
    const focusKey = active && root.contains(active) ? (nodeKeys.get(active) || 0n) : 0n;
    const selStart = focusKey && typeof active.selectionStart === "number" ? active.selectionStart : null;
    const selEnd = focusKey && typeof active.selectionEnd === "number" ? active.selectionEnd : null;
    const scrollX = window.scrollX, scrollY = window.scrollY;

    const snap = rt.call(ABI.SNAPSHOT, islandId, new Uint8Array(0), "SNAPSHOT");
    const restoreIn = new Writer(32 + propBytes.byteLength + snap.byteLength)
      .str(partName).u8(reduced).bytes(propBytes).bytes(snap).done();

    let restoreOut, commitPatch;
    try {
      restoreOut = nextRt.call(ABI.RESTORE, islandId, restoreIn, "RESTORE");
      commitPatch = nextRt.call(ABI.COMMIT, islandId, new Uint8Array(0), "COMMIT:hmr");
    } catch (err) {
      // Rollback: keep old instance alive!
      try { nextRt.call(ABI.CLOSE, islandId, new Uint8Array(0), "CLOSE"); } catch {}
      throw err;
    }

    const rr = new Reader(restoreOut);
    const status = restoreOut.byteLength ? rr.u8() : 2;
    const note = restoreOut.byteLength > 1 ? rr.str() : "restored";

    // Commit swap: bump generation, stop old effects, close old instance, apply in-place diff.
    const oldRt = rt;
    gen += 1;
    motion.stop();
    net.stopAll();
    rt = nextRt;
    try { oldRt.call(ABI.CLOSE, islandId, new Uint8Array(0), "CLOSE"); } catch {}

    const res = applyPatch(commitPatch, "hmr-swap");
    if (focusKey) {
      const target = keys.get(focusKey);
      if (target && typeof target.focus === "function") {
        target.focus({ preventScroll: true });
        if (selStart !== null && typeof target.setSelectionRange === "function") {
          try { target.setSelectionRange(selStart, selEnd ?? selStart); } catch {}
        }
      }
    }
    window.scrollTo(scrollX, scrollY);

    const swapMs = Math.round(performance.now() - t0);
    return {
      status, note, snapBytes: snap.byteLength, patchBytes: commitPatch.byteLength,
      ops: res.ops, created: res.created, instMs, swapMs, buildMs: meta.elapsed_ms ?? 0,
    };
  }

  function refreshLoads() {
    const patch = rt.call(ABI.EVENT, islandId, new Uint8Array([7]), "REFRESH_ALL");
    if (patch.byteLength) applyPatch(patch, "refresh-all");
  }

  function unmount() {
    gen += 1;
    motion.stop();
    net.stopAll();
    for (const h of [...listeners.keys()]) clearListeners(h);
    nodes.clear();
    keys.clear();
    try { rt.call(ABI.CLOSE, islandId, new Uint8Array(0), "CLOSE"); } catch {}
    root.removeAttribute("data-bw-hydrated");
  }

  return { partName, root, swap, refreshLoads, unmount };
}