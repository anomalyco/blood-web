// Tiny zero-dependency static preview server for `web_build` output directories.
// Usage: bun js/serve.mjs [dir] [port]
import { realpathSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const DOS_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/i;
const BAD_SEG_CHAR_RE = /[\x00-\x1f\x7f\\/:*?"<>|]/;
const ENCODED_FORBIDDEN_RE = /%(?:5c|2f|00)/i;
const UNC_OR_NT_RE = /^(?:[/\\]{2}|[/\\]\?\?(?:[/\\]|$))/;

export function isDosDeviceName(segment) {
  const cut = segment.search(/[.:]/);
  const stem = (cut === -1 ? segment : segment.slice(0, cut)).replace(/[ .]+$/, "");
  return DOS_DEVICE_RE.test(stem);
}

function isWithinRoot(candidate, rootDir) {
  const a = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const b = process.platform === "win32" ? rootDir.toLowerCase() : rootDir;
  if (a === b) return true;
  const prefix = b.endsWith(sep) ? b : b + sep;
  return a.startsWith(prefix);
}

function extractRawPath(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) return null;
  let target = rawUrl;
  const scheme = rawUrl.match(/^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]*/i);
  if (scheme) {
    target = rawUrl.slice(scheme[0].length);
    if (target === "") return "/";
  }
  // Check UNC/NT-namespace prefixes before stripping a query string so `/??/` is caught.
  if (UNC_OR_NT_RE.test(target)) return target;
  const q = target.search(/[?#]/);
  return q === -1 ? target : target.slice(0, q);
}

/**
 * Validates a request URL or raw pathname and resolves it strictly inside `rootDir`.
 * Returns `{ status: 200, path }` on success, or `{ status: 400 | 403, path: null }`.
 */
export function resolveSafePath(rootDir, rawUrl) {
  const rawPath = extractRawPath(rawUrl);
  if (!rawPath || !rawPath.startsWith("/")) return { status: 403, path: null };
  if (UNC_OR_NT_RE.test(rawPath)) return { status: 403, path: null };
  if (rawPath.includes("\\") || rawPath.includes("\0") || ENCODED_FORBIDDEN_RE.test(rawPath)) {
    return { status: 403, path: null };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return { status: 400, path: null };
  }

  if (!decoded.startsWith("/") || UNC_OR_NT_RE.test(decoded)) {
    return { status: 403, path: null };
  }
  if (decoded.includes("\\") || decoded.includes("\0") || decoded.includes(":")) {
    return { status: 403, path: null };
  }

  const trimmed = decoded.length > 1 && decoded.endsWith("/") ? decoded.slice(1, -1) : decoded.slice(1);
  const absRoot = resolve(rootDir);
  if (trimmed === "") {
    return { status: 200, path: absRoot };
  }

  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") return { status: 403, path: null };
    if (BAD_SEG_CHAR_RE.test(seg)) return { status: 403, path: null };
    if (seg.endsWith(".") || seg.endsWith(" ")) return { status: 403, path: null };
    if (isDosDeviceName(seg)) return { status: 403, path: null };
  }

  const candidate = resolve(absRoot, ...segments);
  if (!isWithinRoot(candidate, absRoot)) return { status: 403, path: null };
  return { status: 200, path: candidate };
}

function tryRealFile(candidate, realRoot) {
  let real;
  let st;
  try {
    real = realpathSync(candidate);
    if (!isWithinRoot(real, realRoot)) return { kind: "forbidden" };
    st = statSync(real);
  } catch (err) {
    const code = err && err.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    if (code === "EACCES" || code === "EPERM" || code === "EINVAL") return { kind: "forbidden" };
    return { kind: "missing" };
  }
  if (st.isDirectory()) return { kind: "dir", path: real };
  if (st.isFile()) return { kind: "file", path: real };
  return { kind: "forbidden" };
}

function notFoundResponse(realRoot) {
  const nf = tryRealFile(join(realRoot, "404.html"), realRoot);
  if (nf.kind === "file") {
    return new Response(Bun.file(nf.path), {
      status: 404,
      headers: {
        "Content-Type": MIME[".html"],
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return new Response("not found", {
    status: 404,
    headers: { "X-Content-Type-Options": "nosniff" },
  });
}

export function startServer(dir = "target/landing-dist", port = 4173) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid port: ${port}`);
  }
  const realRoot = realpathSync(resolve(dir));
  if (!statSync(realRoot).isDirectory()) {
    throw new Error(`not a directory: ${dir}`);
  }

  return Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch(req) {
      const checked = resolveSafePath(realRoot, req.url);
      if (checked.status === 400) return new Response("bad request", { status: 400 });
      if (checked.status !== 200 || !checked.path) return new Response("forbidden", { status: 403 });

      let hit = tryRealFile(checked.path, realRoot);
      if (hit.kind === "dir") {
        hit = tryRealFile(join(hit.path, "index.html"), realRoot);
      }
      if (hit.kind === "forbidden") return new Response("forbidden", { status: 403 });
      if (hit.kind !== "file") return notFoundResponse(realRoot);

      const ct = MIME[extname(hit.path).toLowerCase()] || "application/octet-stream";
      return new Response(Bun.file(hit.path), {
        headers: {
          "Content-Type": ct,
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  });
}

if (import.meta.main) {
  const dir = process.argv[2] || "target/landing-dist";
  const port = process.argv[3] !== undefined ? Number(process.argv[3]) : 4173;
  const server = startServer(dir, port);
  console.log(`serving ${realpathSync(resolve(dir))} at http://127.0.0.1:${server.port}`);
}
