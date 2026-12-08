// Geometry for 円罫.
// World space matches the canvas: x right, y down.
// Circle angles use atan2 (0 at +x, increasing clockwise on screen).

export const TAU = Math.PI * 2;

export function normAng(a) {
  let x = a % TAU;
  if (x < 0) x += TAU;
  return x;
}

export function parseColor(input) {
  if (typeof input !== "string") return null;
  let s = input.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(s)) s = s.split("").map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(s)) return null;
  const r = parseInt(s.slice(0, 2), 16);
  const g = parseInt(s.slice(2, 4), 16);
  const b = parseInt(s.slice(4, 6), 16);
  const a = s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
  const hex6 = `#${s.slice(0, 6).toUpperCase()}`;
  const hex8 = `#${s.slice(0, 6).toUpperCase()}${Math.round(a * 255).toString(16).padStart(2, "0").toUpperCase()}`;
  return {
    r, g, b, a,
    hex6,
    hex8,
    hex: a === 1 ? hex6 : hex8,
    css: a === 1 ? hex6 : `rgba(${r}, ${g}, ${b}, ${round4(a)})`,
  };
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function intersectCircleCircle(c1, c2) {
  const dx = c2.cx - c1.cx;
  const dy = c2.cy - c1.cy;
  const d = Math.hypot(dx, dy);
  if (d < 1e-8) return [];
  if (d > c1.r + c2.r + 1e-5) return [];
  if (d < Math.abs(c1.r - c2.r) - 1e-5) return [];
  const a = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d);
  const h2 = c1.r * c1.r - a * a;
  if (h2 < -1e-5) return [];
  const h = Math.sqrt(Math.max(0, h2));
  const xm = c1.cx + (a * dx) / d;
  const ym = c1.cy + (a * dy) / d;
  if (h < 1e-6) return [{ x: xm, y: ym }];
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  return [
    { x: xm + rx, y: ym + ry },
    { x: xm - rx, y: ym - ry },
  ];
}

export function intersectCircleSegment(c, l) {
  const dx = l.x2 - l.x1;
  const dy = l.y2 - l.y1;
  const fx = l.x1 - c.cx;
  const fy = l.y1 - c.cy;
  const A = dx * dx + dy * dy;
  if (A < 1e-12) return [];
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - c.r * c.r;
  let disc = B * B - 4 * A * C;
  if (disc < -1e-6) return [];
  disc = Math.max(0, disc);
  const s = Math.sqrt(disc);
  const out = [];
  for (const raw of [(-B - s) / (2 * A), (-B + s) / (2 * A)]) {
    if (raw < -1e-5 || raw > 1 + 1e-5) continue;
    const t = Math.min(1, Math.max(0, raw));
    out.push({ t, x: l.x1 + t * dx, y: l.y1 + t * dy });
  }
  if (out.length === 2 && Math.hypot(out[0].x - out[1].x, out[0].y - out[1].y) < 0.05) return [out[0]];
  return out;
}

export function intersectSegments(a, b) {
  const d1x = a.x2 - a.x1;
  const d1y = a.y2 - a.y1;
  const d2x = b.x2 - b.x1;
  const d2y = b.y2 - b.y1;
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-10) return null;
  const ox = b.x1 - a.x1;
  const oy = b.y1 - a.y1;
  const t = (ox * d2y - oy * d2x) / den;
  const u = (ox * d1y - oy * d1x) / den;
  if (t < -1e-5 || t > 1 + 1e-5 || u < -1e-5 || u > 1 + 1e-5) return null;
  const tt = Math.min(1, Math.max(0, t));
  return { t: tt, u: Math.min(1, Math.max(0, u)), x: a.x1 + tt * d1x, y: a.y1 + tt * d1y };
}

function ccKey(a, b, p) {
  const [c1, c2] = a.id < b.id ? [a, b] : [b, a];
  const cross = (c2.cx - c1.cx) * (p.y - c1.cy) - (c2.cy - c1.cy) * (p.x - c1.cx);
  const side = Math.abs(cross) < 1e-3 ? "T" : cross > 0 ? "L" : "R";
  return `cc:${c1.id}:${c2.id}:${side}`;
}

function clKey(c, l, p) {
  const dx = l.x2 - l.x1;
  const dy = l.y2 - l.y1;
  const dot = dx * (p.x - c.cx) + dy * (p.y - c.cy);
  const side = Math.abs(dot) < 1e-3 ? "T" : dot > 0 ? "P" : "N";
  return `cl:${c.id}:${l.id}:${side}`;
}

function llKey(a, b) {
  const [i, j] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
  return `ll:${i}:${j}`;
}

function dedupeCircleSplits(splits) {
  const sorted = splits
    .map((s) => ({ ...s, angle: normAng(s.angle) }))
    .sort((a, b) => a.angle - b.angle);
  const out = [];
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 0.35;
  for (const s of sorted) {
    if (out.some((p) => near(p, s))) continue;
    out.push(s);
  }
  if (out.length >= 2 && near(out[0], out[out.length - 1])) out.pop();
  return out;
}

function arcPoint(cx, cy, r, a) {
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

export function analyze(primitives, hiddenIds = new Set()) {
  const circles = primitives.filter((p) => p.type === "circle" && p.r > 0.5);
  const lines = primitives.filter((p) => p.type === "line" && Math.hypot(p.x2 - p.x1, p.y2 - p.y1) > 0.5);
  const circleSplits = new Map(circles.map((c) => [c.id, []]));
  const lineSplits = new Map(lines.map((l) => [l.id, []]));

  const addCircleSplit = (c, x, y, key) => {
    circleSplits.get(c.id).push({
      angle: Math.atan2(y - c.cy, x - c.cx),
      key, x, y,
    });
  };
  const addLineSplit = (l, t, x, y, key) => {
    if (t <= 0.003 || t >= 0.997) return;
    if (Math.hypot(x - l.x1, y - l.y1) < 0.4 || Math.hypot(x - l.x2, y - l.y2) < 0.4) return;
    lineSplits.get(l.id).push({ t, key, x, y });
  };

  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      for (const p of intersectCircleCircle(circles[i], circles[j])) {
        const key = ccKey(circles[i], circles[j], p);
        addCircleSplit(circles[i], p.x, p.y, key);
        addCircleSplit(circles[j], p.x, p.y, key);
      }
    }
  }
  for (const c of circles) {
    for (const l of lines) {
      for (const hit of intersectCircleSegment(c, l)) {
        const key = clKey(c, l, hit);
        addCircleSplit(c, hit.x, hit.y, key);
        addLineSplit(l, hit.t, hit.x, hit.y, key);
      }
    }
  }
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const hit = intersectSegments(lines[i], lines[j]);
      if (!hit) continue;
      const key = llKey(lines[i], lines[j]);
      addLineSplit(lines[i], hit.t, hit.x, hit.y, key);
      addLineSplit(lines[j], hit.u, hit.x, hit.y, key);
    }
  }

  const edges = [];

  for (const c of circles) {
    const splits = dedupeCircleSplits(circleSplits.get(c.id));
    if (splits.length < 2) {
      edges.push({
        id: `circ:${c.id}`,
        type: "circle",
        primitiveId: c.id,
        cx: c.cx, cy: c.cy, r: c.r,
        mx: c.cx + c.r, my: c.cy,
        len: TAU * c.r,
      });
      continue;
    }
    for (let i = 0; i < splits.length; i++) {
      const s0 = splits[i];
      const s1 = splits[(i + 1) % splits.length];
      const sweep = normAng(s1.angle - s0.angle);
      if (sweep < 1e-4) continue;
      const mid = arcPoint(c.cx, c.cy, c.r, s0.angle + sweep / 2);
      edges.push({
        id: `arc:${c.id}:${s0.key}->${s1.key}`,
        type: "arc",
        primitiveId: c.id,
        cx: c.cx, cy: c.cy, r: c.r,
        a0: s0.angle,
        a1: s1.angle,
        sweep,
        x0: s0.x, y0: s0.y,
        x1: s1.x, y1: s1.y,
        mx: mid.x, my: mid.y,
        len: c.r * sweep,
      });
    }
  }

  for (const l of lines) {
    const splits = lineSplits.get(l.id).slice().sort((a, b) => a.t - b.t);
    const pts = [{ t: 0, key: `ep:${l.id}:0`, x: l.x1, y: l.y1 }];
    for (const s of splits) {
      const prev = pts[pts.length - 1];
      if (Math.hypot(prev.x - s.x, prev.y - s.y) < 0.35) continue;
      pts.push(s);
    }
    const end = { t: 1, key: `ep:${l.id}:1`, x: l.x2, y: l.y2 };
    if (Math.hypot(pts[pts.length - 1].x - end.x, pts[pts.length - 1].y - end.y) >= 0.35) pts.push(end);
    else pts[pts.length - 1] = end;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 0.35) continue;
      edges.push({
        id: `seg:${l.id}:${a.key}->${b.key}`,
        type: "segment",
        primitiveId: l.id,
        x0: a.x, y0: a.y, x1: b.x, y1: b.y,
        mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2,
        len,
      });
    }
  }

  for (const e of edges) e.hidden = hiddenIds.has(e.id);
  const faces = findFaces(edges.filter((e) => !e.hidden));
  return { edges, faces };
}

function findFaces(edges) {
  const nodes = [];
  const addNode = (x, y) => {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if ((n.x - x) ** 2 + (n.y - y) ** 2 <= 0.3 ** 2) return i;
    }
    nodes.push({ x, y, outs: [] });
    return nodes.length - 1;
  };

  const halfs = [];
  const addHalf = (from, to, edge, rev, ang) => {
    const h = { from, to, edge, rev, ang, twin: -1 };
    halfs.push(h);
    nodes[from].outs.push(halfs.length - 1);
    return halfs.length - 1;
  };

  for (const e of edges) {
    if (e.type === "circle") continue;
    if (e.type === "segment") {
      const i0 = addNode(e.x0, e.y0);
      const i1 = addNode(e.x1, e.y1);
      if (i0 === i1) continue;
      const ang = Math.atan2(e.y1 - e.y0, e.x1 - e.x0);
      const h0 = addHalf(i0, i1, e, false, ang);
      const h1 = addHalf(i1, i0, e, true, ang + Math.PI);
      halfs[h0].twin = h1;
      halfs[h1].twin = h0;
    } else if (e.type === "arc") {
      const i0 = addNode(e.x0, e.y0);
      const i1 = addNode(e.x1, e.y1);
      if (i0 === i1 && e.sweep < TAU - 0.05) continue;
      const h0 = addHalf(i0, i1, e, false, e.a0 + Math.PI / 2);
      const h1 = addHalf(i1, i0, e, true, e.a1 - Math.PI / 2);
      halfs[h0].twin = h1;
      halfs[h1].twin = h0;
    }
  }

  const pos = new Map();
  for (const n of nodes) {
    n.outs.sort((a, b) => normAng(halfs[a].ang) - normAng(halfs[b].ang));
    n.outs.forEach((hi, i) => pos.set(hi, i));
  }

  const visited = new Set();
  const faces = [];

  const nextOf = (h) => {
    const he = halfs[h];
    const n = nodes[he.to];
    const i = pos.get(he.twin);
    if (i === undefined || n.outs.length === 0) return -1;
    // Previous edge in clockwise order: the bounded minimal face stays positive
    // in y-down shoelace, instead of the walk sliding out to the union boundary.
    return n.outs[(i - 1 + n.outs.length) % n.outs.length];
  };

  for (let start = 0; start < halfs.length; start++) {
    if (visited.has(start)) continue;
    const loop = [];
    const local = new Set();
    let h = start;
    let closed = false;
    for (let guard = 0; guard <= halfs.length; guard++) {
      if (local.has(h)) {
        closed = h === start && loop.length > 0;
        break;
      }
      local.add(h);
      loop.push(h);
      const n = nextOf(h);
      if (n < 0) break;
      h = n;
    }
    for (const id of loop) visited.add(id);
    if (!closed) continue;
    const parts = loop.map((hi) => ({ edge: halfs[hi].edge, rev: halfs[hi].rev }));
    const pts = traceParts(parts);
    const area = signedArea(pts);
    // Y-down shoelace is positive for clockwise walks, which keep the
    // bounded interior on the right. The opposite walk is the outside.
    if (area < 0.08) continue;
    faces.push({
      kind: "loop",
      area,
      signed: area,
      parts,
      pts,
    });
  }

  for (const e of edges) {
    if (e.type !== "circle") continue;
    faces.push({
      kind: "circle",
      area: Math.PI * e.r * e.r,
      signed: Math.PI * e.r * e.r,
      cx: e.cx, cy: e.cy, r: e.r,
      primitiveId: e.primitiveId,
      parts: [{ edge: e, rev: false }],
      pts: null,
    });
  }
  return faces;
}

export function facesOf(edges) {
  return findFaces(edges || []);
}

export function snapshotFaces(faces) {
  return (faces || []).map((face) => {
    if (face.kind === "circle") {
      return { kind: "circle", cx: face.cx, cy: face.cy, r: face.r };
    }
    return {
      kind: "loop",
      pts: (face.pts || []).map((p) => ({ x: p.x, y: p.y })),
      parts: (face.parts || []).map((part) => {
        const edge = part.edge;
        if (edge.type === "segment") {
          return { type: "segment", rev: !!part.rev, x0: edge.x0, y0: edge.y0, x1: edge.x1, y1: edge.y1 };
        }
        if (edge.type === "arc") {
          return {
            type: "arc", rev: !!part.rev,
            cx: edge.cx, cy: edge.cy, r: edge.r, a0: edge.a0, sweep: edge.sweep,
            x0: edge.x0, y0: edge.y0, x1: edge.x1, y1: edge.y1,
          };
        }
        return null;
      }).filter(Boolean),
    };
  }).filter((face) => face.kind === "circle" || face.parts.length);
}

export function restoreFaces(loops) {
  return (loops || []).map((loop) => {
    if (loop.kind === "circle") {
      return { kind: "circle", cx: Number(loop.cx) || 0, cy: Number(loop.cy) || 0, r: Number(loop.r) || 0 };
    }
    return {
      kind: "loop",
      pts: (loop.pts || []).map((p) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 })),
      parts: (loop.parts || []).map((part) => ({ rev: !!part.rev, edge: { ...part } })),
    };
  }).filter((face) => (face.kind === "circle" ? face.r > 0 : face.parts.length > 0 && face.pts.length >= 3));
}

function traceParts(parts) {
  const pts = [];
  const push = (x, y) => {
    const last = pts[pts.length - 1];
    if (last && Math.hypot(last.x - x, last.y - y) < 1e-5) return;
    pts.push({ x, y });
  };
  for (const part of parts) {
    const e = part.edge;
    if (e.type === "segment") {
      if (part.rev) {
        push(e.x1, e.y1);
        push(e.x0, e.y0);
      } else {
        push(e.x0, e.y0);
        push(e.x1, e.y1);
      }
    } else if (e.type === "arc") {
      const sweep = part.rev ? -e.sweep : e.sweep;
      const start = part.rev ? normAng(e.a0 + e.sweep) : e.a0;
      const n = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
      for (let i = 0; i <= n; i++) {
        const p = arcPoint(e.cx, e.cy, e.r, start + (sweep * i) / n);
        push(p.x, p.y);
      }
    }
  }
  return pts;
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function pointInLoop(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const yi = pts[i].y;
    const yj = pts[j].y;
    if ((yi > y) === (yj > y)) continue;
    const xi = pts[i].x;
    const xj = pts[j].x;
    const xCross = ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (x < xCross) inside = !inside;
  }
  return inside;
}

export function isFilled(faces, x, y, punchHoles) {
  let n = 0;
  for (const face of faces) {
    let inside = false;
    if (face.kind === "circle") {
      inside = (x - face.cx) ** 2 + (y - face.cy) ** 2 < face.r ** 2 - 1e-6;
    } else if (face.pts && face.pts.length >= 3) {
      inside = pointInLoop(face.pts, x, y);
    }
    if (inside) n++;
  }
  if (n === 0) return false;
  return punchHoles ? n % 2 === 1 : n > 0;
}

export function collectMagnetTargets(shapes, { skipPrimitiveIds = null } = {}) {
  const skip = skipPrimitiveIds instanceof Set ? skipPrimitiveIds : new Set(skipPrimitiveIds || []);
  const points = [{ x: 0, y: 0, kind: "origin", label: "キャンバス中心" }];
  const prims = [];
  for (const shape of shapes) {
    if (shape.visible === false) continue;
    for (const p of shape.primitives || []) prims.push(p);
  }
  const circles = [];
  const lines = [];
  for (const p of prims) {
    if (skip.has(p.id)) continue;
    if (p.type === "circle" && p.r > 0) {
      points.push({ x: p.cx, y: p.cy, kind: "center", label: "円の中心", primitiveId: p.id });
      circles.push(p);
    } else if (p.type === "line") {
      points.push({ x: p.x1, y: p.y1, kind: "endpoint", label: "線の端", primitiveId: p.id });
      points.push({ x: p.x2, y: p.y2, kind: "endpoint", label: "線の端", primitiveId: p.id });
      lines.push(p);
    }
  }
  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      for (const p of intersectCircleCircle(circles[i], circles[j])) {
        points.push({ x: p.x, y: p.y, kind: "node", label: "交点" });
      }
    }
  }
  for (const c of circles) {
    for (const l of lines) {
      for (const p of intersectCircleSegment(c, l)) {
        points.push({ x: p.x, y: p.y, kind: "node", label: "交点" });
      }
    }
  }
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const p = intersectSegments(lines[i], lines[j]);
      if (p) points.push({ x: p.x, y: p.y, kind: "node", label: "交点" });
    }
  }
  return { points, circles };
}

const POINT_KINDS = new Set(["origin", "center", "node", "endpoint"]);

function consider(best, cand) {
  if (!cand) return best;
  if (!best) return cand;
  if (cand.d < best.d - 1e-6) return cand;
  if (Math.abs(cand.d - best.d) <= 1e-6 && POINT_KINDS.has(cand.kind) && !POINT_KINDS.has(best.kind)) return cand;
  return best;
}

export function snapPoint(x, y, opts) {
  const magnet = opts.magnet || {};
  const zoom = opts.zoom || 1;
  const threshold = (magnet.px ?? 16) / zoom;
  let best = null;
  if (magnet.on) {
    const targets = opts.targets || { points: [], circles: [] };
    if (magnet.origin !== false || magnet.center !== false || magnet.node !== false) {
      for (const p of targets.points || []) {
        if (p.kind === "origin" && magnet.origin === false) continue;
        if (p.kind === "center" && magnet.center === false) continue;
        if ((p.kind === "node" || p.kind === "endpoint") && magnet.node === false) continue;
        const d = Math.hypot(p.x - x, p.y - y);
        if (d <= threshold) best = consider(best, { ...p, d });
      }
    }
    if (magnet.edge !== false) {
      for (const c of targets.circles || []) {
        const dx = x - c.cx;
        const dy = y - c.cy;
        const dist = Math.hypot(dx, dy);
        if (dist < 1e-6) continue;
        const gap = Math.abs(dist - c.r);
        if (gap <= threshold) {
          best = consider(best, {
            x: c.cx + (dx / dist) * c.r,
            y: c.cy + (dy / dist) * c.r,
            d: gap,
            kind: "edge",
            label: "円の縁",
            primitiveId: c.id,
          });
        }
      }
      best = consider(best, tangentCandidate(x, y, opts.moving, targets.circles || [], threshold));
    }
  }
  if (best) {
    return {
      x: best.x, y: best.y,
      kind: best.kind, label: best.label,
      primitiveId: best.primitiveId,
      snapped: true, source: "magnet",
    };
  }
  if (opts.gridOn && opts.grid > 0) {
    const gx = Math.round(x / opts.grid) * opts.grid;
    const gy = Math.round(y / opts.grid) * opts.grid;
    return { x: gx, y: gy, kind: "grid", label: "グリッド", snapped: true, source: "grid" };
  }
  return { x, y, kind: "free", label: "", snapped: false, source: "free" };
}

function tangentCandidate(x, y, moving, circles, threshold) {
  if (!moving || !circles.length) return null;
  let best = null;
  if (moving.type === "center") {
    const r = moving.r;
    if (!(r > 0)) return null;
    for (const c of circles) {
      const dx = x - c.cx;
      const dy = y - c.cy;
      const dist = Math.hypot(dx, dy);
      if (dist < 1e-6) continue;
      const ux = dx / dist;
      const uy = dy / dist;
      for (const targetDist of [c.r + r, Math.abs(c.r - r)]) {
        if (targetDist < 1e-3) continue;
        const sx = c.cx + ux * targetDist;
        const sy = c.cy + uy * targetDist;
        const d = Math.hypot(sx - x, sy - y);
        if (d <= threshold) {
          best = consider(best, {
            x: sx, y: sy, d,
            kind: "tangent",
            label: "円の縁に接する",
            primitiveId: c.id,
          });
        }
      }
    }
  } else if (moving.type === "radius") {
    const ang = Math.atan2(y - moving.cy, x - moving.cx);
    const cur = Math.hypot(x - moving.cx, y - moving.cy);
    for (const c of circles) {
      const dist = Math.hypot(moving.cx - c.cx, moving.cy - c.cy);
      for (const rad of [dist + c.r, Math.abs(dist - c.r)]) {
        if (rad < 1e-3) continue;
        const d = Math.abs(cur - rad);
        if (d > threshold) continue;
        best = consider(best, {
          x: moving.cx + Math.cos(ang) * rad,
          y: moving.cy + Math.sin(ang) * rad,
          d,
          kind: "tangent",
          label: "円の縁に接する",
          primitiveId: c.id,
        });
      }
    }
  }
  return best;
}

export function shapeBounds(primitives) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  };
  for (const p of primitives) {
    if (p.type === "circle") {
      add(p.cx - p.r, p.cy - p.r);
      add(p.cx + p.r, p.cy + p.r);
    } else if (p.type === "line") {
      add(p.x1, p.y1); add(p.x2, p.y2);
    }
  }
  if (!Number.isFinite(x0)) return null;
  return { x0, y0, x1, y1 };
}
