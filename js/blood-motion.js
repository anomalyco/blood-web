// blood-motion.js — pre-paint layout measurement (`v.follow`) and `rAF` spring stepping.
export function createMotion(host) {
  let rafId = 0;
  let lastTs = 0;
  let active = false;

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

  function measure(aims) {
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
    } else if (!active && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
      lastTs = 0;
    }
  }

  function stop() {
    setNeedFrame(false);
  }

  return { measure, setNeedFrame, stop };
}