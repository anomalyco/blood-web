// End-to-end headless verification for blood-web:
// 1. Size report (raw / gzip / brotli) for counter.wasm, todo.wasm, blood-dom.js, blood-dom.min.js
// 2. counter.wasm: 0 imports, SPA mount, 1-op diff, SSR resume (0 createElement calls!)
// 3. todo.wasm: 0 imports, SPA mount, input payload, submit add, toggle, keyed delete preserves DOM identity, filter
// 4. Tier 1 ClientOps: tabs, platform detection, copy, theme toggle, toggle-hidden
// 5. Built landing site (target/landing-dist): Tier 0/1/2 script invariants, hashed asset links, sitemap/robots/manifest
import { readFileSync, existsSync } from "node:fs";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
import { mountWasm, createHost, decodeBase64, selectTab, guessPlatform } from "./blood-dom.js";
import { resolveSafePath, startServer } from "./serve.mjs";

function assert(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
}

class FakeNode {
  constructor(tag, text = "") {
    this.tag = tag;
    this.tagName = tag.toUpperCase();
    this._text = text;
    this.attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.handlers = new Map();
    this.value = "";
    this.checked = false;
    this.type = "";
    this.innerHTML = "";
  }
  get textContent() {
    if (this.tag === "#text") return this._text;
    return this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    if (this.tag === "#text") this._text = v;
    else this.children = v ? [new FakeNode("#text", v)] : [];
  }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === "type") this.type = String(v); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(ch) {
    if (ch.parentNode) ch.parentNode.removeChild(ch);
    ch.parentNode = this;
    this.children.push(ch);
  }
  insertBefore(ch, ref) {
    if (ch.parentNode) ch.parentNode.removeChild(ch);
    ch.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i >= 0) this.children.splice(i, 0, ch); else this.children.push(ch);
  }
  removeChild(ch) {
    this.children = this.children.filter((c) => c !== ch);
    ch.parentNode = null;
  }
  addEventListener(name, fn) { this.handlers.set(name, fn); }
  querySelectorAll(sel) {
    const out = [];
    const eq = sel.match(/^\[([a-z0-9-]+)="([^"]*)"\]$/i);
    const pre = sel.match(/^\[([a-z0-9-]+)\^="([^"]*)"\]$/i);
    const walk = (n) => {
      if (eq && n.attrs.get(eq[1]) === eq[2]) out.push(n);
      else if (pre && (n.attrs.get(pre[1]) || "").startsWith(pre[2])) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  dispatch(name, target = this, extra = {}) {
    const fn = this.handlers.get(name);
    if (fn) fn({ target, preventDefault() {}, ...extra });
  }
}

function makeDoc() {
  const doc = {
    creates: 0,
    createElement(t) { doc.creates++; return new FakeNode(t); },
    createElementNS(_ns, t) { doc.creates++; return new FakeNode(t); },
    createTextNode(t) { doc.creates++; return new FakeNode("#text", t); },
  };
  return doc;
}

function reportSize(label, path) {
  const buf = readFileSync(path);
  const gz = gzipSync(buf, { level: 9 }).byteLength;
  const br = brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).byteLength;
  console.log(`${label.padEnd(20)} raw=${String(buf.byteLength).padStart(7)} B  gzip=${String(gz).padStart(6)} B (${(gz/1024).toFixed(1)} KiB)  brotli=${String(br).padStart(6)} B (${(br/1024).toFixed(1)} KiB)`);
}

console.log("=== Sizes ===");
reportSize("counter.wasm", "target/counter.wasm");
reportSize("todo.wasm", "target/todo.wasm");
reportSize("blood-dom.js", "js/blood-dom.js");
if (existsSync("js/blood-dom.min.js")) reportSize("blood-dom.min.js", "js/blood-dom.min.js");

// 1. Counter SPA mount + 1-op diff
{
  const doc = makeDoc();
  const root = new FakeNode("div");
  const app = await mountWasm(readFileSync("target/counter.wasm"), root, { state: "10", doc, initialOutCap: 8 });
  assert(root.textContent === "-10+", `counter mount got ${root.textContent}`);
  const [dec, , inc] = root.children[0].children;
  root.dispatch("click", inc);
  assert(root.textContent === "-11+" && app.lastOps === 1, `counter inc got ${root.textContent} ops=${app.lastOps}`);
  root.dispatch("click", dec);
  root.dispatch("click", dec);
  assert(root.textContent === "-9+" && app.lastOps === 1, `counter dec got ${root.textContent}`);
  app.close();
  console.log("PASS counter SPA mount + 1-op diff");
}

// 2. Counter SSR resume (0 createElement/createTextNode calls!)
{
  const doc = makeDoc();
  const root = new FakeNode("div");
  const mk = (tag, id, text) => {
    const n = new FakeNode(tag);
    n.setAttribute("data-b", String(id));
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const wrap = mk("div", 1);
  const dec = mk("button", 2); dec.appendChild(mk("span", 3, "-"));
  const val = mk("span", 4); val.appendChild(mk("span", 5, "7"));
  const inc = mk("button", 6); inc.appendChild(mk("span", 7, "+"));
  wrap.appendChild(dec); wrap.appendChild(val); wrap.appendChild(inc);
  root.appendChild(wrap);

  const app = await mountWasm(readFileSync("target/counter.wasm"), root, { state: "7", resume: true, doc });
  assert(doc.creates === 0, `resume should create 0 DOM nodes, got ${doc.creates}`);
  root.dispatch("click", inc);
  assert(root.textContent === "-8+" && app.lastOps === 1, `resumed inc got ${root.textContent}`);
  assert(doc.creates === 0, "resumed click should still create 0 DOM nodes");
  app.close();
  console.log("PASS counter SSR resume (0 DOM nodes created)");
}

// 3. Todo WASM: input, submit, toggle, keyed delete preserving DOM node identity, filter
{
  const doc = makeDoc();
  const root = new FakeNode("div");
  const app = await mountWasm(readFileSync("target/todo.wasm"), root, { doc });
  const todoEl = root.children[0];
  const [form, ul, foot] = todoEl.children;
  assert(ul.children.length === 3, `expected 3 seeded todos, got ${ul.children.length}`);
  const li1 = ul.children[0];
  const li2 = ul.children[1];
  const li3 = ul.children[2];

  // Delete middle item (li2) -> li1 and li3 MUST be the exact same JS object references!
  const del2 = li2.children[1];
  root.dispatch("click", del2);
  assert(ul.children.length === 2, "expected 2 todos after delete");
  assert(ul.children[0] === li1 && ul.children[1] === li3, "keyed diff lost sibling DOM identity!");

  // Type into input and submit form.
  const input = form.children[0];
  input.value = "Ship blood-web";
  root.dispatch("input", input);
  root.dispatch("submit", form);
  assert(ul.children.length === 3, `expected 3 todos after add, got ${ul.children.length}`);
  assert(ul.children[2].textContent.includes("Ship blood-web"), "new todo missing");
  assert(input.value === "", `expected draft cleared, got "${input.value}"`);
  assert(foot.textContent.includes("2 left"), `expected 2 left, got ${foot.textContent}`);

  // Toggle li3 checkbox (done -> true).
  const cb3 = li3.children[0].children[0];
  cb3.checked = true;
  root.dispatch("change", cb3);
  assert(foot.textContent.includes("1 left"), `expected 1 left after toggle, got ${foot.textContent}`);

  // Click "Active" filter button (composed via View.scope!).
  const activeBtn = foot.children[1].children[1];
  root.dispatch("click", activeBtn);
  assert(ul.children.length === 1 && ul.children[0].textContent.includes("Ship blood-web"), "Active filter failed");

  app.close();
  console.log("PASS todo WASM (keyed identity, input/submit, toggle, View.scope filter)");
}

// 4. Tier 1 helpers + base64 BWOP decode
{
  assert(guessPlatform("Mozilla/5.0 (X11; Linux x86_64)") === "linux", "linux detect");
  assert(guessPlatform("Windows NT 10.0") === "windows", "win detect");
  assert(guessPlatform("Macintosh; Intel Mac OS X") === "mac", "mac detect");
  const root = new FakeNode("div");
  const t1 = new FakeNode("button"); t1.setAttribute("data-bw-tab", "os:mac");
  const t2 = new FakeNode("button"); t2.setAttribute("data-bw-tab", "os:linux");
  const p1 = new FakeNode("div"); p1.setAttribute("data-bw-panel", "os:mac");
  const p2 = new FakeNode("div"); p2.setAttribute("data-bw-panel", "os:linux"); p2.setAttribute("hidden", "");
  root.appendChild(t1); root.appendChild(t2); root.appendChild(p1); root.appendChild(p2);
  selectTab(root, "os", "linux");
  assert(t2.getAttribute("aria-selected") === "true" && p1.hasAttribute("hidden") && !p2.hasAttribute("hidden"), "selectTab");
  const raw = decodeBase64("QldPUA==");
  assert(String.fromCharCode(...raw) === "BWOP", "decodeBase64");
  console.log("PASS Tier 1 helpers + base64 BWOP");
}

// 5. Built landing site invariants
const dist = "target/landing-dist";
if (existsSync(dist)) {
  const manifest = JSON.parse(readFileSync(join(dist, "build-manifest.json"), "utf8"));
  const home = readFileSync(join(dist, "index.html"), "utf8");
  const demo = readFileSync(join(dist, "demo/index.html"), "utf8");
  const priv = readFileSync(join(dist, "privacy/index.html"), "utf8");
  const nf = readFileSync(join(dist, "404.html"), "utf8");
  const sm = readFileSync(join(dist, "sitemap.xml"), "utf8");

  assert(!priv.includes("<script"), "/privacy must be Tier 0 (0 <script> tags)");
  assert(!nf.includes("<script"), "/404.html must be Tier 0 (0 <script> tags)");
  assert(home.includes(manifest.runtime), "/ must load hashed blood-dom.js");
  assert(!home.includes(".wasm"), "/ must ship 0 KB WASM");
  assert(home.includes("application/ld+json"), "/ must include JSON-LD");
  assert(demo.includes("data-bw-island=\"counter\"") && demo.includes("data-bw-island=\"todo\""), "/demo must have both islands");
  assert(!sm.includes("404"), "sitemap must exclude 404.html");
  assert(existsSync(join(dist, "favicon.svg")), "public/favicon.svg copied");
  assert(existsSync(join(dist, "llms.txt")), "llms.txt written");
  assert(existsSync(join(dist, "_headers")), "_headers written");
  assert(existsSync(join(dist, "robots.txt")), "robots.txt written");

  // Verify every hashed asset in manifest exists on disk.
  for (const [k, url] of Object.entries(manifest.assets)) {
    const rel = url.replace(/^\/+/, "");
    assert(existsSync(join(dist, rel)), `missing asset ${k} -> ${rel}`);
  }
  console.log("PASS landing-dist invariants (Tier 0/1/2, hashed assets, sitemap, headers)");
}

// 6. Static preview server path-safety + 127.0.0.1 HTTP smoke test
{
  const fakeRoot = resolve("target", "landing-dist");
  const okTargets = ["/", "/index.html", "/demo/", "/demo/index.html", "/favicon.svg?v=1", "/.well-known/info.txt", "/console.html", "/com10.txt"];
  for (const t of okTargets) {
    const r = resolveSafePath(fakeRoot, t);
    assert(r.status === 200 && r.path, `expected 200 for ${t}, got ${r.status}`);
  }
  const badTargets = [
    "",
    "index.html",
    "/..",
    "/../landing-dist-secret/x",
    "/a/../../landing-dist-secret/x",
    "/%2e%2e/landing-dist-secret/x",
    "/a/./b",
    "/%2e/index.html",
    "/a\\b",
    "/..%5csecret",
    "/..%5Csecret",
    "/%5c%5cevil%5cshare",
    "/a%2fb",
    "/index.html%00.png",
    "//evil/share",
    "\\\\evil\\share",
    "/\\evil/share",
    "\\/evil/share",
    "\\??\\UNC\\evil\\share",
    "/??/UNC/evil/share",
    "/??\\UNC\\evil\\share",
    "/%3f%3f/UNC/evil/share",
    "/%5c%3f%3f%5cC:%5cWindows",
    "/a//b",
    "/demo//",
    "/index.html::$DATA",
    "/index.html:stream",
    "/C:foo",
    "/index.html.",
    "/index.html ",
    "/index.html%20",
    "/demo./index.html",
    "/demo%20/index.html",
    "/CON",
    "/con.txt",
    "/CON .txt",
    "/CON%20.txt",
    "/CON%20%20.tar.gz",
    "/PRN",
    "/AUX.html",
    "/NUL",
    "/COM1",
    "/com9.js",
    "/LPT1",
    "/lpt9%20.css",
    "/COM%C2%B9.txt",
    "/LPT%C2%B2",
    "/COM%C2%B3",
    "http://127.0.0.1:4173//evil/share",
    "http://127.0.0.1:4173/../landing-dist-secret/x",
    "http://127.0.0.1:4173/..%5csecret",
    "http://127.0.0.1:4173/??/UNC/evil/share",
  ];
  for (const t of badTargets) {
    const r = resolveSafePath(fakeRoot, t);
    assert(r.status === 403, `expected 403 for ${JSON.stringify(t)}, got ${r.status}`);
  }
  assert(resolveSafePath(fakeRoot, "/%E0%A4%A").status === 400, "malformed UTF-8 percent escape must return 400");
  assert(resolveSafePath(fakeRoot, "/%ZZ").status === 400, "invalid percent escape must return 400");

  if (existsSync(dist)) {
    const rawHttpStatus = (port, target) => new Promise((res, rej) => {
      const sock = createConnection({ host: "127.0.0.1", port }, () => {
        sock.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
      });
      let buf = "";
      sock.setTimeout(5000, () => { sock.destroy(); rej(new Error(`timeout for ${target}`)); });
      sock.on("data", (d) => { buf += d.toString("latin1"); });
      sock.on("end", () => {
        const m = buf.match(/^HTTP\/1\.[01] (\d{3})/);
        res(m ? Number(m[1]) : 0);
      });
      sock.on("error", rej);
    });

    const manifest = JSON.parse(readFileSync(join(dist, "build-manifest.json"), "utf8"));
    const server = startServer(dist, 0);
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const rHome = await fetch(`${base}/`);
      assert(rHome.status === 200 && (await rHome.text()).includes("blood-web"), "GET / failed");
      const rDemo = await fetch(`${base}/demo/`);
      assert(rDemo.status === 200, "GET /demo/ failed");
      const rPriv = await fetch(`${base}/privacy/`);
      assert(rPriv.status === 200 && !(await rPriv.text()).includes("<script"), "GET /privacy/ failed");
      const rWasm = await fetch(`${base}${manifest.assets["counter.wasm"]}`);
      assert(rWasm.status === 200 && rWasm.headers.get("content-type") === "application/wasm", "GET counter.wasm MIME failed");
      const rNf = await fetch(`${base}/does-not-exist`);
      assert(rNf.status === 404 && (await rNf.text()).includes("404"), "GET /does-not-exist should serve 404.html");

      for (const target of [
        "/..%5c..%5csecret",
        "/%2e%2e/landing-dist-secret/x",
        "/index.html::$DATA",
        "/index.html.",
        "/index.html%20",
        "/CON%20.txt",
        "/NUL",
        "/%3f%3f/UNC/evil/share",
        "/%5c%5cevil%5cshare",
        "//evil/share",
        "/a%2fb",
      ]) {
        const code = await rawHttpStatus(server.port, target);
        assert(code === 400 || code === 403 || code === 404, `expected rejection for ${target}, got ${code}`);
        assert(code !== 200, `must never return 200 for ${target}`);
      }
      for (const target of ["/index.html::$DATA", "/index.html.", "/index.html%20", "/CON%20.txt", "/..%5csecret", "/%3f%3f/UNC/evil/share"]) {
        const code = await rawHttpStatus(server.port, target);
        assert(code === 403 || code === 400, `expected 400/403 for ${target}, got ${code}`);
      }
      const badPct = await rawHttpStatus(server.port, "/%E0%A4%A");
      assert(badPct === 400, `expected 400 for malformed percent encoding, got ${badPct}`);
    } finally {
      server.stop(true);
    }
  }
  console.log("PASS serve.mjs path safety + 127.0.0.1 HTTP smoke");
}
