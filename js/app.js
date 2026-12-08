import { analyze, collectMagnetTargets, facesOf, parseColor, restoreFaces, snapshotFaces, snapPoint } from "./geometry.js";
import { edgeToPath, facesToPath, hitTest, render } from "./render.js";

const PRESETS = ["#1C1916", "#C4472F", "#1F4E79", "#2C6B4A", "#C48A2A", "#F4EFE4"];
const FILLS = ["#C4472F", "#1F4E79", "#2C6B4A", "#C48A2A", "#5C4B8A"];

const S = {
  doc: null,
  cam: { x: 0, y: 0, k: 1 },
  imageSrc: null,
  imageEl: null,
  tool: "select",
  selection: null,
  hover: null,
  draft: null,
  drag: null,
  magnetHit: null,
  space: false,
  history: [],
  future: [],
  viewW: 1,
  viewH: 1,
  dpr: 1,
  pointer: null,
};

const board = document.getElementById("board");
const ctx = board.getContext("2d");

function $(id) { return document.getElementById(id); }

function clamp(n, a, b) { return Math.min(b, Math.max(a, n)); }

function uid(doc, prefix) {
  const id = `${prefix}${doc.nextId++}`;
  return id;
}

function blankShape(doc, name, fill) {
  return {
    id: uid(doc, "s"),
    name,
    visible: true,
    fillOn: true,
    fill: fill || FILLS[doc.shapes.length % FILLS.length],
    punch: true,
    strokeOn: true,
    stroke: "#1C1916",
    strokeWidth: 1.75,
    hidden: [],
    fillEdges: null,
    paints: [],
    primitives: [],
  };
}

function freshDoc(prev) {
  const doc = {
    version: 1,
    name: "無題",
    nextId: 1,
    grid: prev?.grid ?? 24,
    snap: prev?.snap ?? true,
    showGrid: prev?.showGrid ?? true,
    showHidden: prev?.showHidden ?? true,
    magnet: {
      on: true, px: 16, origin: true, center: true, edge: true, node: true,
      ...(prev?.magnet || {}),
    },
    activeShapeId: null,
    shapes: [],
    image: null,
  };
  const shape = blankShape(doc, "図形 1", "#C4472F");
  doc.shapes.push(shape);
  doc.activeShapeId = shape.id;
  return doc;
}

function clonePaint(paint) {
  return {
    id: paint.id,
    loops: (paint.loops || []).map((loop) => ({
      ...loop,
      pts: loop.pts ? loop.pts.map((p) => ({ ...p })) : undefined,
      parts: loop.parts ? loop.parts.map((part) => ({ ...part })) : undefined,
    })),
  };
}

function offsetPaint(paint, dx, dy) {
  const slide = (n, d) => (Number.isFinite(n) ? n + d : n);
  const next = clonePaint(paint);
  for (const loop of next.loops) {
    if (loop.kind === "circle") { loop.cx = slide(loop.cx, dx); loop.cy = slide(loop.cy, dy); }
    for (const p of loop.pts || []) { p.x = slide(p.x, dx); p.y = slide(p.y, dy); }
    for (const part of loop.parts || []) {
      if ("x0" in part) { part.x0 = slide(part.x0, dx); part.y0 = slide(part.y0, dy); part.x1 = slide(part.x1, dx); part.y1 = slide(part.y1, dy); }
      if ("cx" in part) { part.cx = slide(part.cx, dx); part.cy = slide(part.cy, dy); }
    }
  }
  return next;
}

function cloneDoc(doc) {
  return {
    version: 1,
    name: doc.name,
    nextId: doc.nextId,
    grid: doc.grid,
    snap: doc.snap,
    showGrid: doc.showGrid,
    showHidden: doc.showHidden,
    magnet: { ...doc.magnet },
    activeShapeId: doc.activeShapeId,
    image: doc.image ? { ...doc.image } : null,
    shapes: doc.shapes.map((s) => ({
      id: s.id,
      name: s.name,
      visible: s.visible,
      fillOn: s.fillOn,
      fill: s.fill,
      punch: s.punch,
      strokeOn: s.strokeOn,
      stroke: s.stroke,
      strokeWidth: s.strokeWidth,
      hidden: [...(s.hidden || [])],
      fillEdges: Array.isArray(s.fillEdges) ? [...s.fillEdges] : null,
      paints: (s.paints || []).map(clonePaint),
      primitives: s.primitives.map((p) => ({ ...p })),
    })),
  };
}

function shapeById(id) {
  return S.doc.shapes.find((s) => s.id === id) || null;
}

function activeShape() {
  return shapeById(S.doc.activeShapeId) || S.doc.shapes[0] || null;
}

function rematchIds(wanted, marks, probed) {
  const live = new Set(probed.edges.map((e) => e.id));
  const next = new Set([...wanted].filter((id) => live.has(id)));
  for (const mark of marks) {
    if (!wanted.has(mark.id) || next.has(mark.id)) continue;
    let best = null;
    let bestD = Infinity;
    for (const edge of probed.edges) {
      if (next.has(edge.id) || edge.primitiveId !== mark.primitiveId || edge.type !== mark.type) continue;
      const d = Math.hypot(edge.mx - mark.mx, edge.my - mark.my);
      if (d < bestD) { bestD = d; best = edge; }
    }
    if (best && bestD <= Math.max(8, (mark.len || 0) * 0.55)) next.add(best.id);
  }
  return next;
}

function edgeMark(edge) {
  return { id: edge.id, type: edge.type, primitiveId: edge.primitiveId, mx: edge.mx, my: edge.my, len: edge.len };
}

function rebuildShape(shape) {
  const probed = analyze(shape.primitives, new Set());
  const hidden = rematchIds(new Set(shape.hidden || []), shape._marks || [], probed);
  shape.hidden = [...hidden];
  const final = analyze(shape.primitives, hidden);
  shape._edges = final.edges;
  shape._marks = final.edges.filter((e) => e.hidden).map(edgeMark);
  shape._faces = final.faces;
  absorbFillEdges(shape);
  if (!Array.isArray(shape.paints)) shape.paints = [];
  shape._paintFaces = shape.paints.map((paint) => restoreFaces(paint.loops));
}

function primitiveIdFromEdgeId(id) {
  const match = /^(?:circ|arc|seg):([^:]+)/.exec(id || "");
  return match ? match[1] : null;
}

function nextPaintId(shape) {
  const used = new Set((shape.paints || []).map((paint) => paint.id));
  let n = 1;
  while (used.has(`p${n}`)) n += 1;
  return `p${n}`;
}

function absorbFillEdges(shape) {
  if (!Array.isArray(shape.fillEdges) || !shape.fillEdges.length) return;
  const primIds = new Set(shape.fillEdges.map(primitiveIdFromEdgeId).filter(Boolean));
  const prims = shape.primitives.filter((p) => primIds.has(p.id));
  const analyzed = analyze(prims, new Set());
  const wanted = new Set(shape.fillEdges);
  const edges = analyzed.edges.filter((e) => wanted.has(e.id));
  const faces = facesOf(edges);
  if (faces.length) {
    if (!Array.isArray(shape.paints)) shape.paints = [];
    shape.paints.push({ id: nextPaintId(shape), loops: snapshotFaces(faces) });
  }
  shape.fillEdges = null;
}

function rebuildAll() {
  for (const shape of S.doc.shapes) rebuildShape(shape);
}

function view() {
  return {
    doc: S.doc,
    cam: S.cam,
    width: S.viewW,
    height: S.viewH,
    dpr: S.dpr,
    tool: S.tool,
    selection: S.selection,
    hover: S.hover,
    draft: S.draft,
    magnet: S.magnetHit,
    imageEl: S.imageEl,
  };
}

let frame = 0;
function requestDraw() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    render(ctx, view());
  });
}

function snapWorld(x, y, { skipIds = [], moving = null, skipPoints = [], shift = false } = {}) {
  if (shift) return { x, y, kind: "free", label: "", snapped: false, source: "free" };
  let targets = collectMagnetTargets(S.doc.shapes, { skipPrimitiveIds: new Set(skipIds) });
  if (skipPoints.length) {
    targets = {
      circles: targets.circles,
      points: targets.points.filter((p) => skipPoints.every((s) => Math.hypot(s.x - p.x, s.y - p.y) > 0.5)),
    };
  }
  return snapPoint(x, y, {
    grid: S.doc.grid,
    gridOn: S.doc.snap,
    zoom: S.cam.k,
    magnet: S.doc.magnet,
    targets,
    moving,
  });
}

function eventWorld(e) {
  const rect = board.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  return {
    sx, sy,
    x: S.cam.x + (sx - S.viewW / 2) / S.cam.k,
    y: S.cam.y + (sy - S.viewH / 2) / S.cam.k,
  };
}

function pushHistory({ image = false } = {}) {
  S.history.push({ doc: cloneDoc(S.doc), imageSrc: image ? S.imageSrc : undefined });
  if (S.history.length > 50) S.history.shift();
  S.future = [];
}

function transact(fn, opts = {}) {
  pushHistory(opts);
  fn();
  rebuildAll();
  afterChange();
}

function undo() {
  if (!S.history.length) return;
  const prev = S.history.pop();
  S.future.push({
    doc: cloneDoc(S.doc),
    imageSrc: prev.imageSrc !== undefined ? S.imageSrc : undefined,
  });
  S.doc = prev.doc;
  S.draft = null;
  S.drag = null;
  if (prev.imageSrc !== undefined) applyImageSrc(prev.imageSrc, { save: true });
  rebuildAll();
  afterChange();
}

function redo() {
  if (!S.future.length) return;
  const next = S.future.pop();
  S.history.push({
    doc: cloneDoc(S.doc),
    imageSrc: next.imageSrc !== undefined ? S.imageSrc : undefined,
  });
  S.doc = next.doc;
  S.draft = null;
  if (next.imageSrc !== undefined) applyImageSrc(next.imageSrc, { save: true });
  rebuildAll();
  afterChange();
}

function afterChange() {
  if (!S.drag && !editingField()) renderInspector();
  updateChrome();
  persistSoon();
  requestDraw();
}

function editingField() {
  const el = document.activeElement;
  if (!el?.matches?.("input, textarea")) return false;
  return el.type !== "checkbox" && el.type !== "radio";
}

function persistSoon() {
  clearTimeout(persistSoon.timer);
  persistSoon.timer = setTimeout(persist, 180);
}

function persist() {
  try {
    localStorage.setItem("enkei.v1", JSON.stringify({ doc: cloneDoc(S.doc), cam: S.cam }));
  } catch (err) {
    console.warn(err);
  }
}

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("enkei", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  try {
    const db = await idb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      const store = tx.objectStore("kv");
      if (value == null) store.delete(key);
      else store.put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn(err);
  }
}

async function idbGet(key) {
  try {
    const db = await idb();
    const value = await new Promise((resolve, reject) => {
      const tx = db.transaction("kv", "readonly");
      const req = tx.objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return value;
  } catch {
    return null;
  }
}

function applyImageSrc(src, { save = false } = {}) {
  S.imageSrc = src || null;
  if (!src) {
    S.imageEl = null;
    if (save) idbSet("image", null);
    requestDraw();
    updateChrome();
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (S.imageSrc !== src) return;
    S.imageEl = img;
    requestDraw();
  };
  img.src = src;
  if (save) idbSet("image", src);
}

function rasterize(src) {
  return new Promise((resolve) => {
    if (typeof src !== "string" || !src.startsWith("data:image/") || src.length > 12_000_000) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => {
      const max = 2000;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({ src: canvas.toDataURL("image/png"), w: img.width, h: img.height });
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function placeImageFile(file) {
  const raw = await file.arrayBuffer();
  const blobUrl = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(new Blob([raw], { type: file.type || "image/png" }));
  });
  const raster = await rasterize(blobUrl);
  if (!raster) return;
  const long = (S.doc.grid || 24) * 16;
  const aspect = raster.w / raster.h;
  const w = raster.w >= raster.h ? long : long * aspect;
  const h = raster.w >= raster.h ? long / aspect : long;
  transact(() => {
    S.doc.image = {
      x: -w / 2, y: -h / 2, w, h,
      opacity: 0.45,
      visible: true,
      locked: false,
      blend: "multiply",
      name: file.name || "下絵",
    };
    S.imageSrc = raster.src;
    S.imageEl = null;
  }, { image: true });
  applyImageSrc(raster.src, { save: true });
  setTool("image");
}

function contentBounds(pad = 24) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  };
  for (const shape of S.doc.shapes) {
    if (shape.visible === false) continue;
    for (const p of shape.primitives) {
      if (p.type === "circle") {
        add(p.cx - p.r, p.cy - p.r);
        add(p.cx + p.r, p.cy + p.r);
      } else {
        add(p.x1, p.y1); add(p.x2, p.y2);
      }
    }
    for (const paint of shape.paints || []) {
      for (const loop of paint.loops || []) {
        if (loop.kind === "circle") {
          add(loop.cx - loop.r, loop.cy - loop.r);
          add(loop.cx + loop.r, loop.cy + loop.r);
        }
        for (const p of loop.pts || []) add(p.x, p.y);
      }
    }
  }
  if (S.doc.image?.visible) {
    add(S.doc.image.x, S.doc.image.y);
    add(S.doc.image.x + S.doc.image.w, S.doc.image.y + S.doc.image.h);
  }
  if (!Number.isFinite(x0)) return { x0: -160, y0: -120, x1: 160, y1: 120 };
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

function fitContent() {
  const b = contentBounds(56);
  const k = Math.min(S.viewW / (b.x1 - b.x0), S.viewH / (b.y1 - b.y0));
  S.cam.k = clamp(k, 0.08, 4);
  S.cam.x = (b.x0 + b.x1) / 2;
  S.cam.y = (b.y0 + b.y1) / 2;
  persistSoon();
  updateChrome();
  requestDraw();
}

function zoomAt(sx, sy, factor) {
  const before = {
    x: S.cam.x + (sx - S.viewW / 2) / S.cam.k,
    y: S.cam.y + (sy - S.viewH / 2) / S.cam.k,
  };
  S.cam.k = clamp(S.cam.k * factor, 0.08, 12);
  const after = {
    x: S.cam.x + (sx - S.viewW / 2) / S.cam.k,
    y: S.cam.y + (sy - S.viewH / 2) / S.cam.k,
  };
  S.cam.x += before.x - after.x;
  S.cam.y += before.y - after.y;
  persistSoon();
  updateChrome();
  requestDraw();
}

function setTool(tool) {
  S.tool = tool;
  if (tool !== "circle" && tool !== "line") S.draft = null;
  updateChrome();
  requestDraw();
}

function ensureActive() {
  let shape = shapeById(S.doc.activeShapeId);
  if (!shape) {
    shape = blankShape(S.doc, `図形 ${S.doc.shapes.length + 1}`);
    S.doc.shapes.push(shape);
    S.doc.activeShapeId = shape.id;
  }
  return shape;
}

function loadSample() {
  transact(() => {
    const doc = S.doc;
    doc.name = "作例";
    doc.nextId = 1;
    doc.image = null;
    S.imageSrc = null;
    S.imageEl = null;
    const segment = blankShape(doc, "切片", "#2C6B4A");
    segment.primitives = [
      { id: uid(doc, "c"), type: "circle", cx: -288, cy: 0, r: 96, ha: 0 },
      { id: uid(doc, "l"), type: "line", x1: -420, y1: 0, x2: -156, y2: 0 },
    ];
    segment.hidden = analyze(segment.primitives, new Set()).edges
      .filter((e) => e.type === "arc" && e.my > 0).map((e) => e.id);

    const lens = blankShape(doc, "レンズ", "#C4472F");
    lens.primitives = [
      { id: uid(doc, "c"), type: "circle", cx: -36, cy: 0, r: 96, ha: 0 },
      { id: uid(doc, "c"), type: "circle", cx: 60, cy: 0, r: 96, ha: Math.PI },
    ];
    lens.hidden = analyze(lens.primitives, new Set()).edges
      .filter((e) => e.type === "arc" && e.sweep > Math.PI).map((e) => e.id);

    const moon = blankShape(doc, "三日月", "#1F4E79");
    const big = { id: uid(doc, "c"), type: "circle", cx: 300, cy: 0, r: 108, ha: 0 };
    const small = { id: uid(doc, "c"), type: "circle", cx: 360, cy: 0, r: 72, ha: Math.PI };
    moon.primitives = [big, small];
    moon.hidden = analyze(moon.primitives, new Set()).edges.filter((e) => {
      if (e.type !== "arc") return false;
      const other = e.primitiveId === big.id ? small : big;
      const inside = (e.mx - other.cx) ** 2 + (e.my - other.cy) ** 2 < other.r ** 2;
      return e.primitiveId === big.id ? inside : !inside;
    }).map((e) => e.id);

    doc.shapes = [segment, lens, moon];
    doc.activeShapeId = lens.id;
    S.selection = { type: "shape", shapeId: lens.id };
  }, { image: true });
  idbSet("image", null);
  fitContent();
}

function newDocument() {
  transact(() => {
    const next = freshDoc(S.doc);
    S.doc = next;
    S.imageSrc = null;
    S.imageEl = null;
    S.selection = null;
    S.draft = null;
  }, { image: true });
  idbSet("image", null);
  S.cam = { x: 0, y: 0, k: 1 };
  afterChange();
}

function remember(drag) {
  if (drag.pushed) return;
  pushHistory();
  drag.pushed = true;
}

function onDown(e) {
  if (e.button === 1 || S.tool === "pan" || S.space) {
    S.drag = { type: "pan", px: e.clientX, py: e.clientY, camx: S.cam.x, camy: S.cam.y };
    updateChrome();
    return;
  }
  if (e.button !== 0) return;
  board.setPointerCapture?.(e.pointerId);
  const w = eventWorld(e);
  S.pointer = w;
  if (S.tool === "circle") { placeCircle(w, e.shiftKey); return; }
  if (S.tool === "line") { placeLine(w, e.shiftKey); return; }
  if (S.tool === "edge") { toggleEdgeAt(w, e.shiftKey); return; }
  if (S.tool === "image") { imageDown(w, e.shiftKey); return; }
  selectDown(w, e.shiftKey);
}

function placeCircle(w, shift) {
  const moving = S.draft?.type === "circle" ? { type: "radius", cx: S.draft.cx, cy: S.draft.cy } : null;
  const skipPoints = S.draft?.type === "circle" ? [{ x: S.draft.cx, y: S.draft.cy }] : [];
  const snapped = snapWorld(w.x, w.y, { moving, skipPoints, shift });
  S.magnetHit = snapped.source === "magnet" ? snapped : null;
  if (!S.draft) {
    S.draft = { type: "circle", cx: snapped.x, cy: snapped.y, x: snapped.x, y: snapped.y };
    updateChrome();
    requestDraw();
    return;
  }
  const r = Math.hypot(snapped.x - S.draft.cx, snapped.y - S.draft.cy);
  const cx = S.draft.cx;
  const cy = S.draft.cy;
  const ha = Math.atan2(snapped.y - cy, snapped.x - cx);
  S.draft = null;
  if (r >= 2) {
    transact(() => {
      ensureActive().primitives.push({ id: uid(S.doc, "c"), type: "circle", cx, cy, r, ha });
    });
  } else requestDraw();
}

function placeLine(w, shift) {
  const skipPoints = S.draft?.type === "line" ? [{ x: S.draft.x1, y: S.draft.y1 }] : [];
  const snapped = snapWorld(w.x, w.y, { skipPoints, shift });
  S.magnetHit = snapped.source === "magnet" ? snapped : null;
  if (!S.draft) {
    S.draft = { type: "line", x1: snapped.x, y1: snapped.y, x2: snapped.x, y2: snapped.y };
    updateChrome();
    requestDraw();
    return;
  }
  const { x1, y1 } = S.draft;
  S.draft = null;
  if (Math.hypot(snapped.x - x1, snapped.y - y1) >= 2) {
    transact(() => {
      ensureActive().primitives.push({ id: uid(S.doc, "l"), type: "line", x1, y1, x2: snapped.x, y2: snapped.y });
    });
  } else requestDraw();
}

function selectedEdgeIds(sel = S.selection) {
  if (sel?.type === "edge") return [sel.edgeId];
  if (sel?.type === "edges") return [...sel.ids];
  return [];
}

function selectionOwns(shapeId) {
  return !!S.selection && (S.selection.type === "edge" || S.selection.type === "edges") && S.selection.shapeId === shapeId;
}

function setEdgeSelection(shapeId, ids) {
  const unique = [...new Set(ids)];
  if (!unique.length) {
    S.selection = null;
    return;
  }
  if (unique.length === 1) {
    const edge = shapeById(shapeId)?._edges?.find((e) => e.id === unique[0]);
    S.selection = { type: "edge", shapeId, edgeId: unique[0], primitiveId: edge?.primitiveId };
    return;
  }
  S.selection = { type: "edges", shapeId, ids: unique };
}

function toggleEdgeSelection(hit, { replace = false } = {}) {
  S.notice = "";
  S.doc.activeShapeId = hit.shapeId;
  if (replace || !selectionOwns(hit.shapeId)) {
    setEdgeSelection(hit.shapeId, [hit.edgeId]);
    return;
  }
  const ids = selectedEdgeIds();
  setEdgeSelection(hit.shapeId, ids.includes(hit.edgeId) ? ids.filter((id) => id !== hit.edgeId) : [...ids, hit.edgeId]);
}

function applyFillSelection() {
  const sel = S.selection;
  if (!selectionOwns(sel?.shapeId)) return;
  const shape = shapeById(sel.shapeId);
  const ids = new Set(selectedEdgeIds());
  const edges = (shape?._edges || []).filter((e) => ids.has(e.id) && !e.hidden);
  const faces = facesOf(edges);
  if (!faces.length) {
    S.notice = "選んだ辺は閉じていません";
    updateChrome();
    return;
  }
  S.notice = "";
  transact(() => commitPaint(shape, faces));
}

function applyVisibleFill() {
  const shape = activeShape();
  const faces = shape?._faces || [];
  if (!faces.length || shape.paints?.length) {
    S.notice = "閉じていないので確定できません";
    updateChrome();
    return;
  }
  S.notice = "";
  transact(() => commitPaint(shape, faces));
}

function commitPaint(shape, faces) {
  if (!Array.isArray(shape.paints)) shape.paints = [];
  shape.paints.push({ id: nextPaintId(shape), loops: snapshotFaces(faces) });
  shape.fillEdges = null;
  shape.fillOn = true;
}

function toggleEdgeAt(w, shift) {
  const hit = hitTest(view(), w.x, w.y);
  if (!hit || hit.type !== "edge") return;
  if (shift) {
    toggleEdgeSelection(hit);
    afterChange();
    return;
  }
  transact(() => {
    const shape = shapeById(hit.shapeId);
    const index = shape.hidden.indexOf(hit.edgeId);
    if (index >= 0) shape.hidden.splice(index, 1);
    else shape.hidden.push(hit.edgeId);
    S.doc.activeShapeId = shape.id;
    S.selection = { type: "edge", shapeId: shape.id, edgeId: hit.edgeId, primitiveId: hit.primitiveId };
  });
}

function selectDown(w, shift) {
  S.notice = "";
  const hit = hitTest(view(), w.x, w.y);
  if (!hit) {
    S.selection = null;
    S.drag = null;
    afterChange();
    return;
  }
  if (hit.type === "handle") {
    const shape = shapeById(hit.shapeId);
    const prim = shape.primitives.find((p) => p.id === hit.primitiveId);
    S.selection = { type: "primitive", shapeId: hit.shapeId, primitiveId: hit.primitiveId };
    S.doc.activeShapeId = hit.shapeId;
    S.drag = { type: "handle", handle: hit.handle, shapeId: hit.shapeId, primitiveId: hit.primitiveId, start: { ...prim }, pushed: false, shift };
  } else if (hit.type === "edge" && shift) {
    toggleEdgeSelection(hit);
    S.drag = null;
  } else if (hit.type === "edge" || hit.type === "fill") {
    const shape = shapeById(hit.shapeId);
    S.doc.activeShapeId = hit.shapeId;
    S.selection = hit.type === "edge"
      ? { type: "edge", shapeId: hit.shapeId, edgeId: hit.edgeId, primitiveId: hit.primitiveId }
      : { type: "shape", shapeId: hit.shapeId };
    S.drag = {
      type: hit.type === "fill" ? "shape" : "primitive",
      shapeId: hit.shapeId,
      primitiveId: hit.primitiveId,
      startPrims: shape.primitives.map((p) => ({ ...p })),
      startPointer: { x: w.x, y: w.y },
      pushed: false,
    };
  } else if (hit.type === "image") {
    S.selection = { type: "image" };
    imageDown(w, shift, hit);
    afterChange();
    return;
  }
  afterChange();
}

function imageDown(w, shift, hit) {
  if (!S.doc.image) {
    $("file-image").click();
    return;
  }
  const found = hit || hitTest({ ...view(), tool: "image" }, w.x, w.y);
  S.selection = { type: "image" };
  if (!found || S.doc.image.locked) {
    S.drag = null;
    afterChange();
    return;
  }
  S.drag = {
    type: found.handle === "scale" ? "image-scale" : "image",
    start: { ...S.doc.image },
    startPointer: { x: w.x, y: w.y },
    pushed: false,
    shift,
  };
  afterChange();
}

function onMove(e) {
  const w = eventWorld(e);
  S.pointer = w;
  if (S.drag?.type === "pan") {
    S.cam.x = S.drag.camx - (e.clientX - S.drag.px) / S.cam.k;
    S.cam.y = S.drag.camy - (e.clientY - S.drag.py) / S.cam.k;
    requestDraw();
    updateHud();
    return;
  }
  if (S.drag) {
    applyDrag(e, w);
    requestDraw();
    updateHud();
    return;
  }
  if (S.draft) {
    const moving = S.draft.type === "circle" ? { type: "radius", cx: S.draft.cx, cy: S.draft.cy } : null;
    const skipPoints = S.draft.type === "circle"
      ? [{ x: S.draft.cx, y: S.draft.cy }]
      : [{ x: S.draft.x1, y: S.draft.y1 }];
    const snapped = snapWorld(w.x, w.y, { moving, skipPoints, shift: e.shiftKey });
    if (S.draft.type === "circle") { S.draft.x = snapped.x; S.draft.y = snapped.y; }
    else { S.draft.x2 = snapped.x; S.draft.y2 = snapped.y; }
    S.magnetHit = snapped.source === "magnet" ? snapped : null;
    requestDraw();
    updateHud();
    return;
  }
  if (S.tool === "circle" || S.tool === "line" || S.tool === "image") {
    const snapped = snapWorld(w.x, w.y, { shift: e.shiftKey });
    S.magnetHit = snapped.source === "magnet" ? snapped : null;
  } else S.magnetHit = null;
  if (S.tool === "select" || S.tool === "edge") {
    const hit = hitTest(view(), w.x, w.y);
    S.hover = hit?.type === "edge" ? hit : null;
  } else S.hover = null;
  requestDraw();
  updateHud();
}

function applyDrag(e, w) {
  const drag = S.drag;
  const shift = e.shiftKey;
  if (drag.type === "handle") {
    const shape = shapeById(drag.shapeId);
    const prim = shape.primitives.find((p) => p.id === drag.primitiveId);
    if (drag.handle === "center") {
      const snapped = snapWorld(w.x, w.y, { shift, skipIds: [prim.id], moving: { type: "center", r: drag.start.r } });
      if (snapped.x !== drag.start.cx || snapped.y !== drag.start.cy) remember(drag);
      prim.cx = snapped.x;
      prim.cy = snapped.y;
      prim.r = drag.start.r;
      S.magnetHit = snapped.source === "magnet" ? snapped : null;
    } else if (drag.handle === "radius") {
      const snapped = snapWorld(w.x, w.y, {
        shift, skipIds: [prim.id], moving: { type: "radius", cx: drag.start.cx, cy: drag.start.cy },
      });
      const r = Math.hypot(snapped.x - drag.start.cx, snapped.y - drag.start.cy);
      if (Math.abs(r - drag.start.r) > 0.01) remember(drag);
      prim.cx = drag.start.cx;
      prim.cy = drag.start.cy;
      prim.r = Math.max(2, r);
      prim.ha = Math.atan2(snapped.y - drag.start.cy, snapped.x - drag.start.cx);
      S.magnetHit = snapped.source === "magnet" ? snapped : null;
    } else {
      const snapped = snapWorld(w.x, w.y, { shift, skipIds: [prim.id] });
      remember(drag);
      prim.x1 = drag.handle === "p1" ? snapped.x : drag.start.x1;
      prim.y1 = drag.handle === "p1" ? snapped.y : drag.start.y1;
      prim.x2 = drag.handle === "p2" ? snapped.x : drag.start.x2;
      prim.y2 = drag.handle === "p2" ? snapped.y : drag.start.y2;
      S.magnetHit = snapped.source === "magnet" ? snapped : null;
    }
    rebuildAll();
    return;
  }
  if (drag.type === "primitive" || drag.type === "shape") {
    const shape = shapeById(drag.shapeId);
    const dx = w.x - drag.startPointer.x;
    const dy = w.y - drag.startPointer.y;
    const moving = drag.type === "shape" ? drag.startPrims : drag.startPrims.filter((p) => p.id === drag.primitiveId);
    const anchor = moving[0];
    if (!anchor) return;
    const desired = anchor.type === "circle"
      ? { x: anchor.cx + dx, y: anchor.cy + dy }
      : { x: anchor.x1 + dx, y: anchor.y1 + dy };
    const snapped = snapWorld(desired.x, desired.y, {
      shift,
      skipIds: moving.map((p) => p.id),
      moving: anchor.type === "circle" ? { type: "center", r: anchor.r } : null,
    });
    const baseX = anchor.type === "circle" ? anchor.cx : anchor.x1;
    const baseY = anchor.type === "circle" ? anchor.cy : anchor.y1;
    const adx = snapped.x - baseX;
    const ady = snapped.y - baseY;
    if (adx || ady) remember(drag);
    const ids = new Set(moving.map((p) => p.id));
    shape.primitives.forEach((p, i) => {
      if (!ids.has(p.id)) return;
      const start = drag.startPrims[i];
      if (p.type === "circle") { p.cx = start.cx + adx; p.cy = start.cy + ady; }
      else {
        p.x1 = start.x1 + adx; p.y1 = start.y1 + ady;
        p.x2 = start.x2 + adx; p.y2 = start.y2 + ady;
      }
    });
    S.magnetHit = snapped.source === "magnet" ? snapped : null;
    rebuildAll();
    return;
  }
  if (!S.doc.image || S.doc.image.locked) return;
  if (drag.type === "image") {
    const dx = w.x - drag.startPointer.x;
    const dy = w.y - drag.startPointer.y;
    const cx = drag.start.x + drag.start.w / 2 + dx;
    const cy = drag.start.y + drag.start.h / 2 + dy;
    const snapped = snapWorld(cx, cy, { shift });
    const nx = snapped.x - drag.start.w / 2;
    const ny = snapped.y - drag.start.h / 2;
    if (nx !== drag.start.x || ny !== drag.start.y) remember(drag);
    S.doc.image.x = nx;
    S.doc.image.y = ny;
    S.magnetHit = snapped.source === "magnet" ? snapped : null;
  } else if (drag.type === "image-scale") {
    const cx = drag.start.x + drag.start.w / 2;
    const cy = drag.start.y + drag.start.h / 2;
    const snapped = snapWorld(w.x, w.y, { shift });
    const dist = Math.max(12, Math.hypot(snapped.x - cx, snapped.y - cy));
    const corner = Math.max(12, Math.hypot(drag.start.w / 2, drag.start.h / 2));
    const scale = dist / corner;
    remember(drag);
    S.doc.image.w = Math.max(16, drag.start.w * scale);
    S.doc.image.h = Math.max(16, drag.start.h * scale);
    S.doc.image.x = cx - S.doc.image.w / 2;
    S.doc.image.y = cy - S.doc.image.h / 2;
    S.magnetHit = snapped.source === "magnet" ? snapped : null;
  }
}

function onUp() {
  const dragged = S.drag?.pushed;
  S.drag = null;
  if (dragged) {
    persistSoon();
    renderInspector();
    updateChrome();
  }
  requestDraw();
}

function deleteSelection() {
  const sel = S.selection;
  if (!sel) return;
  if (sel.type === "image") {
    transact(() => {
      S.doc.image = null;
      S.imageSrc = null;
      S.imageEl = null;
      S.selection = null;
    }, { image: true });
    idbSet("image", null);
    return;
  }
  transact(() => {
    if (sel.type === "shape") {
      S.doc.shapes = S.doc.shapes.filter((s) => s.id !== sel.shapeId);
    } else if (sel.primitiveId) {
      const shape = shapeById(sel.shapeId);
      if (shape) shape.primitives = shape.primitives.filter((p) => p.id !== sel.primitiveId);
    }
    if (!S.doc.shapes.length) {
      const shape = blankShape(S.doc, "図形 1", "#C4472F");
      S.doc.shapes.push(shape);
      S.doc.activeShapeId = shape.id;
    } else if (!shapeById(S.doc.activeShapeId)) {
      S.doc.activeShapeId = S.doc.shapes[0].id;
    }
    S.selection = null;
  });
}

function replaceId(value, from, to) {
  return value.replace(new RegExp(`(?<![A-Za-z0-9])${from}(?![0-9])`, "g"), to);
}

function duplicateSelection() {
  const sel = S.selection;
  if (!sel || sel.type === "image") return;
  transact(() => {
    const g = S.doc.grid || 24;
    if (sel.type === "shape") {
      const shape = shapeById(sel.shapeId);
      const copy = blankShape(S.doc, `${shape.name} のコピー`, shape.fill);
      const map = new Map();
      copy.primitives = shape.primitives.map((p) => {
        const id = uid(S.doc, p.type === "circle" ? "c" : "l");
        map.set(p.id, id);
        const next = { ...p, id };
        if (next.type === "circle") { next.cx += g; next.cy += g; }
        else { next.x1 += g; next.y1 += g; next.x2 += g; next.y2 += g; }
        return next;
      });
      copy.fillOn = shape.fillOn;
      copy.punch = shape.punch;
      copy.stroke = shape.stroke;
      copy.strokeOn = shape.strokeOn;
      copy.strokeWidth = shape.strokeWidth;
      copy.hidden = shape.hidden.map((id) => {
        let out = id;
        for (const [from, to] of map) out = replaceId(out, from, to);
        return out;
      });
      copy.fillEdges = null;
      copy.paints = (shape.paints || []).map((paint) => offsetPaint(paint, g, g));
      const index = S.doc.shapes.findIndex((s) => s.id === shape.id);
      S.doc.shapes.splice(index + 1, 0, copy);
      S.doc.activeShapeId = copy.id;
      S.selection = { type: "shape", shapeId: copy.id };
      return;
    }
    const shape = shapeById(sel.shapeId);
    const prim = shape?.primitives.find((p) => p.id === sel.primitiveId);
    if (!prim) return;
    const copy = { ...prim, id: uid(S.doc, prim.type === "circle" ? "c" : "l") };
    if (copy.type === "circle") { copy.cx += g; copy.cy += g; }
    else { copy.x1 += g; copy.y1 += g; copy.x2 += g; copy.y2 += g; }
    shape.primitives.push(copy);
    S.selection = { type: "primitive", shapeId: shape.id, primitiveId: copy.id };
  });
}

function nudge(dx, dy) {
  const sel = S.selection;
  if (!sel) return;
  if (sel.type === "image" && S.doc.image && !S.doc.image.locked) {
    S.doc.image.x += dx;
    S.doc.image.y += dy;
    return;
  }
  const shape = shapeById(sel.shapeId);
  if (!shape) return;
  const edgeIds = selectedEdgeIds(sel);
  const fromEdges = new Set((shape._edges || []).filter((e) => edgeIds.includes(e.id)).map((e) => e.primitiveId));
  const targets = sel.type === "shape"
    ? shape.primitives
    : shape.primitives.filter((p) => p.id === sel.primitiveId || fromEdges.has(p.id));
  for (const p of targets) {
    if (p.type === "circle") { p.cx += dx; p.cy += dy; }
    else { p.x1 += dx; p.y1 += dy; p.x2 += dx; p.y2 += dy; }
  }
}

function fileBase() {
  return (S.doc.name || "enkei").replace(/[\\/:*?"<>|]+/g, "").trim() || "enkei";
}

function download(filename, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportSVG() {
  const b = contentBounds(16);
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  let body = "";
  if (S.doc.image?.visible && S.imageSrc) {
    const image = S.doc.image;
    body += `<image href="${S.imageSrc}" x="${n(image.x)}" y="${n(image.y)}" width="${n(image.w)}" height="${n(image.h)}" opacity="${image.opacity}"/>`;
  }
  for (const shape of S.doc.shapes) {
    if (shape.visible === false) continue;
    const fill = parseColor(shape.fill);
    const paintGroups = shape._paintFaces?.length ? shape._paintFaces : (shape._faces?.length ? [shape._faces] : []);
    if (shape.fillOn && fill) {
      for (const faces of paintGroups) {
        if (!faces.length) continue;
        body += `<path d="${facesToPath(faces)}" fill="${fill.hex6}" fill-opacity="${fill.a}" fill-rule="${shape.punch === false ? "nonzero" : "evenodd"}"/>`;
      }
    }
    if (shape.strokeOn) {
      const stroke = parseColor(shape.stroke) || parseColor("#1C1916");
      for (const edge of shape._edges || []) {
        if (edge.hidden) continue;
        body += `<path d="${edgeToPath(edge)}" fill="none" stroke="${stroke.hex6}" stroke-opacity="${stroke.a}" stroke-width="${shape.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    }
  }
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(b.x0)} ${n(b.y0)} ${n(w)} ${n(h)}" width="${n(w)}" height="${n(h)}">${body}</svg>`;
  download(`${fileBase()}.svg`, new Blob([svg], { type: "image/svg+xml" }));
}

function exportPNG() {
  const b = contentBounds(16);
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round((b.x1 - b.x0) * scale));
  canvas.height = Math.max(1, Math.round((b.y1 - b.y0) * scale));
  const off = canvas.getContext("2d");
  render(off, {
    ...view(),
    cam: { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, k: scale },
    dpr: 1,
    width: canvas.width,
    height: canvas.height,
    selection: null,
    hover: null,
    draft: null,
    magnet: null,
    exportMode: true,
  });
  canvas.toBlob((blob) => {
    if (blob) download(`${fileBase()}.png`, blob);
  });
}

function n(v) { return Math.round(v * 100) / 100; }

function saveProject() {
  const data = { kind: "enkei", version: 1, doc: cloneDoc(S.doc), imageSrc: S.imageSrc };
  download(`${fileBase()}.json`, new Blob([JSON.stringify(data)], { type: "application/json" }));
}

async function importProject(text) {
  const data = JSON.parse(text);
  if (!data || data.kind !== "enkei" || !data.doc) throw new Error("このファイルは円罫の作品ではありません");
  const doc = normalizeDoc(data.doc);
  const raster = data.imageSrc ? await rasterize(data.imageSrc) : null;
  transact(() => {
    S.doc = doc;
    S.imageSrc = raster?.src || null;
    S.imageEl = null;
    S.selection = null;
    S.draft = null;
  }, { image: true });
  applyImageSrc(raster?.src || null, { save: true });
  fitContent();
}

function normalizeDoc(raw) {
  const doc = freshDoc(null);
  doc.name = String(raw.name || "無題").slice(0, 80);
  doc.grid = clamp(Number(raw.grid) || 24, 4, 200);
  doc.snap = raw.snap !== false;
  doc.showGrid = raw.showGrid !== false;
  doc.showHidden = raw.showHidden !== false;
  doc.magnet = {
    on: raw.magnet?.on !== false,
    px: clamp(Number(raw.magnet?.px) || 16, 6, 36),
    origin: raw.magnet?.origin !== false,
    center: raw.magnet?.center !== false,
    edge: raw.magnet?.edge !== false,
    node: raw.magnet?.node !== false,
  };
  doc.nextId = 1;
  doc.shapes = [];
  const used = new Set();
  let maxN = 0;
  const take = (prefix, id) => {
    const m = new RegExp(`^${prefix}(\\d+)$`).exec(id || "");
    if (m && !used.has(id)) {
      used.add(id);
      maxN = Math.max(maxN, Number(m[1]));
      return id;
    }
    maxN += 1;
    while (used.has(`${prefix}${maxN}`)) maxN += 1;
    const next = `${prefix}${maxN}`;
    used.add(next);
    return next;
  };
  for (const rawShape of (raw.shapes || []).slice(0, 80)) {
    const shape = blankShape(doc, String(rawShape.name || "図形").slice(0, 40));
    shape.id = take("s", rawShape.id);
    shape.visible = rawShape.visible !== false;
    shape.fillOn = rawShape.fillOn !== false;
    shape.fill = parseColor(rawShape.fill)?.hex || "#C4472F";
    shape.punch = rawShape.punch !== false;
    shape.strokeOn = rawShape.strokeOn !== false;
    shape.stroke = parseColor(rawShape.stroke)?.hex || "#1C1916";
    shape.strokeWidth = clamp(Number(rawShape.strokeWidth) || 1.75, 0.25, 24);
    shape.primitives = [];
    for (const p of (rawShape.primitives || []).slice(0, 200)) {
      if (p.type === "circle" && Number(p.r) > 0) {
        shape.primitives.push({
          id: take("c", p.id), type: "circle",
          cx: Number(p.cx) || 0, cy: Number(p.cy) || 0, r: Number(p.r), ha: Number(p.ha) || 0,
        });
      } else if (p.type === "line") {
        shape.primitives.push({
          id: take("l", p.id), type: "line",
          x1: Number(p.x1) || 0, y1: Number(p.y1) || 0, x2: Number(p.x2) || 0, y2: Number(p.y2) || 0,
        });
      }
    }
    const live = new Set(shape.primitives.map((p) => p.id));
    const keepEdgeId = (id) => typeof id === "string" && [...live].some((pid) => new RegExp(`(?<![A-Za-z0-9])${pid}(?![0-9])`).test(id));
    shape.hidden = (rawShape.hidden || []).filter(keepEdgeId).slice(0, 500);
    shape.fillEdges = Array.isArray(rawShape.fillEdges) ? rawShape.fillEdges.filter(keepEdgeId).slice(0, 500) : null;
    shape.paints = sanitizePaints(rawShape.paints);
    doc.shapes.push(shape);
  }
  if (!doc.shapes.length) doc.shapes.push(blankShape(doc, "図形 1", "#C4472F"));
  doc.nextId = maxN + 1;
  doc.activeShapeId = doc.shapes.some((s) => s.id === raw.activeShapeId) ? raw.activeShapeId : doc.shapes[0].id;
  if (raw.image && Number(raw.image.w) > 1 && Number(raw.image.h) > 1) {
    doc.image = {
      x: Number(raw.image.x) || 0,
      y: Number(raw.image.y) || 0,
      w: Number(raw.image.w),
      h: Number(raw.image.h),
      opacity: clamp(Number(raw.image.opacity) ?? 0.45, 0, 1),
      visible: raw.image.visible !== false,
      locked: !!raw.image.locked,
      blend: ["source-over", "multiply", "screen"].includes(raw.image.blend) ? raw.image.blend : "source-over",
      name: String(raw.image.name || "下絵").slice(0, 120),
    };
  } else doc.image = null;
  return doc;
}

function sanitizePaints(raw) {
  if (!Array.isArray(raw)) return [];
  const paints = [];
  for (const paint of raw.slice(0, 40)) {
    const loops = [];
    for (const loop of paint?.loops || []) {
      if (loop?.kind === "circle" && Number(loop.r) > 0) {
        loops.push({ kind: "circle", cx: Number(loop.cx) || 0, cy: Number(loop.cy) || 0, r: Number(loop.r) });
      } else if (loop?.kind === "loop" && Array.isArray(loop.parts)) {
        const parts = loop.parts.filter((part) => part?.type === "segment" || part?.type === "arc").slice(0, 80).map((part) => ({ ...part }));
        const pts = (loop.pts || []).slice(0, 500).map((p) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 }));
        if (parts.length && pts.length >= 3) loops.push({ kind: "loop", parts, pts });
      }
    }
    if (loops.length) paints.push({ id: String(paint.id || `p${paints.length + 1}`).slice(0, 40), loops });
  }
  return paints;
}

function updateChrome() {
  for (const button of document.querySelectorAll(".tool")) {
    button.classList.toggle("is-on", button.dataset.tool === S.tool);
  }
  $("toggle-grid").classList.toggle("is-on", S.doc.showGrid);
  $("toggle-snap").classList.toggle("is-on", S.doc.snap);
  $("toggle-magnet").classList.toggle("is-on", S.doc.magnet.on);
  $("undo").disabled = S.history.length === 0;
  $("redo").disabled = S.future.length === 0;
  const grid = $("grid-size");
  if (document.activeElement !== grid) grid.value = String(S.doc.grid);
  const name = $("doc-name");
  if (document.activeElement !== name) name.value = S.doc.name;
  $("mag-origin").checked = S.doc.magnet.origin !== false;
  $("mag-center").checked = S.doc.magnet.center !== false;
  $("mag-edge").checked = S.doc.magnet.edge !== false;
  $("mag-node").checked = S.doc.magnet.node !== false;
  $("show-hidden").checked = !!S.doc.showHidden;
  if (document.activeElement !== $("magnet-px")) {
    $("magnet-px").value = String(S.doc.magnet.px);
    $("magnet-px-out").textContent = `${S.doc.magnet.px}px`;
  }
  const cursor = S.drag?.type === "pan" ? "grabbing" : (S.space || S.tool === "pan") ? "grab" : S.tool;
  $("stage").dataset.cursor = cursor === "select" ? "select" : cursor;
  const image = S.doc.image;
  $("underlay-meta").hidden = !image;
  if (image) {
    $("underlay-name").textContent = image.name || "下絵";
    if (document.activeElement !== $("img-opacity")) {
      $("img-opacity").value = String(Math.round((image.opacity ?? 0.45) * 100));
      $("img-opacity-out").textContent = `${$("img-opacity").value}%`;
    }
    $("img-blend").value = image.blend || "source-over";
    $("img-hide").textContent = image.visible === false ? "表示" : "隠す";
    $("img-lock").textContent = image.locked ? "解除" : "ロック";
  }
  const any = S.doc.shapes.some((s) => s.primitives.length) || S.doc.image || S.draft;
  $("empty").hidden = !!any;
  updateHud();
}

function updateHud() {
  const shape = activeShape();
  $("hud-target").textContent = shape ? `追加先  ${shape.name}` : "";
  const magnet = S.magnetHit?.source === "magnet" ? `吸い付き  ${S.magnetHit.label}` : "";
  const hints = {
    select: selectedEdgeIds().length > 1 ? "辺を複数選択中  Enterで囲みを確定" : "選択  Shift+クリックで辺を追加",
    circle: S.draft ? "円  半径の位置をクリック" : "円  中心をクリック",
    line: S.draft ? "線  終点をクリック" : "線  始点をクリック",
    edge: "辺  クリックで表示切替、Shiftで複数選択",
    image: S.doc.image ? "下絵  ドラッグで移動、角で拡大縮小" : "下絵  画像を置いてください",
    pan: "移動  ドラッグで画面をずらす",
  };
  $("hud-hint").textContent = S.notice || magnet || hints[S.tool] || "";
  const p = S.pointer;
  const xy = p ? `x ${Math.round(p.x)}   y ${Math.round(p.y)}` : "";
  $("hud-meta").textContent = `${xy}    ${Math.round(S.cam.k * 100)}%`;
}

function h(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "checked") node.checked = !!value;
    else if (key === "disabled") node.disabled = !!value;
    else if (key === "value") node.value = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const kid of kids.flat()) {
    if (kid == null) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function renderInspector() {
  const list = $("shape-list");
  const editor = $("shape-editor");
  list.replaceChildren();
  for (const shape of S.doc.shapes) {
    const circles = shape.primitives.filter((p) => p.type === "circle").length;
    const lines = shape.primitives.filter((p) => p.type === "line").length;
    const card = h("div", { class: `card${shape.id === S.doc.activeShapeId ? " is-active" : ""}` },
      h("div", { class: "card-top" },
        h("i", { class: "swatch", style: `background:${parseColor(shape.fill)?.css || "#ccc"}` }),
        h("input", { type: "text", value: shape.name, "aria-label": "図形名" }),
        h("div", { class: "card-actions" },
          h("button", { class: "mini", type: "button", text: shape.visible === false ? "表示" : "隠す", onClick: () => transact(() => { shape.visible = shape.visible === false; }) }),
          h("button", { class: "mini", type: "button", text: "前", title: "前面へ", onClick: () => reorder(shape.id, 1) }),
          h("button", { class: "mini", type: "button", text: "奥", title: "背面へ", onClick: () => reorder(shape.id, -1) }),
          h("button", { class: "mini danger", type: "button", text: "削除", onClick: () => { S.selection = { type: "shape", shapeId: shape.id }; deleteSelection(); } }),
        ),
      ),
      h("div", { class: "count", text: `円 ${circles} · 線 ${lines}` }),
    );
    const nameInput = card.querySelector("input");
    nameInput.addEventListener("input", () => {
      if (!nameInput.dataset.armed) {
        pushHistory();
        nameInput.dataset.armed = "1";
        updateChrome();
      }
      shape.name = nameInput.value;
      updateHud();
      persistSoon();
    });
    card.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button, input")) return;
      S.doc.activeShapeId = shape.id;
      S.selection = { type: "shape", shapeId: shape.id };
      renderInspector();
      updateChrome();
      requestDraw();
    });
    list.append(card);
  }

  const shape = activeShape();
  editor.replaceChildren();
  if (!shape) return;
  const fill = parseColor(shape.fill) || parseColor("#C4472F");
  const stroke = parseColor(shape.stroke) || parseColor("#1C1916");
  let colorArmed = false;
  const hex = h("input", { class: "hex", spellcheck: "false", value: shape.fill, "aria-label": "塗りのカラーコード" });
  const picker = h("input", { type: "color", value: fill.hex6, "aria-label": "塗り" });
  const strokeHex = h("input", { class: "hex", spellcheck: "false", value: shape.stroke, "aria-label": "線のカラーコード" });
  const opacity = Math.round(fill.a * 100);

  hex.addEventListener("input", () => {
    const parsed = parseColor(hex.value);
    hex.classList.toggle("invalid", hex.value.trim() !== "" && !parsed);
    if (!parsed) return;
    if (!colorArmed) { pushHistory(); colorArmed = true; }
    shape.fill = parsed.hex;
    picker.value = parsed.hex6;
    persistSoon();
    requestDraw();
  });
  picker.addEventListener("input", () => {
    if (!colorArmed) { pushHistory(); colorArmed = true; }
    const prev = parseColor(shape.fill) || fill;
    const next = parseColor(picker.value);
    const a = Math.round(prev.a * 255);
    shape.fill = a === 255 ? next.hex6 : `${next.hex6}${a.toString(16).padStart(2, "0").toUpperCase()}`;
    hex.value = shape.fill;
    hex.classList.remove("invalid");
    persistSoon();
    requestDraw();
  });
  strokeHex.addEventListener("change", () => {
    const parsed = parseColor(strokeHex.value);
    strokeHex.classList.toggle("invalid", !parsed);
    if (!parsed) return;
    transact(() => { shape.stroke = parsed.hex; });
  });

  const edgeBox = h("div", { class: "edges" });
  if (!shape.primitives.length) {
    edgeBox.append(h("p", { class: "empty-edges", text: "円か線を足すと、辺がここに並びます。" }));
  }
  shape.primitives.forEach((prim, index) => {
    const edges = (shape._edges || []).filter((e) => e.primitiveId === prim.id);
    const label = prim.type === "circle" ? `円 ${index + 1}` : `線 ${index + 1}`;
    const meta = prim.type === "circle" ? `r ${Math.round(prim.r)}` : `${Math.round(Math.hypot(prim.x2 - prim.x1, prim.y2 - prim.y1))}`;
    edgeBox.append(h("div", { class: "prim-head" }, h("b", { text: label }), h("span", { text: meta }),
      h("button", { class: "mini", type: "button", text: "削除", onClick: () => {
        S.selection = { type: "primitive", shapeId: shape.id, primitiveId: prim.id };
        deleteSelection();
      } })));
    edges.forEach((edge, edgeIndex) => {
      const kind = edge.type === "circle" ? "全周" : edge.type === "arc" ? "弧" : "線分";
      const detail = edge.type === "circle" ? "360°" : edge.type === "arc" ? `${Math.round(edge.sweep * 180 / Math.PI)}°` : String(Math.round(edge.len));
      const picked = selectionOwns(shape.id) && selectedEdgeIds().includes(edge.id);
      const hot = picked || S.hover?.edgeId === edge.id;
      const row = h("div", { class: `edge${edge.hidden ? " is-off" : ""}${hot ? " is-hot" : ""}` },
        h("button", {
          class: "eye", type: "button", text: edge.hidden ? "隠" : "表", title: edge.hidden ? "表示する" : "隠す", "aria-label": edge.hidden ? "表示する" : "隠す",
          onClick: () => transact(() => {
            const at = shape.hidden.indexOf(edge.id);
            if (at >= 0) shape.hidden.splice(at, 1);
            else shape.hidden.push(edge.id);
            S.selection = { type: "edge", shapeId: shape.id, edgeId: edge.id, primitiveId: prim.id };
          }),
        }),
        h("button", {
          class: "edge-label", type: "button",
          onClick: (e) => {
            toggleEdgeSelection({ shapeId: shape.id, edgeId: edge.id, primitiveId: prim.id }, { replace: !e.shiftKey });
            renderInspector();
            updateChrome();
            requestDraw();
          },
          onMouseenter: () => { S.hover = { type: "edge", edgeId: edge.id }; requestDraw(); },
          onMouseleave: () => { if (S.hover?.edgeId === edge.id) { S.hover = null; requestDraw(); } },
        }, h("span", { text: `${kind} ${edgeIndex + 1}` }), h("span", { class: "edge-meta", text: detail })),
      );
      edgeBox.append(row);
    });
  });

  const nums = h("div", { class: "nums" });
  const selectedPrim = shape.primitives.find((p) => p.id === S.selection?.primitiveId);
  if (selectedPrim?.type === "circle") {
    nums.append(numField("X", selectedPrim.cx, (v) => { selectedPrim.cx = v; }), numField("Y", selectedPrim.cy, (v) => { selectedPrim.cy = v; }), numField("R", selectedPrim.r, (v) => { selectedPrim.r = Math.max(2, v); }));
  } else if (selectedPrim?.type === "line") {
    nums.append(numField("X1", selectedPrim.x1, (v) => { selectedPrim.x1 = v; }), numField("Y1", selectedPrim.y1, (v) => { selectedPrim.y1 = v; }), numField("X2", selectedPrim.x2, (v) => { selectedPrim.x2 = v; }), numField("Y2", selectedPrim.y2, (v) => { selectedPrim.y2 = v; }));
  }

  editor.append(
    h("h3", { text: shape.name || "図形" }),
    h("div", { class: "color-line" }, h("label", { class: "picker" }, picker), hex),
    h("div", { class: "presets" }, ...PRESETS.map((color) => h("button", {
      class: "preset", type: "button", style: `background:${color}`, title: color,
      onClick: () => transact(() => { shape.fill = color; }),
    }))),
    h("label", { class: "slider" }, "不透明度",
      (() => {
        const range = h("input", { type: "range", min: "0", max: "100", value: String(opacity) });
        let armed = false;
        range.addEventListener("pointerdown", () => { if (!armed) { pushHistory(); armed = true; } });
        range.addEventListener("input", () => {
          const prev = parseColor(shape.fill) || fill;
          const a = clamp(Number(range.value), 0, 100);
          range.nextSibling && (range.parentElement.querySelector("output").textContent = `${a}%`);
          const byte = Math.round(a / 100 * 255);
          shape.fill = byte === 255 ? prev.hex6 : `${prev.hex6}${byte.toString(16).padStart(2, "0").toUpperCase()}`;
          hex.value = shape.fill;
          persistSoon();
          requestDraw();
        });
        return range;
      })(),
      h("output", { text: `${opacity}%` }),
    ),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: shape.fillOn, onChange: (e) => transact(() => { shape.fillOn = e.target.checked; }) }), "塗りを有効"),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: shape.punch !== false, onChange: (e) => transact(() => { shape.punch = e.target.checked; }) }), "中に入った閉じた線は抜く"),
    h("p", { class: "note", text: shape.paints?.length
      ? "確定した塗りは、あとから線を足しても残ります。辺の表示を変えても、確定した範囲は開きません。"
      : "確定するまでは、表示中の辺が閉じている範囲を塗ります。今の塗りを確定するか、Shiftで辺を選んで囲みを確定すると、その範囲は線を足しても残ります。" }),
    h("div", { class: "row" },
      h("button", {
        class: "text-btn", type: "button", text: "今の塗りを確定",
        disabled: !!shape.paints?.length || !(shape._faces || []).length,
        onClick: applyVisibleFill,
      }),
      h("button", {
        class: "text-btn", type: "button", text: "選択した囲みを確定",
        disabled: !selectionOwns(shape.id) || !facesOf((shape._edges || []).filter((e) => selectedEdgeIds().includes(e.id) && !e.hidden)).length,
        onClick: applyFillSelection,
      }),
      shape.paints?.length
        ? h("button", { class: "text-btn", type: "button", text: "確定した塗りを外す", onClick: () => transact(() => { shape.paints = []; }) })
        : null,
    ),
    ...(shape.paints || []).map((paint, index) => h("div", { class: "row" },
      h("span", { text: `確定 ${index + 1}` }),
      h("button", { class: "mini", type: "button", text: "外す", onClick: () => transact(() => { shape.paints = shape.paints.filter((item) => item.id !== paint.id); }) }),
    )),
    h("div", { class: "color-line" }, h("span", { text: "線" }), strokeHex, h("input", {
      class: "num", type: "number", min: "0.25", max: "24", step: "0.25", value: String(shape.strokeWidth), "aria-label": "線幅",
      onChange: (e) => transact(() => { shape.strokeWidth = clamp(Number(e.target.value) || 1.75, 0.25, 24); }),
    })),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: shape.strokeOn, onChange: (e) => transact(() => { shape.strokeOn = e.target.checked; }) }), "線を描く"),
    h("div", { class: "row" },
      h("button", { class: "text-btn", type: "button", text: "辺をすべて表示", onClick: () => transact(() => { shape.hidden = []; }) }),
      h("button", { class: "text-btn", type: "button", text: "辺をすべて隠す", onClick: () => transact(() => { shape.hidden = (shape._edges || []).map((e) => e.id); }) }),
    ),
    edgeBox,
    nums,
  );
}

function numField(label, value, apply) {
  const input = h("input", { class: "num", type: "number", step: "1", value: String(Math.round(value * 100) / 100) });
  input.addEventListener("change", () => {
    const n = Number(input.value);
    if (!Number.isFinite(n)) return;
    transact(() => apply(n));
  });
  return h("label", {}, label, input);
}

function reorder(id, dir) {
  const i = S.doc.shapes.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= S.doc.shapes.length) return;
  transact(() => {
    const [shape] = S.doc.shapes.splice(i, 1);
    S.doc.shapes.splice(j, 0, shape);
  });
}

function resize() {
  const rect = $("stage").getBoundingClientRect();
  S.viewW = Math.max(1, rect.width);
  S.viewH = Math.max(1, rect.height);
  S.dpr = Math.min(window.devicePixelRatio || 1, 2);
  board.width = Math.round(S.viewW * S.dpr);
  board.height = Math.round(S.viewH * S.dpr);
  requestDraw();
}

function bind() {
  for (const button of document.querySelectorAll(".tool")) {
    button.addEventListener("click", () => setTool(button.dataset.tool));
  }
  $("undo").addEventListener("click", undo);
  $("redo").addEventListener("click", redo);
  $("fit").addEventListener("click", fitContent);
  $("export-svg").addEventListener("click", exportSVG);
  $("export-png").addEventListener("click", exportPNG);
  $("new-doc").addEventListener("click", newDocument);
  $("sample").addEventListener("click", loadSample);
  $("save-project").addEventListener("click", saveProject);
  $("open-project").addEventListener("click", () => $("file-project").click());
  $("pick-image").addEventListener("click", () => $("file-image").click());
  $("help-open").addEventListener("click", () => $("help").showModal());
  $("panel-toggle").addEventListener("click", () => $("panel").classList.toggle("is-open"));
  $("add-shape").addEventListener("click", () => {
    transact(() => {
      const shape = blankShape(S.doc, `図形 ${S.doc.shapes.length + 1}`);
      S.doc.shapes.push(shape);
      S.doc.activeShapeId = shape.id;
      S.selection = { type: "shape", shapeId: shape.id };
    });
  });
  $("toggle-grid").addEventListener("click", () => { S.doc.showGrid = !S.doc.showGrid; updateChrome(); persistSoon(); requestDraw(); });
  $("toggle-snap").addEventListener("click", () => { S.doc.snap = !S.doc.snap; updateChrome(); persistSoon(); });
  $("toggle-magnet").addEventListener("click", () => { S.doc.magnet.on = !S.doc.magnet.on; updateChrome(); persistSoon(); requestDraw(); });
  $("grid-size").addEventListener("change", (e) => {
    S.doc.grid = clamp(Number(e.target.value) || 24, 4, 200);
    e.target.value = String(S.doc.grid);
    persistSoon();
    requestDraw();
  });
  $("doc-name").addEventListener("input", (e) => { S.doc.name = e.target.value.slice(0, 80); persistSoon(); });
  for (const [id, key] of [["mag-origin", "origin"], ["mag-center", "center"], ["mag-edge", "edge"], ["mag-node", "node"]]) {
    $(id).addEventListener("change", (e) => { S.doc.magnet[key] = e.target.checked; persistSoon(); });
  }
  $("magnet-px").addEventListener("input", (e) => {
    S.doc.magnet.px = Number(e.target.value);
    $("magnet-px-out").textContent = `${e.target.value}px`;
    persistSoon();
  });
  $("show-hidden").addEventListener("change", (e) => { S.doc.showHidden = e.target.checked; updateChrome(); persistSoon(); requestDraw(); });
  $("img-opacity").addEventListener("input", (e) => {
    if (!S.doc.image) return;
    if (!e.target.dataset.armed) { pushHistory(); e.target.dataset.armed = "1"; }
    S.doc.image.opacity = Number(e.target.value) / 100;
    $("img-opacity-out").textContent = `${e.target.value}%`;
    persistSoon();
    requestDraw();
  });
  $("img-opacity").addEventListener("pointerup", (e) => { delete e.target.dataset.armed; });
  $("img-blend").addEventListener("change", (e) => {
    if (!S.doc.image) return;
    transact(() => { S.doc.image.blend = e.target.value; });
  });
  $("img-hide").addEventListener("click", () => { if (S.doc.image) transact(() => { S.doc.image.visible = S.doc.image.visible === false; }); });
  $("img-lock").addEventListener("click", () => { if (S.doc.image) transact(() => { S.doc.image.locked = !S.doc.image.locked; }); });
  $("img-clear").addEventListener("click", () => { S.selection = { type: "image" }; deleteSelection(); });
  $("img-fit").addEventListener("click", () => {
    if (!S.doc.image || !S.imageEl) return;
    transact(() => {
      const long = Math.min(S.viewW, S.viewH) / S.cam.k * 0.72;
      const aspect = S.imageEl.naturalWidth / S.imageEl.naturalHeight;
      const w = S.imageEl.naturalWidth >= S.imageEl.naturalHeight ? long : long * aspect;
      const h = S.imageEl.naturalWidth >= S.imageEl.naturalHeight ? long / aspect : long;
      S.doc.image.w = w;
      S.doc.image.h = h;
      S.doc.image.x = S.cam.x - w / 2;
      S.doc.image.y = S.cam.y - h / 2;
    });
  });
  $("file-image").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) await placeImageFile(file);
  });
  $("file-project").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try { await importProject(await file.text()); }
    catch (err) { console.warn(err); }
  });

  board.addEventListener("pointerdown", onDown);
  board.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  board.addEventListener("pointerleave", () => {
    if (!S.drag && !S.draft) { S.magnetHit = null; S.hover = null; requestDraw(); updateHud(); }
  });
  board.addEventListener("wheel", (e) => {
    e.preventDefault();
    const rect = board.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.08 : 1 / 1.08);
  }, { passive: false });
  board.addEventListener("contextmenu", (e) => e.preventDefault());
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", (e) => {
    if (e.key === " " || e.code === "Space") { S.space = false; updateChrome(); }
  });
  new ResizeObserver(() => resize()).observe($("stage"));

  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    dragDepth += 1;
    $("drop").classList.add("is-on");
  });
  window.addEventListener("dragover", (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    dragDepth -= 1;
    if (dragDepth <= 0) { dragDepth = 0; $("drop").classList.remove("is-on"); }
  });
  window.addEventListener("drop", async (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    dragDepth = 0;
    $("drop").classList.remove("is-on");
    const file = [...e.dataTransfer.files][0];
    if (!file) return;
    if (file.type.startsWith("image/")) await placeImageFile(file);
    else if (file.type.includes("json") || file.name.endsWith(".json")) {
      try { await importProject(await file.text()); } catch (err) { console.warn(err); }
    }
  });
  window.addEventListener("paste", async (e) => {
    const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith("image/"));
    if (!item) return;
    e.preventDefault();
    const file = item.getAsFile();
    if (file) await placeImageFile(file);
  });
}

function onKey(e) {
  const typing = e.target.matches("input, textarea, select");
  if (e.key === "Escape") {
    S.draft = null;
    S.selection = null;
    if (typing) e.target.blur();
    updateChrome();
    renderInspector();
    requestDraw();
    return;
  }
  if (typing) return;
  const meta = e.metaKey || e.ctrlKey;
  if (meta && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (meta && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
  if (meta && e.key.toLowerCase() === "d") { e.preventDefault(); duplicateSelection(); return; }
  if (e.key === " " || e.code === "Space") { e.preventDefault(); S.space = true; updateChrome(); return; }
  if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelection(); return; }
  if (e.key === "f" || e.key === "F") { fitContent(); return; }
  if (e.key === "m" || e.key === "M") { S.doc.magnet.on = !S.doc.magnet.on; updateChrome(); persistSoon(); return; }
  if (e.key === "g" || e.key === "G") { S.doc.snap = !S.doc.snap; updateChrome(); persistSoon(); return; }
  if (e.key === "Enter" && selectedEdgeIds().length) { applyFillSelection(); return; }
  if (e.key.toLowerCase() === "h" && (S.selection?.type === "edge" || S.selection?.type === "edges")) {
    const shape = shapeById(S.selection.shapeId);
    if (!shape) return;
    transact(() => {
      for (const id of selectedEdgeIds()) {
        const at = shape.hidden.indexOf(id);
        if (at >= 0) shape.hidden.splice(at, 1);
        else shape.hidden.push(id);
      }
    });
    return;
  }
  const tools = { v: "select", c: "circle", l: "line", e: "edge", i: "image", h: "pan" };
  if (tools[e.key.toLowerCase()] && !meta) { setTool(tools[e.key.toLowerCase()]); return; }
  if (e.key.startsWith("Arrow") && S.selection) {
    e.preventDefault();
    const step = e.shiftKey ? (S.doc.grid || 24) : 1;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    if (!e.repeat) pushHistory();
    nudge(dx, dy);
    rebuildAll();
    afterChange();
  }
}

function boot() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem("enkei.v1") || "null"); } catch { saved = null; }
  if (saved?.doc?.shapes) {
    S.doc = normalizeDoc(saved.doc);
    S.cam = saved.cam && Number(saved.cam.k) > 0 ? saved.cam : { x: 0, y: 0, k: 1 };
  } else {
    S.doc = freshDoc(null);
  }
  rebuildAll();
  bind();
  resize();
  renderInspector();
  updateChrome();
  idbGet("image").then((src) => {
    if (src && S.doc.image) applyImageSrc(src);
  });
  window.__enkei = {
    get doc() { return S.doc; },
    get cam() { return S.cam; },
    loadSample,
    snap: (x, y, opts) => snapWorld(x, y, opts || {}),
    setTool,
    worldToScreen(x, y) {
      return {
        x: (x - S.cam.x) * S.cam.k + S.viewW / 2,
        y: (y - S.cam.y) * S.cam.k + S.viewH / 2,
      };
    },
    view,
  };
}

boot();
