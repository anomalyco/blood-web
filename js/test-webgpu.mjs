// Exhaustive mock-API coverage test for the descriptor-driven BWGP bridge.
// Run with: bun js/test-webgpu.mjs
import { applyWebGpu, cleanupWebGpu } from "./blood-webgpu.js";

const calls = [];
const listeners = [];
const errors = [];
const originalError = console.error;
console.error = (...args) => errors.push(args.map((arg) => arg instanceof Error ? arg.message : String(arg)));

function resultFor(owner, method) {
  if (method === "requestAdapter") return adapter;
  if (method === "requestDevice") return device;
  if (method === "getPreferredCanvasFormat") return "bgra8unorm";
  if (method === "createBuffer") return buffer;
  if (method === "createTexture") return texture;
  if (method === "createSampler") return sampler;
  if (method === "createBindGroupLayout") return bindGroupLayout;
  if (method === "createPipelineLayout") return pipelineLayout;
  if (method === "createBindGroup") return bindGroup;
  if (method === "createShaderModule") return shaderModule;
  if (method === "createRenderPipeline" || method === "createRenderPipelineAsync") return renderPipeline;
  if (method === "createComputePipeline" || method === "createComputePipelineAsync") return computePipeline;
  if (method === "createCommandEncoder") return commandEncoder;
  if (method === "createQuerySet") return querySet;
  if (method === "createRenderBundleEncoder") return renderBundleEncoder;
  if (method === "beginRenderPass") return renderPass;
  if (method === "beginComputePass") return computePass;
  if (method === "finish") return owner === "renderBundleEncoder" ? renderBundle : commandBuffer;
  if (method === "getBindGroupLayout") return bindGroupLayout;
  if (method === "getCompilationInfo") return Promise.resolve({ messages: [] });
  if (method === "mapAsync" || method === "onSubmittedWorkDone" || method === "popErrorScope") {
    return Promise.resolve(method === "popErrorScope" ? null : undefined);
  }
  if (method === "getMappedRange") return new ArrayBuffer(16);
  if (method === "getCurrentTexture") return texture;
  if (method === "getConfiguration") return { device, format: "bgra8unorm", alphaMode: "opaque" };
  if (method === "createView") return textureView;
  return undefined;
}

function mock(owner, methods) {
  const object = {
    label: "",
    addEventListener(event, listener) {
      calls.push({ owner, method: "addEventListener", args: [event] });
      listeners.push({ owner, event, listener, active: true });
    },
    removeEventListener(event, listener) {
      calls.push({ owner, method: "removeEventListener", args: [event] });
      for (const entry of listeners) {
        if (entry.owner === owner && entry.event === event && entry.listener === listener) entry.active = false;
      }
    },
  };
  for (const method of methods) {
    object[method] = (...args) => {
      calls.push({ owner, method, args });
      return resultFor(owner, method);
    };
  }
  return object;
}

const buffer = mock("buffer", ["destroy", "mapAsync", "getMappedRange", "unmap"]);
const texture = mock("texture", ["createView", "destroy"]);
const sampler = mock("sampler", []);
const bindGroupLayout = mock("bindGroupLayout", []);
const pipelineLayout = mock("pipelineLayout", []);
const bindGroup = mock("bindGroup", []);
const shaderModule = mock("shaderModule", ["getCompilationInfo"]);
const renderPipeline = mock("renderPipeline", ["getBindGroupLayout"]);
const computePipeline = mock("computePipeline", ["getBindGroupLayout"]);
const querySet = mock("querySet", ["destroy"]);
const textureView = mock("textureView", []);
const commandBuffer = mock("commandBuffer", []);
const renderBundle = mock("renderBundle", []);
const renderPass = mock("renderPass", [
  "setPipeline", "setBindGroup", "setVertexBuffer", "setIndexBuffer", "setViewport",
  "setScissorRect", "setBlendConstant", "beginOcclusionQuery", "endOcclusionQuery",
  "draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect", "executeBundles",
  "pushDebugGroup", "popDebugGroup", "insertDebugMarker", "end",
]);
const computePass = mock("computePass", [
  "setPipeline", "setBindGroup", "dispatchWorkgroups", "dispatchWorkgroupsIndirect",
  "beginPipelineStatisticsQuery", "endPipelineStatisticsQuery",
  "pushDebugGroup", "popDebugGroup", "insertDebugMarker", "end",
]);
const renderBundleEncoder = mock("renderBundleEncoder", [
  "setPipeline", "setBindGroup", "setVertexBuffer", "setIndexBuffer", "setViewport",
  "setScissorRect", "setBlendConstant", "beginOcclusionQuery", "endOcclusionQuery",
  "draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect",
  "pushDebugGroup", "popDebugGroup", "insertDebugMarker", "end", "finish",
]);
const commandEncoder = mock("commandEncoder", [
  "beginRenderPass", "beginComputePass", "copyBufferToBuffer", "copyBufferToTexture",
  "copyTextureToBuffer", "copyTextureToTexture", "resolveQuerySet", "clearBuffer",
  "writeTimestamp", "finish",
]);
const queue = mock("queue", ["writeBuffer", "writeTexture", "submit", "onSubmittedWorkDone"]);
const device = mock("device", [
  "createBuffer", "createTexture", "createSampler", "createBindGroupLayout",
  "createPipelineLayout", "createBindGroup", "createShaderModule", "createRenderPipeline",
  "createComputePipeline", "createRenderPipelineAsync", "createComputePipelineAsync",
  "createCommandEncoder", "createQuerySet", "createRenderBundleEncoder",
  "pushErrorScope", "popErrorScope", "destroy",
]);
device.queue = queue;
let loseDevice;
device.lost = new Promise((resolve) => { loseDevice = resolve; });
const adapter = mock("adapter", ["requestDevice"]);
const gpu = mock("gpu", ["requestAdapter", "getPreferredCanvasFormat"]);
globalThis.navigator = { gpu };
globalThis.GPUBufferUsage = { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };

const context = mock("context", ["configure", "getCurrentTexture", "getConfiguration", "unconfigure"]);
const canvas = { width: 640, height: 360, dataset: {}, getContext: () => context };

const te = new TextEncoder();
function frame(ops) {
  const out = [], arena = [];
  const v = (n) => {
    do { const b = n & 127; n >>>= 7; out.push(n ? b | 128 : b); } while (n);
  };
  for (const [op, ...args] of ops) {
    out.push(op);
    for (const arg of args) {
      if (typeof arg === "number") v(arg);
      else {
        const raw = te.encode(arg);
        v(arena.length); v(raw.length); arena.push(...raw);
      }
    }
  }
  const bytes = new Uint8Array(16 + out.length + arena.length);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(0, 0x50475742, true);
  dv.setUint16(4, 1, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, arena.length, true);
  bytes.set(out, 16);
  bytes.set(arena, 16 + out.length);
  return bytes;
}

const invoke = (object, result, method, args = []) => [2, object, result, method, JSON.stringify(args)];
const get = (object, result, property) => [3, object, result, property];
const set = (object, property, value) => [4, object, property, JSON.stringify(value)];
const listen = (object, event, req = 1) => [5, object, event, req];
const release = (object) => [6, object];
const unlisten = (object, event) => [7, object, event];
const ref = (id) => ({ $ref: id });

const ops = [
  invoke(4, 40, "getPreferredCanvasFormat"),
  invoke(4, 41, "requestAdapter"),
  invoke(41, 42, "requestDevice", [{ requiredFeatures: [], requiredLimits: {} }]),
  invoke(0, 10, "createBuffer", [{ size: 16, usage: 72 }]),
  invoke(0, 11, "createTexture", [{ size: [1, 1, 1], format: "rgba8unorm", usage: 16 }]),
  invoke(0, 12, "createSampler", [{}]),
  invoke(0, 13, "createBindGroupLayout", [{ entries: [] }]),
  invoke(0, 14, "createPipelineLayout", [{ bindGroupLayouts: [ref(13)] }]),
  invoke(0, 15, "createShaderModule", [{ code: "@vertex fn vs() {}" }]),
  invoke(0, 16, "createRenderPipeline", [{ layout: "auto", vertex: { module: ref(15), entryPoint: "vs" } }]),
  invoke(0, 17, "createComputePipeline", [{ layout: "auto", compute: { module: ref(15), entryPoint: "cs" } }]),
  invoke(0, 61, "createRenderPipelineAsync", [{ layout: "auto" }]),
  invoke(0, 62, "createComputePipelineAsync", [{ layout: "auto" }]),
  invoke(0, 18, "createBindGroup", [{ layout: ref(13), entries: [] }]),
  invoke(0, 19, "createCommandEncoder", [{}]),
  invoke(0, 20, "createQuerySet", [{ type: "occlusion", count: 1 }]),
  invoke(0, 27, "createQuerySet", [{ type: "timestamp", count: 1 }]),
  invoke(0, 28, "createQuerySet", [{ type: "pipeline-statistics", count: 1 }]),
  invoke(0, 25, "createRenderBundleEncoder", [{ colorFormats: ["bgra8unorm"] }]),
  get(0, 1, "queue"),
  set(0, "label", "blood-api"),
  get(0, 43, "features"),
  get(0, 63, "limits"),
  get(0, 64, "lost"),
  invoke(0, 0, "pushErrorScope", ["validation"]),
  invoke(0, 65, "popErrorScope"),
  invoke(1, 44, "writeBuffer", [ref(10), 0, { $bytes: [1, 2, 3, 4] }, 0, 4]),
  invoke(1, 0, "writeBuffer", [ref(10), 0, { $f32: [1, 2] }]),
  invoke(1, 0, "writeBuffer", [ref(10), 0, { $i32: [-1, 2] }]),
  invoke(1, 0, "writeBuffer", [ref(10), 0, { $u32: [1, 2] }]),
  invoke(1, 0, "writeBuffer", [ref(10), 0, { $bigint: [1, 2] }]),
  invoke(1, 45, "writeTexture", [{ texture: ref(11) }, { $bytes: [1, 2, 3, 4] }, { offset: 0, bytesPerRow: 4, rowsPerImage: 1 }, { width: 1, height: 1, depthOrArrayLayers: 1 }]),
  invoke(1, 47, "onSubmittedWorkDone"),
  invoke(10, 48, "mapAsync", [1]),
  invoke(10, 49, "getMappedRange", [0, 4]),
  invoke(10, 0, "unmap"),
  get(10, 50, "size"),
  get(10, 51, "mapState"),
  set(10, "label", "buffer"),
  invoke(10, 0, "destroy"),
  invoke(11, 21, "createView", [{ dimension: "2d" }]),
  get(11, 52, "width"),
  get(11, 53, "height"),
  get(11, 54, "format"),
  get(11, 66, "depthOrArrayLayers"),
  get(11, 67, "mipLevelCount"),
  get(20, 68, "count"),
  get(20, 69, "type"),
  get(41, 70, "features"),
  get(41, 71, "limits"),
  invoke(11, 0, "destroy"),
  set(12, "label", "sampler"),
  invoke(15, 55, "getCompilationInfo"),
  invoke(16, 56, "getBindGroupLayout", [0]),
  invoke(17, 57, "getBindGroupLayout", [0]),
  invoke(19, 22, "beginRenderPass", [{ colorAttachments: [{ view: ref(21), loadOp: "clear", storeOp: "store" }], occlusionQuerySet: ref(20) }]),
  invoke(19, 23, "beginComputePass", [{}]),
  invoke(19, 0, "copyBufferToBuffer", [ref(10), 0, ref(10), 0, 4]),
  invoke(19, 0, "copyBufferToTexture", [{ buffer: ref(10), offset: 0, bytesPerRow: 4, rowsPerImage: 1 }, { texture: ref(11) }, { width: 1, height: 1, depthOrArrayLayers: 1 }]),
  invoke(19, 0, "copyTextureToBuffer", [{ texture: ref(11) }, { buffer: ref(10), offset: 0, bytesPerRow: 4, rowsPerImage: 1 }, { width: 1, height: 1, depthOrArrayLayers: 1 }]),
  invoke(19, 0, "copyTextureToTexture", [{ texture: ref(11) }, { texture: ref(11) }, { width: 1, height: 1, depthOrArrayLayers: 1 }]),
  invoke(19, 0, "resolveQuerySet", [ref(20), 0, 1, ref(10), 0, 0]),
  invoke(19, 0, "clearBuffer", [ref(10), 0, 4]),
  invoke(19, 0, "writeTimestamp", [ref(27), 0]),
  invoke(19, 24, "finish"),
  invoke(1, 46, "submit", [[ref(24)]]),
  invoke(22, 0, "setPipeline", [ref(16)]),
  invoke(22, 0, "setBindGroup", [0, ref(18), []]),
  invoke(22, 0, "setVertexBuffer", [0, ref(10), 0, 16]),
  invoke(22, 0, "setIndexBuffer", [ref(10), "uint32", 0, 16]),
  invoke(22, 0, "setViewport", [0, 0, 1, 1, 0, 1]),
  invoke(22, 0, "setScissorRect", [0, 0, 1, 1]),
  invoke(22, 0, "setBlendConstant", [{ r: 0.1, g: 0.2, b: 0.3, a: 1 }]),
  invoke(22, 0, "beginOcclusionQuery", [0]),
  invoke(22, 0, "endOcclusionQuery"),
  invoke(22, 0, "draw", [3, 1, 0, 0]),
  invoke(22, 0, "drawIndexed", [3, 1, 0, 0, 0]),
  invoke(22, 0, "drawIndirect", [ref(10), 0]),
  invoke(22, 0, "drawIndexedIndirect", [ref(10), 0]),
  invoke(22, 0, "pushDebugGroup", ["render"]),
  invoke(22, 0, "popDebugGroup"),
  invoke(22, 0, "insertDebugMarker", ["marker"]),
  invoke(22, 0, "end"),
  invoke(23, 0, "setPipeline", [ref(17)]),
  invoke(23, 0, "setBindGroup", [0, ref(18), []]),
  invoke(23, 0, "dispatchWorkgroups", [1, 1, 1]),
  invoke(23, 0, "dispatchWorkgroupsIndirect", [ref(10), 0]),
  invoke(23, 0, "beginPipelineStatisticsQuery", [ref(28)]),
  invoke(23, 0, "endPipelineStatisticsQuery"),
  invoke(23, 0, "pushDebugGroup", ["compute"]),
  invoke(23, 0, "popDebugGroup"),
  invoke(23, 0, "insertDebugMarker", ["marker"]),
  invoke(23, 0, "end"),
  invoke(25, 0, "setPipeline", [ref(16)]),
  invoke(25, 0, "setBindGroup", [0, ref(18), []]),
  invoke(25, 0, "setVertexBuffer", [0, ref(10), 0, 16]),
  invoke(25, 0, "setIndexBuffer", [ref(10), "uint32", 0, 16]),
  invoke(25, 0, "setViewport", [0, 0, 1, 1, 0, 1]),
  invoke(25, 0, "setScissorRect", [0, 0, 1, 1]),
  invoke(25, 0, "setBlendConstant", [{ r: 0.1, g: 0.2, b: 0.3, a: 1 }]),
  invoke(25, 0, "beginOcclusionQuery", [0]),
  invoke(25, 0, "endOcclusionQuery"),
  invoke(25, 0, "draw", [3, 1, 0, 0]),
  invoke(25, 0, "drawIndexed", [3, 1, 0, 0, 0]),
  invoke(25, 0, "drawIndirect", [ref(10), 0]),
  invoke(25, 0, "drawIndexedIndirect", [ref(10), 0]),
  invoke(25, 0, "pushDebugGroup", ["bundle"]),
  invoke(25, 0, "popDebugGroup"),
  invoke(25, 0, "insertDebugMarker", ["marker"]),
  invoke(25, 0, "end"),
  invoke(25, 26, "finish"),
  invoke(22, 0, "executeBundles", [[ref(26)]]),
  invoke(20, 0, "destroy"),
  invoke(2, 59, "getCurrentTexture"),
  invoke(2, 0, "configure", [{ device: ref(0), format: "bgra8unorm", alphaMode: "opaque" }]),
  invoke(2, 72, "getConfiguration"),
  invoke(2, 0, "unconfigure"),
  set(2, "oncontextlost", { $event: true }),
  listen(2, "contextlost", 41),
  listen(0, "deviceLost", 42),
  listen(2, "other", 43),
  unlisten(2, "other"),
  invoke(0, 0, "destroy"),
  get(10, 60, "label"),
  release(12),
];

const events = [];
applyWebGpu(canvas, frame(ops), (event, reqId) => events.push([event, reqId]), 7);
await new Promise((resolve) => setTimeout(resolve, 150));
for (const { owner, event, listener, active } of listeners) {
  if (active) listener({ type: event });
}

const expected = [
  ["device", "createBuffer"], ["device", "createTexture"], ["device", "createSampler"],
  ["device", "createBindGroupLayout"], ["device", "createPipelineLayout"],
  ["device", "createBindGroup"], ["device", "createShaderModule"],
  ["device", "createRenderPipeline"], ["device", "createComputePipeline"],
  ["device", "createCommandEncoder"], ["device", "createQuerySet"],
  ["device", "createRenderBundleEncoder"], ["device", "createRenderPipelineAsync"],
  ["device", "createComputePipelineAsync"], ["device", "pushErrorScope"],
  ["device", "popErrorScope"], ["device", "destroy"], ["queue", "writeBuffer"],
  ["queue", "writeTexture"], ["queue", "submit"], ["queue", "onSubmittedWorkDone"],
  ["buffer", "mapAsync"], ["buffer", "getMappedRange"], ["buffer", "unmap"],
  ["buffer", "destroy"], ["texture", "createView"], ["texture", "destroy"],
  ["shaderModule", "getCompilationInfo"], ["renderPipeline", "getBindGroupLayout"],
  ["computePipeline", "getBindGroupLayout"], ["commandEncoder", "beginRenderPass"],
  ["commandEncoder", "beginComputePass"], ["commandEncoder", "copyBufferToBuffer"],
  ["commandEncoder", "copyBufferToTexture"], ["commandEncoder", "copyTextureToBuffer"],
  ["commandEncoder", "copyTextureToTexture"], ["commandEncoder", "resolveQuerySet"],
  ["commandEncoder", "clearBuffer"], ["commandEncoder", "writeTimestamp"],
  ["commandEncoder", "finish"], ["renderPass", "setPipeline"],
  ["renderPass", "setBindGroup"], ["renderPass", "setVertexBuffer"],
  ["renderPass", "setIndexBuffer"], ["renderPass", "setViewport"],
  ["renderPass", "setScissorRect"], ["renderPass", "setBlendConstant"],
  ["renderPass", "beginOcclusionQuery"], ["renderPass", "endOcclusionQuery"],
  ["renderPass", "draw"], ["renderPass", "drawIndexed"], ["renderPass", "drawIndirect"],
  ["renderPass", "drawIndexedIndirect"], ["renderPass", "executeBundles"],
  ["renderPass", "pushDebugGroup"], ["renderPass", "popDebugGroup"],
  ["renderPass", "insertDebugMarker"], ["renderPass", "end"],
  ["computePass", "setPipeline"], ["computePass", "setBindGroup"],
  ["computePass", "dispatchWorkgroups"], ["computePass", "dispatchWorkgroupsIndirect"],
  ["computePass", "beginPipelineStatisticsQuery"], ["computePass", "endPipelineStatisticsQuery"],
  ["computePass", "pushDebugGroup"], ["computePass", "popDebugGroup"],
  ["computePass", "insertDebugMarker"], ["computePass", "end"],
  ["renderBundleEncoder", "finish"], ["querySet", "destroy"],
  ["context", "configure"], ["context", "getCurrentTexture"], ["context", "getConfiguration"],
  ["context", "unconfigure"], ["context", "removeEventListener"],
];
if (!calls.some((call) => call.args.some((arg) => arg instanceof Float32Array))) {
  throw new Error("Float32Array descriptor was not decoded");
}
if (!calls.some((call) => call.args.some((arg) => arg instanceof Int32Array))) {
  throw new Error("Int32Array descriptor was not decoded");
}
if (!calls.some((call) => call.args.some((arg) => arg instanceof Uint32Array))) {
  throw new Error("Uint32Array descriptor was not decoded");
}
if (!calls.some((call) => call.args.some((arg) => arg instanceof BigInt64Array && arg[0] === 1n && arg[1] === 2n))) {
  throw new Error("bigint descriptor was not decoded");
}
if (typeof context.oncontextlost !== "function") throw new Error("event descriptor was not decoded");
if (listeners.find((entry) => entry.owner === "context" && entry.event === "other").active) {
  throw new Error("unlisten did not remove the requested listener");
}
if (errors.length) console.log("bridge errors", JSON.stringify(errors));
for (const [owner, method] of expected) {
  if (!calls.some((call) => call.owner === owner && call.method === method)) {
    throw new Error(`missing WebGPU call: ${owner}.${method}`);
  }
}
if (errors.length) throw new Error(`bridge errors: ${JSON.stringify(errors)}`);
if (!events.length) throw new Error("event listeners did not fire");
if (!events.some(([, reqId]) => reqId === 41) || !events.some(([, reqId]) => reqId === 42)) {
  throw new Error("listener request IDs were not preserved");
}
events.length = 0;
loseDevice({ reason: "destroyed" });
await new Promise((resolve) => setTimeout(resolve, 0));
if (events.length !== 1 || events[0][1] !== 42) {
  throw new Error("device.lost did not preserve the listener request ID");
}

function expectFrameError(bytes, message) {
  try {
    applyWebGpu(canvas, bytes, () => {});
  } catch (err) {
    if (!String(err.message).includes(message)) throw err;
    return;
  }
  throw new Error(`expected malformed frame error: ${message}`);
}
expectFrameError(new Uint8Array(16), "bad BWGP header");
const truncated = new Uint8Array(16);
new DataView(truncated.buffer).setUint32(0, 0x50475742, true);
new DataView(truncated.buffer).setUint16(4, 1, true);
new DataView(truncated.buffer).setUint32(8, 1, true);
expectFrameError(truncated, "truncated frame");
const invalidLeb = new Uint8Array(18);
const invalidView = new DataView(invalidLeb.buffer);
invalidView.setUint32(0, 0x50475742, true);
invalidView.setUint16(4, 1, true);
invalidView.setUint32(8, 2, true);
invalidLeb[16] = 6;
invalidLeb[17] = 0x80;
expectFrameError(invalidLeb, "invalid LEB128");

cleanupWebGpu(canvas);
if (listeners.some((entry) => entry.active)) throw new Error("cleanup left an active listener");
console.error = originalError;
console.log(`mock WebGPU API coverage passed (${calls.length} calls)`);
