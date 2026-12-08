import { facesOf, isFilled, normAng } from "./geometry.js";

const TAU = Math.PI * 2;
const INK = "#1c1916";
const ACCENT = "#c4472f";
const PAPER = "#efe8dc";

export function render(ctx, view) {
  const { width, height, dpr } = view;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!view.exportMode) {
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, width, height);
  }

  withWorld(ctx, view, () => {
    drawImage(ctx, view);
    if (!view.exportMode && view.doc.showGrid) drawGrid(ctx, view);
    if (!view.exportMode) drawOrigin(ctx, view);
    for (const shape of view.doc.shapes) {
      if (shape.visible === false) continue;
      drawFill(ctx, shape);
    }
    if (!view.exportMode) drawSelectionFill(ctx, view);
    for (const shape of view.doc.shapes) {
      if (shape.visible === false) continue;
      drawEdges(ctx, view, shape);
    }
    if (!view.exportMode) {
      drawMagnetTarget(ctx, view);
      drawDraft(ctx, view);
      drawHandles(ctx, view);
    }
  });

  if (!view.exportMode) drawMagnetLabel(ctx, view);
}

export function hitTest(view, x, y) {
  const doc = view.doc;
  const k = view.cam.k || 1;
  const tol = 8 / k;
  const handleR = 9 / k;
  const shapes = [...doc.shapes].filter((s) => s.visible !== false).reverse();

  if (view.tool === "image") {
    const imageHit = hitImage(doc, x, y, handleR);
    if (imageHit) return imageHit;
  }

  if (view.tool === "select") {
    for (const shape of shapes) {
      for (const prim of shape.primitives) {
        for (const handle of handlePoints(prim)) {
          if (Math.hypot(handle.x - x, handle.y - y) <= handleR) {
            return { type: "handle", handle: handle.handle, shapeId: shape.id, primitiveId: prim.id };
          }
        }
      }
    }
  }

  if (view.tool === "select" || view.tool === "edge") {
    let best = null;
    for (const shape of shapes) {
      for (const edge of shape._edges || []) {
        if (edge.hidden && !doc.showHidden) continue;
        const d = distanceToEdge(edge, x, y);
        if (d <= tol && (!best || d < best.d)) best = { d, edge, shape };
      }
    }
    if (best) {
      return {
        type: "edge",
        shapeId: best.shape.id,
        edgeId: best.edge.id,
        primitiveId: best.edge.primitiveId,
        hidden: !!best.edge.hidden,
      };
    }
  }

  if (view.tool === "select") {
    for (const shape of shapes) {
      if (!shape.fillOn) continue;
      if (covers(shape, x, y)) {
        return { type: "fill", shapeId: shape.id };
      }
    }
    const imageHit = hitImage(doc, x, y, handleR);
    if (imageHit) return { type: "image" };
  }

  return null;
}

export function facesToPath(faces) {
  return (faces || []).map(faceToPath).filter(Boolean).join(" ");
}

export function edgeToPath(edge) {
  if (edge.type === "segment") return `M ${n(edge.x0)} ${n(edge.y0)} L ${n(edge.x1)} ${n(edge.y1)}`;
  if (edge.type === "circle") {
    return `M ${n(edge.cx + edge.r)} ${n(edge.cy)} A ${n(edge.r)} ${n(edge.r)} 0 1 1 ${n(edge.cx - edge.r)} ${n(edge.cy)} A ${n(edge.r)} ${n(edge.r)} 0 1 1 ${n(edge.cx + edge.r)} ${n(edge.cy)}`;
  }
  const end = polar(edge.cx, edge.cy, edge.r, edge.a0 + edge.sweep);
  const large = edge.sweep > Math.PI ? 1 : 0;
  return `M ${n(edge.x0)} ${n(edge.y0)} A ${n(edge.r)} ${n(edge.r)} 0 ${large} 1 ${n(end.x)} ${n(end.y)}`;
}

function faceToPath(face) {
  if (face.kind === "circle") {
    return `M ${n(face.cx + face.r)} ${n(face.cy)} A ${n(face.r)} ${n(face.r)} 0 1 1 ${n(face.cx - face.r)} ${n(face.cy)} A ${n(face.r)} ${n(face.r)} 0 1 1 ${n(face.cx + face.r)} ${n(face.cy)}`;
  }
  let d = "";
  let moved = false;
  for (const part of face.parts) {
    const edge = part.edge;
    if (edge.type === "segment") {
      const x0 = part.rev ? edge.x1 : edge.x0;
      const y0 = part.rev ? edge.y1 : edge.y0;
      const x1 = part.rev ? edge.x0 : edge.x1;
      const y1 = part.rev ? edge.y0 : edge.y1;
      d += moved ? ` L ${n(x0)} ${n(y0)}` : `M ${n(x0)} ${n(y0)}`;
      d += ` L ${n(x1)} ${n(y1)}`;
      moved = true;
    } else if (edge.type === "arc") {
      const sweep = part.rev ? -edge.sweep : edge.sweep;
      const start = part.rev ? normAng(edge.a0 + edge.sweep) : edge.a0;
      const p0 = polar(edge.cx, edge.cy, edge.r, start);
      const p1 = polar(edge.cx, edge.cy, edge.r, start + sweep);
      d += moved ? ` L ${n(p0.x)} ${n(p0.y)}` : `M ${n(p0.x)} ${n(p0.y)}`;
      const large = Math.abs(sweep) > Math.PI ? 1 : 0;
      const sweepFlag = part.rev ? 0 : 1;
      d += ` A ${n(edge.r)} ${n(edge.r)} 0 ${large} ${sweepFlag} ${n(p1.x)} ${n(p1.y)}`;
      moved = true;
    }
  }
  return d ? `${d} Z` : "";
}

function withWorld(ctx, view, draw) {
  const { cam, dpr, width, height } = view;
  ctx.setTransform(
    dpr * cam.k, 0, 0, dpr * cam.k,
    dpr * (width / 2 - cam.x * cam.k),
    dpr * (height / 2 - cam.y * cam.k),
  );
  draw();
}

function drawImage(ctx, view) {
  const image = view.doc.image;
  if (!image || image.visible === false || !view.imageEl) return;
  ctx.save();
  ctx.globalAlpha = image.opacity ?? 0.45;
  ctx.globalCompositeOperation = view.exportMode ? "source-over" : (image.blend || "source-over");
  ctx.drawImage(view.imageEl, image.x, image.y, image.w, image.h);
  ctx.restore();
  if (view.exportMode) return;
  const selected = view.tool === "image" || view.selection?.type === "image";
  if (!selected) return;
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.25 / view.cam.k;
  ctx.setLineDash([5 / view.cam.k, 4 / view.cam.k]);
  ctx.strokeRect(image.x, image.y, image.w, image.h);
  ctx.restore();
}

function drawGrid(ctx, view) {
  const b = visibleBounds(view);
  let step = view.doc.grid || 24;
  while ((b.x1 - b.x0) / step > 180) step *= 2;
  const majorEvery = 4;
  const k = view.cam.k;
  ctx.lineWidth = 1 / k;
  ctx.beginPath();
  ctx.strokeStyle = "rgba(28, 25, 22, 0.08)";
  for (let x = Math.floor(b.x0 / step) * step; x <= b.x1; x += step) {
    if (Math.round(x / step) % majorEvery === 0) continue;
    ctx.moveTo(x, b.y0);
    ctx.lineTo(x, b.y1);
  }
  for (let y = Math.floor(b.y0 / step) * step; y <= b.y1; y += step) {
    if (Math.round(y / step) % majorEvery === 0) continue;
    ctx.moveTo(b.x0, y);
    ctx.lineTo(b.x1, y);
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.strokeStyle = "rgba(28, 25, 22, 0.16)";
  const major = step * majorEvery;
  for (let x = Math.floor(b.x0 / major) * major; x <= b.x1; x += major) {
    ctx.moveTo(x, b.y0);
    ctx.lineTo(x, b.y1);
  }
  for (let y = Math.floor(b.y0 / major) * major; y <= b.y1; y += major) {
    ctx.moveTo(b.x0, y);
    ctx.lineTo(b.x1, y);
  }
  ctx.stroke();
}

function drawOrigin(ctx, view) {
  const k = view.cam.k;
  const hot = view.magnet?.kind === "origin";
  ctx.save();
  ctx.strokeStyle = hot ? ACCENT : "rgba(28, 25, 22, 0.45)";
  ctx.lineWidth = (hot ? 1.6 : 1) / k;
  const arm = (hot ? 16 : 11) / k;
  ctx.beginPath();
  ctx.moveTo(-arm, 0); ctx.lineTo(arm, 0);
  ctx.moveTo(0, -arm); ctx.lineTo(0, arm);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 3.2 / k, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

function fillGroups(shape) {
  if (shape._paintFaces?.length) return shape._paintFaces;
  return shape._faces?.length ? [shape._faces] : [];
}

function covers(shape, x, y) {
  return fillGroups(shape).some((faces) => isFilled(faces, x, y, shape.punch !== false));
}

function drawFill(ctx, shape) {
  if (!shape.fillOn) return;
  const color = cssColor(shape.fill);
  if (!color) return;
  const rule = shape.punch === false ? "nonzero" : "evenodd";
  for (const faces of fillGroups(shape)) {
    if (!faces.length) continue;
    ctx.beginPath();
    for (const face of faces) addFace(ctx, face);
    ctx.fillStyle = color;
    ctx.fill(rule);
  }
}

function selectedEdgeIds(sel) {
  if (sel?.type === "edge") return [sel.edgeId];
  if (sel?.type === "edges") return sel.ids || [];
  return [];
}

function drawSelectionFill(ctx, view) {
  const sel = view.selection;
  const ids = selectedEdgeIds(sel);
  if (ids.length < 2) return;
  const shape = view.doc.shapes.find((s) => s.id === sel.shapeId);
  if (!shape) return;
  const chosen = new Set(ids);
  const edges = (shape._edges || []).filter((e) => chosen.has(e.id) && !e.hidden);
  const faces = facesOf(edges);
  if (!faces.length) return;
  const color = cssColor(shape.fill);
  if (!color) return;
  ctx.save();
  ctx.globalAlpha = 0.4;
  ctx.beginPath();
  for (const face of faces) addFace(ctx, face);
  ctx.fillStyle = color;
  ctx.fill(shape.punch === false ? "nonzero" : "evenodd");
  ctx.restore();
}

function drawEdges(ctx, view, shape) {
  const k = view.cam.k;
  const color = cssColor(shape.stroke) || INK;
  const picked = new Set(view.selection?.shapeId === shape.id ? selectedEdgeIds(view.selection) : []);
  for (const edge of shape._edges || []) {
    const selected = picked.has(edge.id);
    const hovered = view.hover?.type === "edge" && view.hover.edgeId === edge.id;
    if (edge.hidden) {
      if (view.exportMode || !view.doc.showHidden) continue;
      ctx.save();
      ctx.setLineDash([4 / k, 4 / k]);
      ctx.strokeStyle = "rgba(196, 71, 47, 0.55)";
      ctx.lineWidth = 1.25 / k;
      strokeEdge(ctx, edge);
      ctx.restore();
      continue;
    }
    if (!shape.strokeOn && !selected && !hovered) continue;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = selected || hovered ? ACCENT : color;
    ctx.lineWidth = selected || hovered ? Math.max(shape.strokeWidth, 1.25) + 0.8 : shape.strokeWidth;
    strokeEdge(ctx, edge);
    ctx.restore();
  }
}

function drawDraft(ctx, view) {
  const draft = view.draft;
  if (!draft) return;
  const k = view.cam.k;
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.fillStyle = ACCENT;
  ctx.lineWidth = 1.4 / k;
  ctx.setLineDash([5 / k, 4 / k]);
  if (draft.type === "circle") {
    const r = Math.hypot(draft.x - draft.cx, draft.y - draft.cy);
    ctx.beginPath();
    ctx.arc(draft.cx, draft.cy, Math.max(r, 0.5), 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(draft.cx, draft.cy);
    ctx.lineTo(draft.x, draft.y);
    ctx.stroke();
    dot(ctx, draft.cx, draft.cy, 3 / k);
  } else if (draft.type === "line") {
    ctx.beginPath();
    ctx.moveTo(draft.x1, draft.y1);
    ctx.lineTo(draft.x2, draft.y2);
    ctx.stroke();
    ctx.setLineDash([]);
    dot(ctx, draft.x1, draft.y1, 3 / k);
  }
  ctx.restore();
}

function drawMagnetTarget(ctx, view) {
  const magnet = view.magnet;
  if (!magnet || magnet.source !== "magnet") return;
  const k = view.cam.k;
  const prim = findPrimitive(view.doc, magnet.primitiveId);
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.fillStyle = ACCENT;
  ctx.lineWidth = 1.5 / k;
  if (prim?.type === "circle" && (magnet.kind === "edge" || magnet.kind === "tangent" || magnet.kind === "center")) {
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(prim.cx, prim.cy, prim.r, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.beginPath();
  ctx.arc(magnet.x, magnet.y, 5.5 / k, 0, TAU);
  ctx.stroke();
  dot(ctx, magnet.x, magnet.y, 2.2 / k);
  ctx.restore();
}

function drawHandles(ctx, view) {
  if (view.tool !== "select" && view.tool !== "image") return;
  const k = view.cam.k;
  if (view.tool === "select") {
    for (const shape of view.doc.shapes) {
      if (shape.visible === false) continue;
      for (const prim of shape.primitives) {
        const selected = view.selection?.primitiveId === prim.id;
        for (const handle of handlePoints(prim)) {
          drawHandle(ctx, handle.x, handle.y, selected, k);
        }
      }
    }
  }
  const image = view.doc.image;
  if (image?.visible && view.imageEl && (view.tool === "image" || view.selection?.type === "image")) {
    for (const corner of imageCorners(image)) drawHandle(ctx, corner.x, corner.y, true, k);
  }
}

function drawHandle(ctx, x, y, selected, k) {
  ctx.save();
  ctx.fillStyle = selected ? ACCENT : "#fffaf4";
  ctx.strokeStyle = selected ? ACCENT : INK;
  ctx.lineWidth = 1.25 / k;
  ctx.beginPath();
  ctx.arc(x, y, (selected ? 5.5 : 4.2) / k, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawMagnetLabel(ctx, view) {
  const magnet = view.magnet;
  if (!magnet || magnet.source !== "magnet" || !magnet.label) return;
  const p = worldToScreen(view, magnet.x, magnet.y);
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  ctx.font = '12px "WenQuanYi Micro Hei", "Droid Sans Fallback", sans-serif';
  const text = magnet.label;
  const w = ctx.measureText(text).width;
  const x = p.x + 10;
  const y = p.y - 10;
  ctx.fillStyle = ACCENT;
  roundRect(ctx, x, y - 16, w + 12, 20, 6);
  ctx.fill();
  ctx.fillStyle = "#fffaf6";
  ctx.fillText(text, x + 6, y - 2);
}

function addFace(ctx, face) {
  if (face.kind === "circle") {
    ctx.moveTo(face.cx + face.r, face.cy);
    ctx.arc(face.cx, face.cy, face.r, 0, TAU, false);
    return;
  }
  let moved = false;
  for (const part of face.parts) {
    const edge = part.edge;
    if (edge.type === "segment") {
      const x0 = part.rev ? edge.x1 : edge.x0;
      const y0 = part.rev ? edge.y1 : edge.y0;
      const x1 = part.rev ? edge.x0 : edge.x1;
      const y1 = part.rev ? edge.y0 : edge.y1;
      if (!moved) ctx.moveTo(x0, y0);
      else ctx.lineTo(x0, y0);
      ctx.lineTo(x1, y1);
      moved = true;
    } else if (edge.type === "arc") {
      const sweep = part.rev ? -edge.sweep : edge.sweep;
      const start = part.rev ? normAng(edge.a0 + edge.sweep) : edge.a0;
      const p0 = polar(edge.cx, edge.cy, edge.r, start);
      if (!moved) ctx.moveTo(p0.x, p0.y);
      else ctx.lineTo(p0.x, p0.y);
      ctx.arc(edge.cx, edge.cy, edge.r, start, start + sweep, part.rev);
      moved = true;
    }
  }
  ctx.closePath();
}

function strokeEdge(ctx, edge) {
  ctx.beginPath();
  if (edge.type === "segment") {
    ctx.moveTo(edge.x0, edge.y0);
    ctx.lineTo(edge.x1, edge.y1);
  } else if (edge.type === "arc") {
    ctx.arc(edge.cx, edge.cy, edge.r, edge.a0, edge.a0 + edge.sweep, false);
  } else if (edge.type === "circle") {
    ctx.arc(edge.cx, edge.cy, edge.r, 0, TAU);
  }
  ctx.stroke();
}

function handlePoints(prim) {
  if (prim.type === "circle") {
    const a = prim.ha || 0;
    return [
      { handle: "center", x: prim.cx, y: prim.cy },
      { handle: "radius", x: prim.cx + Math.cos(a) * prim.r, y: prim.cy + Math.sin(a) * prim.r },
    ];
  }
  return [
    { handle: "p1", x: prim.x1, y: prim.y1 },
    { handle: "p2", x: prim.x2, y: prim.y2 },
  ];
}

function imageCorners(image) {
  return [
    { x: image.x, y: image.y },
    { x: image.x + image.w, y: image.y },
    { x: image.x, y: image.y + image.h },
    { x: image.x + image.w, y: image.y + image.h },
  ];
}

function hitImage(doc, x, y, handleR) {
  const image = doc.image;
  if (!image?.visible) return null;
  for (const corner of imageCorners(image)) {
    if (Math.hypot(corner.x - x, corner.y - y) <= handleR) return { type: "image", handle: "scale" };
  }
  if (x >= image.x && x <= image.x + image.w && y >= image.y && y <= image.y + image.h) {
    return { type: "image" };
  }
  return null;
}

function distanceToEdge(edge, x, y) {
  if (edge.type === "segment") return distToSegment(x, y, edge.x0, edge.y0, edge.x1, edge.y1);
  const radial = Math.abs(Math.hypot(x - edge.cx, y - edge.cy) - edge.r);
  if (edge.type === "circle") return radial;
  const ang = Math.atan2(y - edge.cy, x - edge.cx);
  if (normAng(ang - edge.a0) <= edge.sweep + 1e-3) return radial;
  return Math.min(Math.hypot(x - edge.x0, y - edge.y0), Math.hypot(x - edge.x1, y - edge.y1));
}

function distToSegment(x, y, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-8) return Math.hypot(x - x0, y - y0);
  const t = Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / len2));
  return Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy));
}

function visibleBounds(view) {
  const hw = view.width / 2 / view.cam.k;
  const hh = view.height / 2 / view.cam.k;
  return {
    x0: view.cam.x - hw,
    y0: view.cam.y - hh,
    x1: view.cam.x + hw,
    y1: view.cam.y + hh,
  };
}

function worldToScreen(view, x, y) {
  return {
    x: (x - view.cam.x) * view.cam.k + view.width / 2,
    y: (y - view.cam.y) * view.cam.k + view.height / 2,
  };
}

function findPrimitive(doc, id) {
  if (!id) return null;
  for (const shape of doc.shapes) {
    const prim = shape.primitives.find((p) => p.id === id);
    if (prim) return prim;
  }
  return null;
}

function cssColor(input) {
  if (typeof input !== "string") return null;
  let s = input.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(s)) s = s.split("").map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(s)) return null;
  const r = parseInt(s.slice(0, 2), 16);
  const g = parseInt(s.slice(2, 4), 16);
  const b = parseInt(s.slice(4, 6), 16);
  const a = s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
  return a === 1 ? `#${s.slice(0, 6)}` : `rgba(${r}, ${g}, ${b}, ${Math.round(a * 1000) / 1000})`;
}

function polar(cx, cy, r, a) {
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

function dot(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function n(v) {
  return (Math.round(v * 100) / 100).toString();
}
