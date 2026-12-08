import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyze,
  collectMagnetTargets,
  facesOf,
  isFilled,
  parseColor,
  restoreFaces,
  snapshotFaces,
  snapPoint,
} from "../js/geometry.js";

const hidden = (result, pred) => new Set(result.edges.filter(pred).map((e) => e.id));

function circle(id, cx, cy, r) {
  return { id, type: "circle", cx, cy, r };
}
function line(id, x1, y1, x2, y2) {
  return { id, type: "line", x1, y1, x2, y2 };
}

test("parseColor accepts short, full, and alpha hex", () => {
  assert.equal(parseColor("#c24").hex6, "#CC2244");
  assert.equal(parseColor("1f4e79").css, "#1F4E79");
  const a = parseColor("#C4472F80");
  assert.equal(a.hex6, "#C4472F");
  assert.ok(Math.abs(a.a - 128 / 255) < 1e-9);
  assert.equal(parseColor("red"), null);
  assert.equal(parseColor("#12"), null);
});

test("one circle fills its disk and nothing outside", () => {
  const { faces } = analyze([circle("a", 0, 0, 10)]);
  assert.equal(faces.length, 1);
  assert.ok(isFilled(faces, 0, 0, true));
  assert.ok(!isFilled(faces, 20, 0, true));
  const off = analyze([circle("a", 0, 0, 10)], new Set(["circ:a"]));
  assert.equal(off.faces.length, 0);
});

test("square of four lines fills its interior until one edge is hidden", () => {
  const prims = [
    line("a", 0, 0, 100, 0),
    line("b", 100, 0, 100, 100),
    line("c", 100, 100, 0, 100),
    line("d", 0, 100, 0, 0),
  ];
  const open = analyze(prims);
  assert.equal(open.faces.length, 1);
  assert.ok(Math.abs(open.faces[0].area - 10000) < 1);
  assert.ok(isFilled(open.faces, 50, 50, true));
  assert.ok(!isFilled(open.faces, -10, 50, true));
  const hide = hidden(open, (e) => e.primitiveId === "a");
  const cut = analyze(prims, hide);
  assert.equal(cut.faces.length, 0);
  assert.ok(!isFilled(cut.faces, 50, 50, true));
});

test("a chord hides one arc and leaves a single circular segment", () => {
  const prims = [
    circle("c", 0, 0, 10),
    line("l", -10, 0, 10, 0),
  ];
  const open = analyze(prims);
  const arcs = open.edges.filter((e) => e.type === "arc");
  assert.equal(arcs.length, 2);
  assert.ok(isFilled(open.faces, 0, -5, true));
  assert.ok(isFilled(open.faces, 0, 5, true));
  const lower = arcs.find((e) => e.my > 0);
  const cut = analyze(prims, new Set([lower.id]));
  assert.equal(cut.faces.length, 1);
  assert.ok(isFilled(cut.faces, 0, -5, true));
  assert.ok(!isFilled(cut.faces, 0, 5, true));
});

test("two overlapping circles fill the union, the lens, or a crescent", () => {
  const prims = [circle("a", 0, 0, 10), circle("b", 10, 0, 10)];
  const open = analyze(prims);
  assert.equal(open.faces.length, 3);
  assert.ok(isFilled(open.faces, 5, 0, true));
  assert.ok(isFilled(open.faces, -2, 0, true));
  assert.ok(!isFilled(open.faces, 0, 20, true));
  const unionArea = open.faces.reduce((s, f) => s + f.area, 0);
  assert.ok(unionArea > 500 && unionArea < 520, `union area ${unionArea}`);

  const majors = hidden(open, (e) => e.type === "arc" && e.sweep > Math.PI);
  const lens = analyze(prims, majors);
  assert.equal(lens.faces.length, 1);
  assert.ok(isFilled(lens.faces, 5, 0, true));
  assert.ok(!isFilled(lens.faces, -2, 0, true));

  const crescentHide = hidden(open, (e) => e.type === "arc" && e.mx > 5);
  const crescent = analyze(prims, crescentHide);
  assert.ok(isFilled(crescent.faces, -2, 0, true));
  assert.ok(!isFilled(crescent.faces, 5, 0, true));
  assert.ok(!isFilled(crescent.faces, 12, 0, true));
});

test("concentric circles punch a hole only when hole mode is on", () => {
  const prims = [circle("o", 0, 0, 20), circle("i", 0, 0, 8)];
  const { faces } = analyze(prims);
  assert.equal(faces.length, 2);
  assert.ok(isFilled(faces, 14, 0, true));
  assert.ok(!isFilled(faces, 0, 0, true));
  assert.ok(isFilled(faces, 0, 0, false));
});

test("diagonal splits a square into two triangles", () => {
  const prims = [
    line("a", 0, 0, 100, 0),
    line("b", 100, 0, 100, 100),
    line("c", 100, 100, 0, 100),
    line("d", 0, 100, 0, 0),
    line("e", 0, 0, 100, 100),
  ];
  const { faces } = analyze(prims);
  assert.equal(faces.length, 2);
  assert.ok(isFilled(faces, 80, 20, true));
  assert.ok(isFilled(faces, 20, 80, true));
  const area = faces.reduce((s, f) => s + f.area, 0);
  assert.ok(Math.abs(area - 10000) < 2, `area ${area}`);
  const hideTop = hidden({ edges: analyze(prims).edges }, (e) => e.primitiveId === "a");
  const rest = analyze(prims, hideTop);
  assert.ok(!isFilled(rest.faces, 80, 20, true));
  assert.ok(isFilled(rest.faces, 20, 80, true));
});

test("a line that runs past a circle cuts only the disk", () => {
  const prims = [circle("c", 0, 0, 10), line("l", -30, 0, 30, 0)];
  const { edges, faces } = analyze(prims);
  assert.equal(edges.filter((e) => e.type === "arc").length, 2);
  assert.equal(edges.filter((e) => e.type === "segment").length, 3);
  assert.ok(isFilled(faces, 0, -5, true));
  assert.ok(isFilled(faces, 0, 5, true));
  assert.ok(!isFilled(faces, 20, 0, true));
  const area = faces.reduce((s, f) => s + f.area, 0);
  assert.ok(Math.abs(area - Math.PI * 100) < 2, `area ${area}`);
});

test("magnet snaps to the canvas center, a circle center, and a circle edge", () => {
  const shapes = [{
    visible: true,
    primitives: [circle("c", 100, 0, 40), line("l", 0, 80, 40, 80)],
  }];
  const targets = collectMagnetTargets(shapes);
  const magnet = { on: true, px: 16, origin: true, center: true, edge: true, node: true };
  const base = { grid: 24, gridOn: true, zoom: 1, magnet, targets };

  const origin = snapPoint(6, -4, base);
  assert.equal(origin.kind, "origin");
  assert.equal(origin.x, 0);
  assert.equal(origin.y, 0);

  const center = snapPoint(108, 3, base);
  assert.equal(center.kind, "center");
  assert.equal(center.x, 100);
  assert.equal(center.y, 0);

  const edge = snapPoint(100 + 40 + 5, 0, base);
  assert.equal(edge.kind, "edge");
  assert.ok(Math.abs(Math.hypot(edge.x - 100, edge.y) - 40) < 1e-6);

  const grid = snapPoint(10, 10, { ...base, magnet: { ...magnet, on: false } });
  assert.equal(grid.source, "grid");
  assert.equal(grid.x, 0);
  assert.equal(grid.y, 0);

  const skipped = collectMagnetTargets(shapes, { skipPrimitiveIds: new Set(["c"]) });
  assert.ok(skipped.points.every((p) => p.primitiveId !== "c"));
  assert.equal(skipped.circles.length, 0);
});

test("magnet prefers a nearer rim over a farther center and can lock a tangent", () => {
  const magnet = { on: true, px: 16, origin: true, center: true, edge: true, node: true };
  const circles = [{ id: "c", cx: 0, cy: 0, r: 30 }];
  const targets = { points: [{ x: 0, y: 0, kind: "center", label: "円の中心", primitiveId: "c" }], circles };
  const rim = snapPoint(30 + 4, 0, { magnet, zoom: 1, gridOn: false, targets });
  assert.equal(rim.kind, "edge");
  assert.ok(Math.abs(rim.x - 30) < 1e-6);

  const tangent = snapPoint(22, 0, {
    magnet, zoom: 1, gridOn: false,
    targets: { points: [], circles: [{ id: "c", cx: 0, cy: 0, r: 10 }] },
    moving: { type: "center", r: 10 },
  });
  assert.equal(tangent.kind, "tangent");
  assert.ok(Math.abs(Math.hypot(tangent.x, tangent.y) - 20) < 1e-6);

  const radius = snapPoint(0, 108, {
    magnet, zoom: 1, gridOn: false,
    targets: { points: [], circles: [{ id: "b", cx: 100, cy: 0, r: 10 }] },
    moving: { type: "radius", cx: 0, cy: 0 },
  });
  assert.equal(radius.kind, "tangent");
  assert.ok(Math.abs(Math.hypot(radius.x, radius.y) - 110) < 1e-6);
});

test("facesOf fills only the loop made by the chosen edges", () => {
  const prims = [
    line("a", 0, 0, 100, 0),
    line("b", 100, 0, 100, 100),
    line("c", 100, 100, 0, 100),
    line("d", 0, 100, 0, 0),
    line("e", 0, 0, 100, 100),
  ];
  const open = analyze(prims);
  assert.equal(open.faces.length, 2);
  const pick = (...ids) => open.edges.filter((e) => ids.includes(e.primitiveId));
  const one = facesOf(pick("a", "b", "e"));
  assert.equal(one.length, 1);
  assert.ok(isFilled(one, 80, 20, true));
  assert.ok(!isFilled(one, 20, 80, true));
  assert.equal(facesOf(pick("a", "b")).length, 0);

  const lens = analyze([circle("p", 0, 0, 10), circle("q", 10, 0, 10)]);
  const minors = lens.edges.filter((e) => e.type === "arc" && e.sweep < Math.PI);
  const pocket = facesOf(minors);
  assert.equal(pocket.length, 1);
  assert.ok(isFilled(pocket, 5, 0, true));
  assert.ok(!isFilled(pocket, -2, 0, true));
});

test("a snapshotted fill stays put after the source edges are cut", () => {
  const prims = [
    line("a", 0, 0, 100, 0),
    line("b", 100, 0, 100, 100),
    line("c", 100, 100, 0, 100),
    line("d", 0, 100, 0, 0),
    line("e", 0, 0, 100, 100),
  ];
  const open = analyze(prims);
  const locked = restoreFaces(snapshotFaces(facesOf(open.edges.filter((e) => ["a", "b", "e"].includes(e.primitiveId)))));
  const cut = analyze([...prims, line("f", 48, 0, 96, 48)]);
  assert.equal(locked.length, 1);
  assert.ok(isFilled(locked, 80, 12, true));
  assert.ok(isFilled(locked, 90, 50, true));
  assert.ok(!isFilled(locked, 20, 80, true));
  assert.ok(cut.edges.some((e) => e.primitiveId === "f"));
});

test("edge ids stay put when a circle moves without a topology change", () => {
  const a = analyze([circle("a", 0, 0, 10), circle("b", 10, 0, 10)]);
  const b = analyze([circle("a", 2, 1, 10), circle("b", 12, 1, 10)]);
  assert.deepEqual(a.edges.map((e) => e.id).sort(), b.edges.map((e) => e.id).sort());
});
