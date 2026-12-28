// blood-webgpu.js — dependency-free BWGP v1 WebGPU command-buffer runner.
// Mirrors pkg/web/webgpu.blood. Registers window.__bw_caps.webgpu.

const MAGIC = 0x50475742; // "BWGP" LE
const OP_RESIZE = 1;
const OP_INVOKE = 2;
const OP_GET_PROP = 3;
const OP_SET_PROP = 4;
const OP_LISTEN = 5;
const OP_RELEASE = 6;
const OP_UNLISTEN = 7;

const td = new TextDecoder("utf-8");
const states = new WeakMap();

function targetFor(st, id) {
  if (id === 0) return st.device;
  if (id === 1) return st.queue || st.device?.queue;
  if (id === 2) return st.context;
  if (id === 3) return st.adapter;
  if (id === 4) return typeof navigator === "undefined" ? undefined : navigator.gpu;
  return st.objects.get(id);
}

function register(st, id, value) {
  // Result ID 0 always means discard; it never replaces the well-known device.
  if (id === 0 || value === undefined || value === null) return;
  if (id === 1 && value && typeof value === "object") st.queue = value;
  if (id === 3 && value && typeof value === "object") st.adapter = value;
  st.objects.set(id, value);
}

function decode(st, text) {
  return JSON.parse(text, (_key, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    if (Object.hasOwn(value, "$ref")) {
      const target = targetFor(st, value.$ref);
      if (target === undefined || target === null) {
        throw new Error(`blood-webgpu: unknown object ${value.$ref}`);
      }
      return target;
    }
    if (Object.hasOwn(value, "$bytes")) return Uint8Array.from(value.$bytes);
    if (Object.hasOwn(value, "$f32")) return Float32Array.from(value.$f32);
    if (Object.hasOwn(value, "$i32")) return Int32Array.from(value.$i32);
    if (Object.hasOwn(value, "$u32")) return Uint32Array.from(value.$u32);
    if (Object.hasOwn(value, "$bigint")) {
      const values = value.$bigint;
      return Array.isArray(values) ? BigInt64Array.from(values, (item) => BigInt(item)) : BigInt(values);
    }
    if (Object.hasOwn(value, "$event")) {
      return (event) => st.onContextEvent?.(event, st.defaultReqId);
    }
    return value;
  });
}

async function initialize(st) {
  const adapter = await navigator.gpu.requestAdapter();
  if (st.closed) return;
  if (!adapter) throw new Error("blood-webgpu: no WebGPU adapter");
  st.adapter = adapter;
  const device = await adapter.requestDevice();
  if (st.closed) {
    try { device.destroy?.(); } catch {}
    return;
  }
  st.device = device;
  st.queue = device.queue;
  st.format = navigator.gpu.getPreferredCanvasFormat();
  st.context.configure({ device, format: st.format, alphaMode: "opaque" });
  device.lost?.then(() => {
    if (!st.closed) st.onContextEvent?.(true, st.deviceLostReqId ?? st.defaultReqId);
  });
}

function createState(canvas, onContextEvent, defaultReqId) {
  if (typeof navigator === "undefined" || !navigator.gpu) return null;
  const context = canvas.getContext("webgpu");
  if (!context) return null;
  const st = {
    canvas,
    context,
    onContextEvent,
    defaultReqId,
    deviceLostReqId: undefined,
    closed: false,
    adapter: null,
    device: null,
    queue: null,
    format: null,
    objects: new Map(),
    listeners: [],
    queueFrames: [],
    scheduled: false,
    draining: false,
    ready: null,
  };
  st.ready = initialize(st);
  states.set(canvas, st);
  return st;
}

function schedule(st) {
  if (st.closed || st.scheduled) return;
  st.scheduled = true;
  st.ready.then(() => {
    st.scheduled = false;
    if (!st.closed) drain(st);
  }).catch((err) => {
    st.scheduled = false;
    st.queueFrames.length = 0;
    if (st.closed) return;
    if (st.canvas.dataset) st.canvas.dataset.bwWebGpu = "unavailable";
    console.error("blood-webgpu: initialization failed", err);
  });
}

async function drain(st) {
  if (st.closed || st.draining || !st.device) return;
  st.draining = true;
  try {
    while (!st.closed && st.queueFrames.length > 0) {
      const bytes = st.queueFrames.shift();
      try {
        await applyFrame(st, bytes);
      } catch (err) {
        if (!st.closed) console.error("blood-webgpu: invalid frame", err);
      }
    }
  } finally {
    st.draining = false;
  }
}

async function invoke(st, object, resultId, method, argsJson) {
  const target = targetFor(st, object);
  if (!target || typeof target[method] !== "function") {
    throw new Error(`blood-webgpu: ${method} is not available on object ${object}`);
  }
  const args = decode(st, argsJson);
  if (!Array.isArray(args)) throw new Error("blood-webgpu: invoke arguments must be an array");
  const pending = target[method](...args);
  const result = pending && typeof pending.then === "function" ? await pending : pending;
  if (!st.closed) register(st, resultId, result);
}

function validateFrame(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 16 || dv.getUint32(0, true) !== MAGIC) {
    throw new Error("blood-webgpu: bad BWGP header");
  }
  const ver = dv.getUint16(4, true);
  if (ver !== 1) throw new Error("blood-webgpu: unsupported BWGP v" + ver);
  const opsLen = dv.getUint32(8, true);
  const dataLen = dv.getUint32(12, true);
  const opsEnd = 16 + opsLen;
  if (opsEnd > bytes.byteLength || dataLen > bytes.byteLength - opsEnd) {
    throw new Error("blood-webgpu: truncated frame");
  }
  let p = 16;
  const u = () => {
    let value = 0, shift = 0, byte;
    do {
      if (p >= opsEnd || shift > 28) throw new Error("blood-webgpu: invalid LEB128 operand");
      byte = bytes[p++];
      value += (byte & 127) * (2 ** shift);
      shift += 7;
    } while (byte & 128);
    return value >>> 0;
  };
  const f = () => {
    if (p + 4 > opsEnd) throw new Error("blood-webgpu: truncated f32");
    p += 4;
  };
  const strRef = () => {
    const off = u(), len = u();
    if (off + len > dataLen) throw new Error("blood-webgpu: truncated string");
  };
  while (p < opsEnd) {
    const op = bytes[p++];
    if (op === OP_RESIZE) {
      f(); f(); f();
    } else if (op === OP_INVOKE) {
      u(); u(); strRef(); strRef();
    } else if (op === OP_GET_PROP) {
      u(); u(); strRef();
    } else if (op === OP_SET_PROP) {
      u(); strRef(); strRef();
    } else if (op === OP_LISTEN) {
      u(); strRef(); u();
    } else if (op === OP_RELEASE) {
      u();
    } else if (op === OP_UNLISTEN) {
      u(); strRef();
    } else {
      throw new Error("blood-webgpu: unknown BWGP op " + op);
    }
  }
}

async function applyFrame(st, bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 16 || dv.getUint32(0, true) !== MAGIC) {
    throw new Error("blood-webgpu: bad BWGP header");
  }
  const ver = dv.getUint16(4, true);
  if (ver !== 1) throw new Error("blood-webgpu: unsupported BWGP v" + ver);
  const opsLen = dv.getUint32(8, true);
  const dataLen = dv.getUint32(12, true);
  const opsEnd = 16 + opsLen;
  if (opsEnd > bytes.byteLength || dataLen > bytes.byteLength - opsEnd) {
    throw new Error("blood-webgpu: truncated frame");
  }
  const data = bytes.subarray(opsEnd, opsEnd + dataLen);
  const str = (off, len) => {
    if (off + len > data.byteLength) throw new Error("blood-webgpu: truncated string");
    return len === 0 ? "" : td.decode(data.subarray(off, off + len));
  };

  let p = 16;
  const u = () => {
    let value = 0, shift = 0, byte;
    do {
      if (p >= opsEnd || shift > 28) throw new Error("blood-webgpu: invalid LEB128 operand");
      byte = bytes[p++];
      value += (byte & 127) * (2 ** shift);
      shift += 7;
    } while (byte & 128);
    return value >>> 0;
  };
  const f = () => {
    if (p + 4 > opsEnd) throw new Error("blood-webgpu: truncated f32");
    const value = dv.getFloat32(p, true);
    p += 4;
    return value;
  };
  const strRef = () => {
    const off = u(), len = u();
    return str(off, len);
  };

  while (p < opsEnd) {
    if (st.closed) return;
    const op = bytes[p++];
    if (op === OP_RESIZE) {
      const cssW = f(), cssH = f(), dpr = f();
      const w = Math.max(1, Math.round(cssW * dpr));
      const h = Math.max(1, Math.round(cssH * dpr));
      const resized = st.canvas.width !== w || st.canvas.height !== h;
      if (st.canvas.width !== w) st.canvas.width = w;
      if (st.canvas.height !== h) st.canvas.height = h;
      if (st.device && resized) st.context.configure({ device: st.device, format: st.format, alphaMode: "opaque" });
    } else if (op === OP_INVOKE) {
      const object = u(), resultId = u(), method = strRef(), args = strRef();
      await invoke(st, object, resultId, method, args);
    } else if (op === OP_GET_PROP) {
      const object = u(), resultId = u(), property = strRef();
      const target = targetFor(st, object);
      if (target === undefined || target === null) throw new Error(`blood-webgpu: unknown object ${object}`);
      register(st, resultId, target[property]);
    } else if (op === OP_SET_PROP) {
      const object = u(), property = strRef(), value = strRef();
      const target = targetFor(st, object);
      if (target === undefined || target === null) throw new Error(`blood-webgpu: unknown object ${object}`);
      target[property] = decode(st, value);
    } else if (op === OP_LISTEN) {
      const object = u(), event = strRef(), reqId = u();
      const target = targetFor(st, object);
      if (target === st.device && event === "deviceLost") st.deviceLostReqId = reqId;
      if (!target || typeof target.addEventListener !== "function") {
        // GPUDevice.lost is a promise rather than an EventTarget in WebGPU.
        if (target !== st.device || event !== "deviceLost") {
          throw new Error(`blood-webgpu: ${event} listener is not available on object ${object}`);
        }
      } else {
        const listener = (ev) => st.onContextEvent?.(ev, reqId);
        target.addEventListener(event, listener);
        st.listeners.push({ target, event, listener });
      }
    } else if (op === OP_RELEASE) {
      st.objects.delete(u());
    } else if (op === OP_UNLISTEN) {
      const object = u(), event = strRef();
      const target = targetFor(st, object);
      if (target === undefined || target === null) throw new Error(`blood-webgpu: unknown object ${object}`);
      if (target === st.device && event === "deviceLost") st.deviceLostReqId = undefined;
      const kept = [];
      for (const entry of st.listeners) {
        if (entry.target === target && entry.event === event) {
          target.removeEventListener?.(entry.event, entry.listener);
        } else {
          kept.push(entry);
        }
      }
      st.listeners = kept;
    } else {
      throw new Error("blood-webgpu: unknown BWGP op " + op);
    }
  }
}

export function cleanupWebGpu(canvas) {
  const st = states.get(canvas);
  if (!st) return;
  st.closed = true;
  states.delete(canvas);
  st.queueFrames.length = 0;
  for (const entry of st.listeners) {
    try { entry.target.removeEventListener?.(entry.event, entry.listener); } catch {}
  }
  st.listeners.length = 0;
  st.objects.clear();
  st.onContextEvent = undefined;
  try { st.context.unconfigure?.(); } catch {}
  try { st.device?.destroy?.(); } catch {}
}

export function applyWebGpu(canvas, bytes, onContextEvent, defaultReqId) {
  if (!canvas || !bytes) return 0;
  validateFrame(bytes);
  let st = states.get(canvas);
  if (st) st.onContextEvent = onContextEvent;
  else {
    st = createState(canvas, onContextEvent, defaultReqId);
    if (!st) {
      if (canvas.dataset) canvas.dataset.bwWebGpu = "none";
      return 0;
    }
  }
  // Wasm reuses its output buffer after the call returns, so queue an owned copy.
  st.queueFrames.push(bytes.slice());
  schedule(st);
  return 0;
}

if (typeof window !== "undefined") {
  window.__bw_caps = window.__bw_caps || {};
  window.__bw_caps.webgpu = applyWebGpu;
  window.__bw_caps.webgpuCleanup = cleanupWebGpu;
}
