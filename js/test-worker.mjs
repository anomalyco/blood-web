// Unit tests for js/blood-worker.js (zero external dependencies).
// Run: bun js/test-worker.mjs
import assert from "node:assert/strict";
import { createWorker } from "./blood-worker.js";

const te = new TextEncoder();
const td = new TextDecoder("utf-8");

// Minimal valid zero-import WASM module used only as a WebAssembly.Module token;
// instantiate is wrapped per test to return a deterministic JS export stub.
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const EMPTY_MOD = new WebAssembly.Module(EMPTY_WASM);

function makeStubExports(onResume) {
  const memory = new WebAssembly.Memory({ initial: 2 });
  let bump = 1024;
  let lastReq = "";
  const writeOut = (str, ptr, cap) => {
    const bytes = te.encode(str);
    if (bytes.byteLength <= cap) {
      new Uint8Array(memory.buffer, ptr, bytes.byteLength).set(bytes);
    }
    return bytes.byteLength;
  };
  return {
    memory,
    blood_alloc(cap) {
      const p = bump;
      bump = (bump + Math.max(cap, 16) + 15) & ~15;
      if (bump > memory.buffer.byteLength - 4096) bump = 1024;
      return p;
    },
    blood_free() {},
    bw_http_start(ptr, len) {
      lastReq = td.decode(new Uint8Array(memory.buffer, ptr, len));
      return 1;
    },
    bw_http_resume(_h, reqId, status, bPtr, bLen, outPtr, outCap) {
      const body = td.decode(new Uint8Array(memory.buffer, bPtr, bLen));
      const action = onResume({ reqId, status, body, lastReq });
      return writeOut(action, outPtr, outCap);
    },
    bw_http_close() {},
  };
}

async function withStubWorker(onResume, options, fn) {
  const origInst = WebAssembly.instantiate;
  WebAssembly.instantiate = async () => ({ exports: makeStubExports(onResume) });
  try {
    const worker = createWorker(EMPTY_MOD, options);
    await fn(worker);
  } finally {
    WebAssembly.instantiate = origInst;
  }
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", te.encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 1. maxRequestBytes: explicit 0 rejects non-empty body and allows empty body;
//    empty/whitespace/null/undefined env and option values fall back to default.
{
  const echo = () => "REPLY 200\n\nok";
  await withStubWorker(echo, { maxRequestBytes: 0 }, async (w) => {
    const rEmpty = await w.fetch(new Request("https://example.test/p", { method: "POST", body: "" }));
    assert.equal(rEmpty.status, 200);
    const rOne = await w.fetch(new Request("https://example.test/p", { method: "POST", body: "a" }));
    assert.equal(rOne.status, 413);
  });

  await withStubWorker(echo, {}, async (w) => {
    const rZero = await w.fetch(
      new Request("https://example.test/p", { method: "POST", body: "a" }),
      { MAX_REQUEST_BYTES: "0" },
    );
    assert.equal(rZero.status, 413);

    for (const unset of ["", "   ", null, undefined]) {
      const r = await w.fetch(
        new Request("https://example.test/p", { method: "POST", body: "hello" }),
        { MAX_REQUEST_BYTES: unset },
      );
      assert.equal(r.status, 200, `expected 200 for MAX_REQUEST_BYTES=${JSON.stringify(unset)}`);
    }
  });

  await withStubWorker(echo, { maxRequestBytes: "  " }, async (w) => {
    const r = await w.fetch(new Request("https://example.test/p", { method: "POST", body: "hello" }));
    assert.equal(r.status, 200);
  });
}

// 2. Shared cache header gating and SHA-256 __bw_h partitioning.
{
  const origFetch = globalThis.fetch;
  const origCaches = globalThis.caches;
  const stored = new Map();
  const matched = [];
  globalThis.caches = {
    default: {
      async match(req) {
        matched.push(req.url);
        return stored.get(req.url) ?? undefined;
      },
      async put(req, res) {
        stored.set(req.url, res);
      },
    },
  };
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(`body-${calls}`, { status: 200, headers: { "content-type": "text/plain" } });
  };
  try {
    for (const hdr of ["authorization", "cookie", "proxy-authorization", "x-api-key"]) {
      stored.clear();
      matched.length = 0;
      const onResume = ({ reqId, body }) =>
        reqId === 0
          ? `FETCH 1 60 GET https://up.test/item\nH:${hdr}:val\n\n`
          : `REPLY 200\n\n${body}`;
      await withStubWorker(onResume, {}, async (w) => {
        const r = await w.fetch(new Request("https://example.test/"));
        assert.equal(r.status, 200);
      });
      assert.equal(matched.length, 0, `${hdr} should bypass shared cache match`);
      assert.equal(stored.size, 0, `${hdr} should bypass shared cache put`);
    }

    // Explicit x-bw-cache-public: 1 allows shared cache and partitions with SHA-256.
    stored.clear();
    matched.length = 0;
    const onResumePub = ({ reqId, body }) =>
      reqId === 0
        ? "FETCH 1 60 GET https://up.test/item\nH:cookie:sid=1\nH:x-bw-cache-public:1\n\n"
        : `REPLY 200\n\n${body}`;
    await withStubWorker(onResumePub, {}, async (w) => {
      const r = await w.fetch(new Request("https://example.test/"));
      assert.equal(r.status, 200);
    });
    const expected = await sha256Hex("cookie:sid=1");
    assert.equal(stored.size, 1);
    const keyUrl = [...stored.keys()][0];
    assert.equal(new URL(keyUrl).searchParams.get("__bw_h"), expected);
    assert.equal(expected.length, 64);

    // Non-scoped custom header is also partitioned with SHA-256.
    stored.clear();
    const onResumeAccept = ({ reqId, body }) =>
      reqId === 0
        ? "FETCH 1 60 GET https://up.test/data?a=1\nH:accept:application/json\n\n"
        : `REPLY 200\n\n${body}`;
    await withStubWorker(onResumeAccept, {}, async (w) => {
      await w.fetch(new Request("https://example.test/"));
    });
    const expAccept = await sha256Hex("accept:application/json");
    assert.equal(new URL([...stored.keys()][0]).searchParams.get("__bw_h"), expAccept);
  } finally {
    globalThis.fetch = origFetch;
    if (origCaches === undefined) delete globalThis.caches;
    else globalThis.caches = origCaches;
  }
}

// 3. Synchronous throw in fetch() before first await clears inflight entry,
//    and oversized x-bw-timeout-ms is clamped to 0x7fffffff.
{
  const origFetch = globalThis.fetch;
  const origTimeout = AbortSignal.timeout;
  const seenTimeouts = [];
  AbortSignal.timeout = (ms) => {
    seenTimeouts.push(ms);
    return origTimeout.call(AbortSignal, Math.min(ms, 5000));
  };
  let attempt = 0;
  globalThis.fetch = () => {
    attempt++;
    if (attempt === 1) throw new Error("sync boom");
    return Promise.resolve(new Response("recovered", { status: 200 }));
  };
  try {
    const onResume = ({ reqId, status, body }) =>
      reqId === 0
        ? "FETCH 1 60 GET https://up.test/flaky\nH:x-bw-timeout-ms:9999999999999\n\n"
        : `REPLY 200\n\n${status}:${body}`;
    await withStubWorker(onResume, {}, async (w) => {
      const r1 = await w.fetch(new Request("https://example.test/"));
      assert.equal(await r1.text(), "0:sync boom");
      const r2 = await w.fetch(new Request("https://example.test/"));
      assert.equal(await r2.text(), "200:recovered");
      assert.equal(attempt, 2);
      assert.equal(seenTimeouts[0], 0x7fffffff);
    });
  } finally {
    globalThis.fetch = origFetch;
    AbortSignal.timeout = origTimeout;
  }
}

console.log("ok: test-worker.mjs (3/3 groups passed)");
