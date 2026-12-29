// Fast zero-dependency unit tests for the blood-web v4 JS runtime (blood-net.js, blood-core.js).
import assert from "node:assert/strict";
import { createNet } from "./blood-net.js";
import { emitTrace, isTracing, loadWasmInstance, mountIsland } from "./blood-core.js";

// 1. emitTrace is gated behind window.__bwTrace and skips lazy payload factories when off.
{
  const events = [];
  globalThis.window = {
    __bwTrace: false,
    dispatchEvent(ev) { events.push(ev); },
    addEventListener() {},
    removeEventListener() {},
  };
  let called = 0;
  assert.equal(isTracing(), false);
  emitTrace("sse", () => { called++; return { name: "delta" }; });
  assert.equal(called, 0);
  assert.equal(events.length, 0);

  globalThis.window.__bwTrace = true;
  assert.equal(isTracing(), true);
  emitTrace("sse", () => { called++; return { name: "delta" }; });
  assert.equal(called, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].detail.kind, "sse");
  assert.equal(events[0].detail.name, "delta");
}

// 2. loadWasmInstance omits cache: "no-store" by default and passes it when opts.noStore is true.
{
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return { ok: false, status: 404 };
  };
  await assert.rejects(() => loadWasmInstance("/a.wasm"), /HTTP 404/);
  await assert.rejects(() => loadWasmInstance("/b.wasm", { noStore: true }), /HTTP 404/);
  assert.equal(seen[0].init, undefined);
  assert.deepEqual(seen[1].init, { cache: "no-store" });
}

// 3. blood-net: concurrent POSTs sharing a key do NOT abort each other; GETs are latest-wins.
{
  const calls = [];
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    const entry = { url, method: init.method, headers: init.headers, aborted: false, resolve };
    init.signal.addEventListener("abort", () => {
      entry.aborted = true;
      const err = new Error("aborted");
      err.name = "AbortError";
      reject(err);
    });
    calls.push(entry);
  });
  const replies = [];
  const net = createNet({
    isCurrentGen: () => true,
    sendFetch: (key, ok, status) => replies.push({ key, ok, status }),
    sendLoad: (key, ok, status) => replies.push({ key, ok, status }),
    sendSse() {},
    sendTimer() {},
    sendRoute() {},
  }, () => {});

  const p1 = net.runFetch(0, "create", "POST", "/api/todos", "", new Uint8Array(0), [["Content-Type", "application/json"], ["X-Req", "1"]], 1);
  const p2 = net.runFetch(0, "create", "POST", "/api/todos", "application/json", new Uint8Array([2]), [], 1);
  assert.equal(calls[0].aborted, false);
  assert.equal(calls[1].aborted, false);
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.equal(calls[0].headers["X-Req"], "1");
  calls[0].resolve({ status: 201, arrayBuffer: async () => new ArrayBuffer(0) });
  calls[1].resolve({ status: 201, arrayBuffer: async () => new ArrayBuffer(0) });
  await Promise.all([p1, p2]);
  assert.equal(replies.length, 2);

  const g1 = net.runFetch(1, "meta", "GET", "/api/meta", "", new Uint8Array(0), [], 1);
  const g2 = net.runFetch(1, "meta", "GET", "/api/meta", "", new Uint8Array(0), [], 1);
  assert.equal(calls[2].aborted, true);
  assert.equal(calls[3].aborted, false);
  calls[3].resolve({ status: 200, arrayBuffer: async () => new ArrayBuffer(0) });
  await Promise.all([g1, g2]);
  assert.equal(replies.length, 3);
}

// 4. blood-net: openSse subscribes only to requested event names (defaulting to ["message"]).
{
  const sources = [];
  globalThis.EventSource = class {
    constructor(url) { this.url = url; this.listeners = new Map(); sources.push(this); }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    close() { this.closed = true; }
  };
  const got = [];
  const net = createNet({
    isCurrentGen: () => true,
    sendSse: (key, tag, id, name, data) => got.push({ key, tag, id, name, data }),
  }, () => {});

  net.openSse("s1", "/e1", [], 1);
  assert.deepEqual([...sources[0].listeners.keys()].sort(), ["error", "message", "open"]);

  net.openSse("s2", "/e2", ["delta", "done", "delta"], 1);
  assert.deepEqual([...sources[1].listeners.keys()].sort(), ["delta", "done", "error", "open"]);
  assert.equal(sources[1].listeners.has("todo"), false);
  sources[1].listeners.get("delta")({ lastEventId: "7", data: "hi" });
  assert.deepEqual(got, [{ key: "s2", tag: 1, id: "7", name: "delta", data: "hi" }]);
  net.stopAll();
  assert.equal(sources[0].closed, true);
  assert.equal(sources[1].closed, true);
}

// 5. blood-net: setShortcuts filters synchronously, respects prevent/ignore_inputs/repeat/keyup/IME, and cleans up.
{
  const winListeners = new Map();
  globalThis.window = {
    __bwTrace: false,
    dispatchEvent() {},
    addEventListener(name, fn) { winListeners.set(name, fn); },
    removeEventListener(name, fn) { if (winListeners.get(name) === fn) winListeners.delete(name); },
  };
  const fired = [];
  const net = createNet({
    isCurrentGen: (g) => g === 1,
    sendShortcut: (id, e) => fired.push({ id, key: e.key }),
  }, () => {});

  // "/" -> prevent (16) | ignore_inputs (32) = 48
  // "k" -> meta (8) | prevent (16) = 24 (allowed inside inputs)
  // "Escape" -> keyup (128) = 128 (no prevent, allowed inside inputs)
  net.setShortcuts([
    { id: "find", key: "/", flags: 48 },
    { id: "pal", key: "k", flags: 24 },
    { id: "esc", key: "Escape", flags: 128 },
  ], 1);
  assert.equal(winListeners.has("keydown"), true);
  assert.equal(winListeners.has("keyup"), true);

  const mkEv = (over) => {
    let prevented = false;
    return {
      key: "", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
      repeat: false, isComposing: false, keyCode: 0,
      target: { nodeType: 1, tagName: "DIV", isContentEditable: false },
      preventDefault() { prevented = true; },
      get prevented() { return prevented; },
      ...over,
    };
  };

  // Ignored while typing in INPUT
  const eIn = mkEv({ key: "/", target: { nodeType: 1, tagName: "INPUT" } });
  winListeners.get("keydown")(eIn);
  assert.equal(eIn.prevented, false);
  assert.equal(fired.length, 0);

  // Ignored during IME composition (isComposing or keyCode 229)
  winListeners.get("keydown")(mkEv({ key: "/", isComposing: true }));
  winListeners.get("keydown")(mkEv({ key: "/", keyCode: 229 }));
  assert.equal(fired.length, 0);

  // Ignored on repeat when repeat flag is off
  winListeners.get("keydown")(mkEv({ key: "/", repeat: true }));
  assert.equal(fired.length, 0);

  // Fires and calls preventDefault synchronously outside inputs
  const eOk = mkEv({ key: "/" });
  winListeners.get("keydown")(eOk);
  assert.equal(eOk.prevented, true);
  assert.deepEqual(fired, [{ id: "find", key: "/" }]);

  // Cmd+K fires even inside INPUT, case-insensitive
  const ePal = mkEv({ key: "K", metaKey: true, target: { nodeType: 1, tagName: "INPUT" } });
  winListeners.get("keydown")(ePal);
  assert.equal(ePal.prevented, true);
  assert.equal(fired.length, 2);

  // keyup shortcut fires on keyup without preventDefault
  const eEsc = mkEv({ key: "Escape" });
  winListeners.get("keyup")(eEsc);
  assert.equal(eEsc.prevented, false);
  assert.equal(fired.length, 3);

  // stopAll removes both listeners
  net.stopAll();
  assert.equal(winListeners.size, 0);
}

// 6. blood-core: delegated events (single/multi, stop/prevent, compositionend) and dropSubtree cleanup.
{
  const te = new TextEncoder();
  class FakeEl {
    constructor(tag, type = 1) {
      this.tagName = tag.toUpperCase();
      this.nodeType = type;
      this.className = "";
      this.childNodes = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.listeners = new Map();
      this.nodeValue = "";
      this.value = "";
    }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return i >= 0 ? (this.parentNode.childNodes[i + 1] || null) : null;
    }
    appendChild(c) { c.parentNode = this; this.childNodes.push(c); return c; }
    removeChild(c) {
      const i = this.childNodes.indexOf(c);
      if (i >= 0) this.childNodes.splice(i, 1);
      c.parentNode = null;
    }
    setAttribute(k, v) { this.attrs.set(k, v); }
    removeAttribute(k) { this.attrs.delete(k); }
    addEventListener(n, fn) { this.listeners.set(n, fn); }
    removeEventListener(n, fn) { if (this.listeners.get(n) === fn) this.listeners.delete(n); }
    set textContent(v) { this.childNodes = []; this.nodeValue = v; }
  }
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: (t) => new FakeEl(t, 1),
    createTextNode: (s) => { const n = new FakeEl("#text", 3); n.nodeValue = s; return n; },
  };
  function mkPatch(epoch, count, body) {
    const out = new Uint8Array(16 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x504f5742, true);
    dv.setUint32(4, 4, true);
    dv.setUint32(8, epoch, true);
    dv.setUint32(12, count, true);
    out.set(body, 16);
    return out;
  }
  const bytes = [];
  const u8 = (v) => bytes.push(v & 255);
  const u16 = (v) => { u8(v); u8(v >> 8); };
  const u32 = (v) => { u8(v); u8(v >> 8); u8(v >> 16); u8(v >> 24); };
  const u64 = (v) => { u32(v); u32(0); };
  const str = (s) => { const b = te.encode(s); u32(b.length); for (const x of b) u8(x); };
  // 1: div (h=1, click id=10), 2: button (h=2, click id=20, flags=3 prevent|stop), 3: input (h=3, input id=30)
  u8(1); u32(1); str("div"); u64(101);
  u8(8); u32(1); str("class"); str("box");
  u8(12); u32(1); u16(1); u8(1); u8(0); u64(10);
  u8(1); u32(2); str("button"); u64(0);
  u8(12); u32(2); u16(1); u8(1); u8(3); u64(20);
  u8(4); u32(1); u32(2);
  u8(1); u32(3); str("input"); u64(103);
  u8(12); u32(3); u16(1); u8(12); u8(0); u64(30);
  u8(4); u32(1); u32(3);
  u8(4); u32(0); u32(1);
  const mountPatch = mkPatch(1, 10, new Uint8Array(bytes));
  const rmPatch = mkPatch(2, 1, new Uint8Array([6, 1, 0, 0, 0]));

  const events = [];
  let nextReply = new Uint8Array(0);
  const rt = {
    wasmBytes: 0,
    call(op, _id, input) {
      if (op === 3) return mountPatch;
      if (op === 2) {
        const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
        events.push({ ev: input[5], hid: Number(dv.getBigUint64(6, true)) });
        const r = nextReply;
        nextReply = new Uint8Array(0);
        return r;
      }
      return new Uint8Array(0);
    },
  };
  try {
    const root = new FakeEl("div");
    const inst = mountIsland(root, rt, 1, "t");
    const div = root.childNodes[0];
    const btn = div.childNodes[0];
    const inp = div.childNodes[1];
    assert.equal(div.className, "box");
    // Only root holds listeners; children hold zero.
    assert.equal(btn.listeners.size, 0);
    assert.equal(inp.listeners.size, 0);

    // Click button with prevent|stop: does NOT bubble to div (id=10).
    let prev = false, stop = false;
    root.listeners.get("click")({ target: btn, preventDefault() { prev = true; }, stopPropagation() { stop = true; } });
    assert.equal(prev, true);
    assert.equal(stop, true);
    assert.deepEqual(events, [{ ev: 1, hid: 20 }]);

    // Delegated compositionend flushes input handler.
    inp.value = "日本";
    root.listeners.get("compositionstart")({ target: inp });
    assert.equal(inp._bwComposing, true);
    root.listeners.get("compositionend")({ target: inp });
    assert.equal(inp._bwComposing, false);
    assert.equal(events.length, 2);
    assert.deepEqual(events[1], { ev: 12, hid: 30 });

    // Remove div: clears descendant __bh handles (no stale dispatch).
    nextReply = rmPatch;
    root.listeners.get("click")({ target: div });
    assert.equal(div.__bh, undefined);
    assert.equal(btn.__bh, undefined);
    assert.equal(inp.__bh, undefined);
    const before = events.length;
    root.listeners.get("click")({ target: btn });
    assert.equal(events.length, before);

    inst.unmount();
    assert.equal(root.listeners.size, 0);
  } finally {
    globalThis.document = origDoc;
  }
}

console.log("ok: test-v4.mjs (6/6 groups passed)");
