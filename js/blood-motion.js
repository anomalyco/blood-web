// blood-motion.js — pre-paint layout measurement (`v.follow`), resize re-measure, and `rAF` spring stepping.
const ZERO_KF = { translate: "0px 0px" };
function supportsLinear() {
  return typeof CSS !== "undefined" && !!CSS.supports?.("animation-timing-function", "linear(0, 0.5, 1)");
}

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

  const hasLinear = supportsLinear();
  const easingCache = new Map();
  const flipState = new Map();
  const enterAnims = new Map();
  const ownedBy = new Map();
  const exitGhosts = new Set();
  const pinnedParents = new Map();

  function trackOwned(owner, t) {
    let set = ownedBy.get(owner);
    if (!set) { set = new Set(); ownedBy.set(owner, set); }
    set.add(t);
  }

  function untrackOwned(owner, t) {
    if (flipState.get(t)?.owner === owner || enterAnims.get(t)?.owner === owner) return;
    const set = ownedBy.get(owner);
    if (!set) return;
    set.delete(t);
    if (!set.size) ownedBy.delete(owner);
  }

  function isReduced() {
    return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  }

  function clampDur(dur) {
    return !Number.isFinite(dur) || !(dur > 0.01) ? 0.01 : dur > 1e6 ? 1e6 : dur;
  }

  function omega(dur) {
    return 6.2831855 / clampDur(dur);
  }

  function zeta(bounce) {
    const b = bounce !== bounce ? 0 : bounce > 0.999 ? 0.999 : bounce < -0.999 ? -0.999 : bounce;
    return b >= 0 ? 1 - b : 1 / (1 + b);
  }

  // Exact closed-form spring step toward target 0 without rest snap (matches pkg/motion/spring.blood).
  function evalSpring(x, v, dur, bounce, dt) {
    if (!Number.isFinite(dur) || !Number.isFinite(x) || !Number.isFinite(v) || (x === 0 && v === 0)) {
      return [0, 0];
    }
    if (dt <= 0) return [x, v];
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
    return [nx, nv];
  }

  function stepSpring(x, v, dur, bounce, dt) {
    const res = evalSpring(x, v, dur, bounce, dt);
    if (dt <= 0 || (res[0] === 0 && res[1] === 0)) return res;
    const w = omega(dur);
    if (Math.abs(res[0]) < 0.25 && Math.abs(res[1]) < 0.25 * w) return [0, 0];
    return res;
  }

  function buildLinearEasing(q0, qv0, dur, bounce, totalS) {
    let s = "linear(0";
    for (let i = 1; i < 20; i++) {
      const e = 1 - evalSpring(q0, qv0, dur, bounce, (i / 20) * totalS)[0] / q0;
      if (!Number.isFinite(e) || Math.abs(e) > 50) return null;
      s += `, ${+e.toFixed(4)}`;
    }
    return s + ", 1)";
  }

  function sampleFlip(x0, y0, vx0, vy0, dur, bounce, cache) {
    const key = `${x0.toFixed(2)},${y0.toFixed(2)},${vx0.toFixed(1)},${vy0.toFixed(1)},${dur},${bounce}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const d = clampDur(dur);
    const z = zeta(bounce);
    const maxS = Math.min(3.0, Math.max(0.12, d * (z < 0.5 ? 6 : 3)));
    if (hasLinear) {
      const collinear =
        (vx0 === 0 && vy0 === 0) ||
        (x0 === 0 && vx0 === 0) ||
        (y0 === 0 && vy0 === 0) ||
        Math.abs(x0 * vy0 - y0 * vx0) <= 1e-3 * Math.hypot(x0, y0) * Math.hypot(vx0, vy0);
      if (collinear) {
        const useX = Math.abs(x0) >= Math.abs(y0);
        const q0 = useX ? x0 : y0;
        const qv0 = useX ? vx0 : vy0;
        if (Math.abs(q0) >= 0.25) {
          let found = null;
          for (let k = 1; k <= 48; k++) {
            const t = (k / 48) * maxS;
            const [sq, svq] = stepSpring(q0, qv0, dur, bounce, t);
            if (sq === 0 && svq === 0) { found = t; break; }
          }
          const totalS = Math.max(0.032, found ?? maxS);
          const duration = Math.round(totalS * 1000);
          let easing;
          if (qv0 === 0) {
            const ek = `${dur},${bounce},${duration}`;
            easing = easingCache.get(ek);
            if (easing === undefined) {
              easing = buildLinearEasing(1, 0, dur, bounce, totalS);
              if (easing !== null) {
                if (easingCache.size >= 64) easingCache.clear();
                easingCache.set(ek, easing);
              }
            }
          } else {
            easing = buildLinearEasing(q0, qv0, dur, bounce, totalS);
          }
          if (easing !== null) {
            const res = {
              keyframes: [{ translate: `${x0.toFixed(2)}px ${y0.toFixed(2)}px` }, ZERO_KF],
              duration,
              easing,
            };
            cache.set(key, res);
            return res;
          }
        }
      }
    }
    let found = null;
    for (let k = 1; k <= 48; k++) {
      const t = (k / 48) * maxS;
      const [sx, svx] = stepSpring(x0, vx0, dur, bounce, t);
      const [sy, svy] = stepSpring(y0, vy0, dur, bounce, t);
      if (sx === 0 && svx === 0 && sy === 0 && svy === 0) { found = t; break; }
    }
    const totalS = Math.max(0.032, found ?? maxS);
    const keyframes = new Array(33);
    keyframes[0] = { translate: `${x0.toFixed(2)}px ${y0.toFixed(2)}px` };
    for (let i = 1; i < 32; i++) {
      const t = (i / 32) * totalS;
      const [sx] = evalSpring(x0, vx0, dur, bounce, t);
      const [sy] = evalSpring(y0, vy0, dur, bounce, t);
      keyframes[i] = { translate: `${sx.toFixed(2)}px ${sy.toFixed(2)}px` };
    }
    keyframes[32] = ZERO_KF;
    const res = { keyframes, duration: Math.round(totalS * 1000), easing: "linear" };
    cache.set(key, res);
    return res;
  }

  function elementChildren(parent) {
    if (!parent) return null;
    if (parent.children !== undefined) return parent.children;
    return parent.childNodes ? Array.prototype.filter.call(parent.childNodes, (n) => n.nodeType === 1) : null;
  }

  function targetsOf(ch, sel) {
    if (!sel) return [ch];
    try {
      const list = ch.querySelectorAll ? Array.from(ch.querySelectorAll(sel)) : [];
      if (list.length <= 1) return list;
      const set = new Set(list);
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        let p = el.parentNode;
        let nested = false;
        while (p && p !== ch) {
          if (set.has(p)) { nested = true; break; }
          p = p.parentNode;
        }
        if (!nested) out.push(el);
      }
      return out;
    } catch { return []; }
  }

  function clearFlip(t) {
    const st = flipState.get(t);
    if (!st) return;
    flipState.delete(t);
    untrackOwned(st.owner, t);
    st.anim?.cancel?.();
  }

  function currentPose(st) {
    const elapsed = Math.max(0, (Number(st.anim?.currentTime) || 0) / 1000);
    const [cx, cvx] = stepSpring(st.x0, st.vx0, st.dur, st.bounce, elapsed);
    const [cy, cvy] = stepSpring(st.y0, st.vy0, st.dur, st.bounce, elapsed);
    return [cx, cvx, cy, cvy];
  }

  function cancelEnter(t) {
    const rec = enterAnims.get(t);
    if (!rec) return;
    enterAnims.delete(t);
    untrackOwned(rec.owner, t);
    rec.anim.cancel?.();
  }

  function clearNode(t) {
    if (flipState.has(t)) clearFlip(t);
    if (enterAnims.has(t)) cancelEnter(t);
  }

  function collectOwned(out, owner, keep) {
    const set = ownedBy.get(owner);
    if (!set) return;
    const isArr = Array.isArray(keep);
    for (const t of set) {
      if (!keep || (isArr ? !keep.includes(t) : t !== keep)) out.push(t);
    }
  }

  function queueUpdate(updates, t, owner, dx, dy, dur, bounce, axis) {
    const prev = flipState.get(t);
    const running = !!(prev && (!prev.anim || prev.anim.playState === "running" || prev.anim.playState === undefined));
    if (running && Math.abs(axis === 1 ? 0 : dx) < 0.25 && Math.abs(axis === 2 ? 0 : dy) < 0.25 && prev.axis === axis && prev.dur === dur && prev.bounce === bounce) {
      return;
    }
    let cx = 0, cvx = 0, cy = 0, cvy = 0;
    if (running) [cx, cvx, cy, cvy] = currentPose(prev);
    const nx = axis === 1 ? 0 : cx - dx;
    const ny = axis === 2 ? 0 : cy - dy;
    const vx = axis === 1 ? 0 : cvx;
    const vy = axis === 2 ? 0 : cvy;
    if (prev || Math.abs(nx) >= 0.25 || Math.abs(ny) >= 0.25) {
      updates.push({ t, owner, nx, ny, vx, vy, dur, bounce, axis });
    }
  }

  function restoreParentPos(parent, pp) {
    const st = parent.style;
    if (!st) return;
    if (st.getPropertyValue && st.getPropertyValue("position") !== "relative") return;
    if (pp.orig) st.setProperty?.("position", pp.orig, pp.pri);
    else st.removeProperty?.("position");
  }

  function scrubControl(el) {
    el.removeAttribute?.("name");
    el.removeAttribute?.("form");
    el.disabled = true;
  }

  function scrubGhost(ghost) {
    ghost.removeAttribute?.("id");
    const tag = ghost.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "BUTTON") scrubControl(ghost);
    if (ghost.querySelectorAll) {
      for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute?.("id");
      for (const el of ghost.querySelectorAll("input,select,textarea,button")) scrubControl(el);
    }
  }

  function removeGhost(rec) {
    if (!exitGhosts.delete(rec)) return;
    rec.anim?.cancel?.();
    rec.ghost.parentNode?.removeChild?.(rec.ghost);
    const pp = pinnedParents.get(rec.parent);
    if (pp && --pp.count <= 0) {
      pinnedParents.delete(rec.parent);
      restoreParentPos(rec.parent, pp);
    }
  }

  function clearParentGhosts(parent) {
    for (const rec of [...exitGhosts]) {
      if (rec.parent === parent) removeGhost(rec);
    }
  }

  function flipCapture(parent, dur, bounce, flags, sel = "") {
    const axis = flags & 3;
    const respectReduced = (flags & 4) !== 0;
    const fadeEnter = (flags & 8) !== 0;
    const fadeExit = (flags & 32) !== 0;
    if (respectReduced && isReduced()) {
      const kids = elementChildren(parent);
      if (kids) {
        const drop = [];
        for (let i = 0; i < kids.length; i++) {
          if (!kids[i].__bwGhost) collectOwned(drop, kids[i], null);
        }
        for (let i = 0; i < drop.length; i++) clearNode(drop[i]);
      }
      clearParentGhosts(parent);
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
      if (ch.__bwGhost || typeof ch.getBoundingClientRect !== "function") continue;
      const r = ch.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const cellWidths = fadeExit && ch.tagName === "TR" && ch.children
        ? Array.from(ch.children, (td) => td.getBoundingClientRect?.().width ?? td.offsetWidth ?? 0)
        : null;
      rects.set(ch, [r.left - ox, r.top - oy, r.width, r.height, cellWidths]);
    }
    if (!rects.size) return null;
    return { parent, rects, dur, bounce, axis, fadeEnter, fadeExit, sel };
  }

  function flipPlay(captures) {
    const cache = new Map();
    const cleanup = [];
    const updates = [];
    const enters = [];
    const exits = [];
    const deadParents = [];
    const pinParents = [];
    // Pass 1: reads only across all captured containers (zero layout thrashing).
    for (const { parent, rects, dur, bounce, axis, fadeEnter, fadeExit, sel } of captures) {
      if (parent.isConnected === false) {
        for (const ch of rects.keys()) collectOwned(cleanup, ch, null);
        deadParents.push(parent);
        continue;
      }
      const pr = parent.getBoundingClientRect();
      const ox = pr.left - (parent.scrollLeft || 0);
      const oy = pr.top - (parent.scrollTop || 0);
      const cl = parent.clientLeft || 0;
      const ct = parent.clientTop || 0;
      let needRel = false;
      for (const [ch, [x0, y0, w0, h0, cellWidths]] of rects) {
        if (ch.parentNode !== parent || ch.isConnected === false) {
          if (fadeExit && ch.isConnected === false && typeof ch.cloneNode === "function" && typeof parent.appendChild === "function") {
            const poses = sel
              ? targetsOf(ch, sel).map((t) => { const p = flipState.get(t); return p ? currentPose(p) : null; })
              : null;
            exits.push({ parent, ch, x: x0 - cl, y: y0 - ct, w: w0, h: h0, cellWidths, sel, poses });
            needRel = true;
          }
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
        if (!sel) {
          collectOwned(cleanup, ch, ch);
          queueUpdate(updates, ch, ch, dx, dy, dur, bounce, axis);
        } else {
          const ts = targetsOf(ch, sel);
          collectOwned(cleanup, ch, ts);
          for (let i = 0; i < ts.length; i++) {
            queueUpdate(updates, ts[i], ch, dx, dy, dur, bounce, axis);
          }
        }
      }
      if (needRel && !pinnedParents.has(parent)) {
        const pos = typeof getComputedStyle === "function" ? getComputedStyle(parent)?.position : "";
        if (pos === "static") pinParents.push({ parent, orig: parent.style?.getPropertyValue?.("position") || "", pri: parent.style?.getPropertyPriority?.("position") || "" });
      }
      if (fadeEnter) {
        const kids = elementChildren(parent);
        if (kids) {
          for (let i = 0; i < kids.length; i++) {
            const ch = kids[i];
            if (ch.__bwGhost || rects.has(ch)) continue;
            if (typeof ch.getBoundingClientRect === "function") {
              const r = ch.getBoundingClientRect();
              if (r.width === 0 && r.height === 0) continue;
            }
            if (!sel) {
              enters.push([ch, ch]);
            } else {
              const ts = targetsOf(ch, sel);
              for (let j = 0; j < ts.length; j++) enters.push([ts[j], ch]);
            }
          }
        }
      }
    }
    // Pass 2: writes only.
    for (const p of deadParents) clearParentGhosts(p);
    for (const t of cleanup) clearNode(t);
    for (const { parent, orig, pri } of pinParents) {
      if (!pinnedParents.has(parent)) {
        parent.style?.setProperty?.("position", "relative");
        pinnedParents.set(parent, { count: 0, orig, pri });
      }
    }
    for (const { t, owner, nx, ny, vx, vy, dur, bounce, axis } of updates) {
      clearFlip(t);
      const w = omega(dur);
      if (Math.abs(nx) < 0.25 && Math.abs(ny) < 0.25 && Math.abs(vx) < 0.25 * w && Math.abs(vy) < 0.25 * w) continue;
      if (typeof t.animate !== "function") continue;
      const { keyframes, duration, easing } = sampleFlip(nx, ny, vx, vy, dur, bounce, cache);
      const anim = t.animate(keyframes, { duration, easing });
      if (anim) {
        const rec = { anim, x0: nx, y0: ny, vx0: vx, vy0: vy, dur, bounce, axis, owner };
        flipState.set(t, rec);
        trackOwned(owner, t);
        const done = () => {
          if (flipState.get(t) === rec) {
            flipState.delete(t);
            untrackOwned(owner, t);
          }
        };
        anim.onfinish = done;
        anim.oncancel = done;
      }
    }
    for (const [t, owner] of enters) {
      cancelEnter(t);
      const anim = t.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
      if (anim) {
        const rec = { anim, owner };
        enterAnims.set(t, rec);
        trackOwned(owner, t);
        const done = () => {
          if (enterAnims.get(t) === rec) {
            enterAnims.delete(t);
            untrackOwned(owner, t);
          }
        };
        anim.onfinish = done;
        anim.oncancel = done;
      }
    }
    for (const { parent, ch, x, y, w, h, cellWidths, sel, poses } of exits) {
      const ghost = ch.cloneNode(true);
      if (!ghost || typeof ghost.animate !== "function") continue;
      scrubGhost(ghost);
      ghost.__bwGhost = true;
      ghost.inert = true;
      ghost.setAttribute?.("aria-hidden", "true");
      const gs = ghost.style;
      if (!sel) {
        gs?.setProperty?.("translate", "none");
        gs?.setProperty?.("transform", "none");
      }
      gs?.setProperty?.("position", "absolute");
      gs?.setProperty?.("left", `${x.toFixed(2)}px`);
      gs?.setProperty?.("top", `${y.toFixed(2)}px`);
      gs?.setProperty?.("width", `${w.toFixed(2)}px`);
      gs?.setProperty?.("height", `${h.toFixed(2)}px`);
      gs?.setProperty?.("margin", "0");
      gs?.setProperty?.("box-sizing", "border-box");
      gs?.setProperty?.("pointer-events", "none");
      if (cellWidths && ghost.children) {
        gs?.setProperty?.("display", "table");
        gs?.setProperty?.("table-layout", "fixed");
        const n = Math.min(cellWidths.length, ghost.children.length);
        for (let k = 0; k < n; k++) {
          const cs = ghost.children[k].style;
          cs?.setProperty?.("width", `${cellWidths[k].toFixed(2)}px`);
          cs?.setProperty?.("box-sizing", "border-box");
        }
      }
      if (sel && poses) {
        const gts = targetsOf(ghost, sel);
        for (let k = 0; k < gts.length; k++) {
          if (poses[k]) gts[k]?.style?.setProperty?.("translate", `${poses[k][0].toFixed(2)}px ${poses[k][2].toFixed(2)}px`);
        }
      }
      parent.appendChild(ghost);
      const anim = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: "ease-out", fill: "forwards" });
      if (!anim) { ghost.parentNode?.removeChild?.(ghost); continue; }
      const pp = pinnedParents.get(parent);
      if (pp) pp.count++;
      const rec = { ghost, anim, parent };
      exitGhosts.add(rec);
      const done = () => { if (exitGhosts.has(rec)) removeGhost(rec); };
      anim.onfinish = done;
      anim.oncancel = done;
    }
    for (const { parent } of pinParents) {
      const pp = pinnedParents.get(parent);
      if (pp && pp.count === 0) {
        pinnedParents.delete(parent);
        restoreParentPos(parent, pp);
      }
    }
  }

  function stop() {
    setNeedFrame(false);
    clearAims();
    for (const t of [...flipState.keys()]) clearFlip(t);
    for (const t of [...enterAnims.keys()]) cancelEnter(t);
    ownedBy.clear();
    for (const rec of [...exitGhosts]) removeGhost(rec);
  }

  return { measure, clearAims, setNeedFrame, flipCapture, flipPlay, stop };
}
