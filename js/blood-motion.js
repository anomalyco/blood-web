// blood-motion.js — pre-paint layout measurement (`v.follow`), resize re-measure, and `rAF` spring stepping.
export function createMotion(host) {
  let rafId = 0;
  let resizeRafId = 0;
  let lastTs = 0;
  let active = false;
  let lastAims = [];
  let listeningResize = false;
  let observed = new Set();
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => scheduleRemeasure()) : null;

  function readEdge(el, container, edge) {
    const r = el.getBoundingClientRect();
    const c = container ? container.getBoundingClientRect() : { left: 0, top: 0 };
    const cl = c.left + (container?.clientLeft || 0);
    const ct = c.top + (container?.clientTop || 0);
    switch (edge) {
      case 0: case 4: return r.left - cl;
      case 1: return r.top - ct;
      case 2: case 5: return r.right - cl;
      case 3: return r.bottom - ct;
      case 6: return r.width;
      case 7: return r.height;
      case 8: return r.left - cl + r.width / 2;
      case 9: return r.top - ct + r.height / 2;
      default: return 0;
    }
  }

  function measureNow(aims) {
    if (!aims.length) return;
    const rows = [];
    for (const a of aims) {
      const target = host.nodeByKey(a.targetKey);
      if (!target || typeof target.getBoundingClientRect !== "function") continue;
      const container = a.containerKey !== 0n ? host.nodeByKey(a.containerKey) : null;
      rows.push([a.springId, readEdge(target, container, a.edge)]);
    }
    if (!rows.length) return;
    const buf = new ArrayBuffer(4 + rows.length * 12);
    const dv = new DataView(buf);
    dv.setUint32(0, rows.length, true);
    for (let i = 0; i < rows.length; i++) {
      dv.setBigUint64(4 + i * 12, rows[i][0], true);
      dv.setFloat32(4 + i * 12 + 8, rows[i][1], true);
    }
    host.sendLayout(new Uint8Array(buf));
  }

  function scheduleRemeasure() {
    if (!lastAims.length || resizeRafId || typeof requestAnimationFrame !== "function") return;
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = 0;
      if (lastAims.length) measureNow(lastAims);
    });
  }

  function syncObservers(aims) {
    if (ro) {
      const next = new Set();
      for (const a of aims) {
        const t = host.nodeByKey(a.targetKey);
        if (t && t.nodeType === 1) next.add(t);
        if (a.containerKey !== 0n) {
          const c = host.nodeByKey(a.containerKey);
          if (c && c.nodeType === 1) next.add(c);
        }
      }
      for (const el of observed) {
        if (!next.has(el)) ro.unobserve(el);
      }
      for (const el of next) {
        if (!observed.has(el)) ro.observe(el);
      }
      observed = next;
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      if (aims.length && !listeningResize) {
        window.addEventListener("resize", scheduleRemeasure, { passive: true });
        listeningResize = true;
      } else if (!aims.length && listeningResize) {
        window.removeEventListener("resize", scheduleRemeasure);
        listeningResize = false;
      }
    }
  }

  function measure(aims) {
    lastAims = aims.slice();
    syncObservers(lastAims);
    measureNow(lastAims);
  }

  function clearAims() {
    if (!lastAims.length && !listeningResize && observed.size === 0) return;
    lastAims = [];
    if (resizeRafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(resizeRafId);
      resizeRafId = 0;
    }
    if (ro) { ro.disconnect(); observed.clear(); }
    if (listeningResize && typeof window !== "undefined") {
      window.removeEventListener("resize", scheduleRemeasure);
      listeningResize = false;
    }
  }

  function tick(ts) {
    rafId = 0;
    if (!active) return;
    const dt = lastTs ? Math.min(0.064, Math.max(0.001, (ts - lastTs) / 1000)) : 0.016;
    lastTs = ts;
    const buf = new ArrayBuffer(4);
    new DataView(buf).setFloat32(0, dt, true);
    const ran = host.sendFrame(new Uint8Array(buf));
    if (!ran) {
      active = false;
      lastTs = 0;
    }
  }

  function setNeedFrame(on) {
    active = !!on;
    if (active && !rafId) {
      rafId = requestAnimationFrame(tick);
    } else if (!active) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastTs = 0;
    }
  }

  const flipState = new Map();
  const enterAnims = new Map();
  let flipRafId = 0;
  let flipLastTs = 0;

  function isReduced() {
    return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  }

  function omega(dur) {
    const d = !Number.isFinite(dur) || !(dur > 0.01) ? 0.01 : dur > 1e6 ? 1e6 : dur;
    return 6.2831855 / d;
  }

  function zeta(bounce) {
    const b = bounce !== bounce ? 0 : bounce > 0.999 ? 0.999 : bounce < -0.999 ? -0.999 : bounce;
    return b >= 0 ? 1 - b : 1 / (1 + b);
  }

  // Exact closed-form spring step toward target 0 (matches pkg/motion/spring.blood).
  function stepSpring(x, v, dur, bounce, dt) {
    if (!Number.isFinite(dur) || !Number.isFinite(x) || !Number.isFinite(v) || (x === 0 && v === 0)) {
      return [0, 0];
    }
    const w = omega(dur);
    const z = zeta(bounce);
    if (!(w > 0) || !Number.isFinite(w) || !(z > 0) || !Number.isFinite(z)) return [0, 0];
    let nx, nv;
    if (Math.abs(z - 1) < 1e-4) {
      const b = v + w * x;
      const e = Math.exp(-w * dt);
      nx = (x + b * dt) * e;
      nv = (v - w * b * dt) * e;
    } else if (z < 1) {
      const sigma = z * w;
      const wd = w * Math.sqrt(1 - z * z);
      if (!(sigma > 0) || !(wd > 0)) return [0, 0];
      const b = (v + sigma * x) / wd;
      const vs = -(x * wd) - sigma * b;
      const e = Math.exp(-sigma * dt);
      const s = Math.sin(wd * dt);
      const c = Math.cos(wd * dt);
      nx = e * (x * c + b * s);
      nv = e * (v * c + vs * s);
    } else {
      const root = Math.sqrt(z * z - 1);
      const sum = z + root;
      const slow = -w / sum;
      const fast = -(w * sum);
      const gap = slow - fast;
      if (!(slow < 0) || !(gap > 0) || !Number.isFinite(fast)) return [0, 0];
      const xSlow = (v - fast * x) / gap;
      const xFast = (slow * x - v) / gap;
      const dx1 = xSlow * Math.exp(slow * dt);
      const dx2 = xFast * Math.exp(fast * dt);
      nx = dx1 + dx2;
      nv = dx1 * slow + dx2 * fast;
    }
    if (!Number.isFinite(nx) || !Number.isFinite(nv)) return [0, 0];
    if (Math.abs(nx) < 0.25 && Math.abs(nv) < 0.25 * w) return [0, 0];
    return [nx, nv];
  }

  function elementChildren(parent) {
    if (!parent) return null;
    if (parent.children !== undefined) return parent.children;
    return parent.childNodes ? Array.prototype.filter.call(parent.childNodes, (n) => n.nodeType === 1) : null;
  }

  function applyTranslate(ch, x, y) {
    const val = `${x.toFixed(2)}px ${y.toFixed(2)}px`;
    ch.style?.setProperty?.("translate", val);
    // Read back the inline value so CSSOM canonicalization (e.g. "0px -60px") matches on compare.
    return ch.style?.getPropertyValue?.("translate") || val;
  }

  function targetsOf(ch, sel) {
    if (!sel) return [ch];
    try {
      const list = ch.querySelectorAll ? Array.from(ch.querySelectorAll(sel)) : [];
      return list.length > 1 ? list.filter((el) => !list.some((o) => o !== el && o.contains?.(el))) : list;
    } catch { return []; }
  }

  function clearFlip(ch) {
    const st = flipState.get(ch);
    flipState.delete(ch);
    const style = ch.style;
    if (!style) return;
    const cur = style.getPropertyValue ? style.getPropertyValue("translate") : st?.lastVal;
    if (!st || cur === st.lastVal) {
      if (st?.orig) style.setProperty?.("translate", st.orig);
      else style.removeProperty?.("translate");
    }
  }

  function cancelEnter(t) {
    const rec = enterAnims.get(t);
    if (!rec) return;
    enterAnims.delete(t);
    rec.anim.cancel?.();
  }

  function clearNode(t) {
    if (flipState.has(t)) clearFlip(t);
    if (enterAnims.has(t)) cancelEnter(t);
  }

  function collectOwned(out, owner, keep) {
    for (const [t, st] of flipState) {
      if (st.owner === owner && (!keep || !keep.includes(t))) out.push(t);
    }
    for (const [t, rec] of enterAnims) {
      if (rec.owner === owner && (!keep || !keep.includes(t))) out.push(t);
    }
  }

  function cancelFlipRaf() {
    if (flipRafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(flipRafId);
    flipRafId = 0;
    flipLastTs = 0;
  }

  function scheduleFlip() {
    if (!flipRafId && typeof requestAnimationFrame === "function") {
      flipRafId = requestAnimationFrame(flipTick);
    }
  }

  function flipTick(ts) {
    flipRafId = 0;
    if (!flipState.size) { flipLastTs = 0; return; }
    const dt = flipLastTs ? Math.min(0.064, Math.max(0.001, (ts - flipLastTs) / 1000)) : 0.016;
    flipLastTs = ts;
    for (const [ch, st] of flipState) {
      if (ch.isConnected === false) { clearFlip(ch); continue; }
      const [nx, nvx] = st.axis === 1 ? [0, 0] : stepSpring(st.x, st.vx, st.dur, st.bounce, dt);
      const [ny, nvy] = st.axis === 2 ? [0, 0] : stepSpring(st.y, st.vy, st.dur, st.bounce, dt);
      if (nx === 0 && ny === 0 && nvx === 0 && nvy === 0) {
        clearFlip(ch);
      } else {
        st.x = nx; st.y = ny; st.vx = nvx; st.vy = nvy;
        st.lastVal = applyTranslate(ch, nx, ny);
      }
    }
    if (flipState.size > 0) scheduleFlip();
    else flipLastTs = 0;
  }

  function flipCapture(parent, dur, bounce, flags, sel = "") {
    const axis = flags & 3;
    const respectReduced = (flags & 4) !== 0;
    const fadeEnter = (flags & 8) !== 0;
    if (respectReduced && isReduced()) {
      const kids = elementChildren(parent);
      if (kids) {
        const drop = [];
        for (let i = 0; i < kids.length; i++) collectOwned(drop, kids[i], null);
        for (let i = 0; i < drop.length; i++) clearNode(drop[i]);
        if (!flipState.size) cancelFlipRaf();
      }
      return null;
    }
    if (!parent || parent.isConnected === false || typeof parent.getBoundingClientRect !== "function") return null;
    const kids = elementChildren(parent);
    if (!kids || !kids.length) return null;
    const pr = parent.getBoundingClientRect();
    const ox = pr.left - (parent.scrollLeft || 0);
    const oy = pr.top - (parent.scrollTop || 0);
    const rects = new Map();
    for (let i = 0; i < kids.length; i++) {
      const ch = kids[i];
      if (typeof ch.getBoundingClientRect !== "function") continue;
      const r = ch.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      rects.set(ch, [r.left - ox, r.top - oy]);
    }
    if (!rects.size) return null;
    return { parent, rects, dur, bounce, axis, fadeEnter, sel };
  }

  function flipPlay(captures) {
    const cleanup = [];
    const updates = [];
    const enters = [];
    // Pass 1: reads only across all captured containers (zero layout thrashing).
    for (const { parent, rects, dur, bounce, axis, fadeEnter, sel } of captures) {
      if (parent.isConnected === false) {
        for (const ch of rects.keys()) collectOwned(cleanup, ch, null);
        continue;
      }
      const pr = parent.getBoundingClientRect();
      const ox = pr.left - (parent.scrollLeft || 0);
      const oy = pr.top - (parent.scrollTop || 0);
      for (const [ch, [x0, y0]] of rects) {
        if (ch.parentNode !== parent || ch.isConnected === false) {
          collectOwned(cleanup, ch, null);
          continue;
        }
        const r = ch.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) {
          collectOwned(cleanup, ch, null);
          continue;
        }
        const dx = (r.left - ox) - x0;
        const dy = (r.top - oy) - y0;
        const ts = targetsOf(ch, sel);
        collectOwned(cleanup, ch, ts);
        for (let i = 0; i < ts.length; i++) {
          const t = ts[i];
          const prev = flipState.get(t);
          const cur = t.style?.getPropertyValue?.("translate") || "";
          const isOurs = !!(prev && cur === prev.lastVal);
          const orig = isOurs ? prev.orig : cur;
          // With `sel`, `ch` itself is untranslated so dx/dy is already the pure layout delta.
          const keep = !!(prev && (sel || isOurs));
          const nx = axis === 1 ? 0 : (keep ? prev.x : 0) - dx;
          const ny = axis === 2 ? 0 : (keep ? prev.y : 0) - dy;
          const vx = axis === 1 ? 0 : (prev ? prev.vx : 0);
          const vy = axis === 2 ? 0 : (prev ? prev.vy : 0);
          if (prev || Math.abs(nx) >= 0.25 || Math.abs(ny) >= 0.25) {
            updates.push({ ch: t, owner: ch, orig, nx, ny, vx, vy, dur, bounce, axis });
          }
        }
      }
      if (fadeEnter) {
        const kids = elementChildren(parent);
        if (kids) {
          for (let i = 0; i < kids.length; i++) {
            const ch = kids[i];
            if (rects.has(ch)) continue;
            if (typeof ch.getBoundingClientRect === "function") {
              const r = ch.getBoundingClientRect();
              if (r.width === 0 && r.height === 0) continue;
            }
            const ts = targetsOf(ch, sel);
            for (let j = 0; j < ts.length; j++) enters.push([ts[j], ch]);
          }
        }
      }
    }
    // Pass 2: writes only.
    for (const t of cleanup) clearNode(t);
    for (const { ch, owner, orig, nx, ny, vx, vy, dur, bounce, axis } of updates) {
      const w = omega(dur);
      if (Math.abs(nx) < 0.25 && Math.abs(ny) < 0.25 && Math.abs(vx) < 0.25 * w && Math.abs(vy) < 0.25 * w) {
        clearFlip(ch);
      } else {
        const lastVal = applyTranslate(ch, nx, ny);
        flipState.set(ch, { x: nx, y: ny, vx, vy, dur, bounce, axis, owner, orig, lastVal });
      }
    }
    for (const [t, owner] of enters) {
      cancelEnter(t);
      const anim = t.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
      if (anim) {
        const rec = { anim, owner };
        enterAnims.set(t, rec);
        const done = () => { if (enterAnims.get(t) === rec) enterAnims.delete(t); };
        anim.onfinish = done;
        anim.oncancel = done;
      }
    }
    if (flipState.size > 0) scheduleFlip();
    else cancelFlipRaf();
  }

  function stop() {
    setNeedFrame(false);
    clearAims();
    cancelFlipRaf();
    for (const ch of [...flipState.keys()]) clearFlip(ch);
    for (const t of [...enterAnims.keys()]) cancelEnter(t);
  }

  return { measure, clearAims, setNeedFrame, flipCapture, flipPlay, stop };
}
