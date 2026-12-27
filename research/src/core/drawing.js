// Freehand drawing on the corkboard. A drawing is a pin whose strokes are kept as numbers, not as a
// picture, so it stays sharp at any zoom, each stroke can be rubbed out or undone, and a board that
// syncs between devices carries a few lines of text instead of an image.
//
//   strokes: [{ c: colour, w: width, d: "x y x y …" }]   in the drawing's own space
//   view:    [x, y, w, h]                                the part of that space the pin's box shows
//
// The pin's box (x, y, w, h) maps onto `view`, so moving or resizing a drawing never touches its strokes.
// Pure: no DOM.

export const INKS = [["ink", "Ink"], ["red", "Red"], ["blue", "Blue"], ["green", "Green"], ["yellow", "Yellow"], ["white", "White"]];
export const NIBS = [["thin", "Thin", 2], ["medium", "Medium", 4], ["thick", "Thick", 10]];
const MAX_STROKES = 400; // past this a new drawing starts, so one record never grows without end
const PAD = 8;

const r1 = (n) => Math.round(n * 10) / 10;

/** The points of a stroke, as [x, y] pairs. Anything that isn't a number is dropped, so it's safe to draw. */
export function pointsOf(stroke) {
  const n = String(stroke?.d || "").trim().split(/\s+/).map(Number);
  const out = [];
  for (let i = 0; i + 1 < n.length; i += 2) if (Number.isFinite(n[i]) && Number.isFinite(n[i + 1])) out.push([n[i], n[i + 1]]);
  return out;
}

const cleanWidth = (w) => Math.max(0.1, Math.min(400, Number(w) || 4));
const cleanInk = (c) => (INKS.some(([k]) => k === c) ? c : "ink");

/** Distance from a point to the segment a–b. */
function segDist([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Drop points that don't change the line by more than `tol` (Ramer–Douglas–Peucker). */
export function simplify(pts, tol = 0.5) {
  if (pts.length < 3) return pts.slice();
  const keep = new Set([0, pts.length - 1]);
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = 0, at = -1;
    for (let i = a + 1; i < b; i++) { const d = segDist(pts[i], pts[a], pts[b]); if (d > far) { far = d; at = i; } }
    if (far > tol) { keep.add(at); stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep.has(i));
}

/** An SVG path through the points, rounded at the corners; one point is a dot. */
export function pathOf(pts) {
  if (!pts.length) return "";
  const p = ([x, y]) => `${r1(x)} ${r1(y)}`;
  if (pts.length === 1) return `M${p(pts[0])}h0.01`;
  let d = `M${p(pts[0])}`;
  for (let i = 1; i < pts.length - 1; i++) d += `Q${p(pts[i])} ${p([(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2])}`;
  return `${d}L${p(pts.at(-1))}`;
}

/** What to draw for a pin: { view, strokes: [{ c, w, d }] }, checked, whatever the file held. */
export function drawingOf(pin) {
  const v = Array.isArray(pin?.view) ? pin.view.map(Number) : [];
  const view = v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0 ? v : [0, 0, pin?.w || 1, pin?.h || 1];
  const strokes = (Array.isArray(pin?.strokes) ? pin.strokes : []).map((s) => ({ c: cleanInk(s?.c), w: cleanWidth(s?.w), d: pathOf(pointsOf(s)) })).filter((s) => s.d);
  return { view, strokes };
}

/** Between the board and the drawing's own space. */
function mapping(pin) {
  const [vx, vy, vw, vh] = drawingOf(pin).view;
  const kx = pin.w / vw, ky = pin.h / vh;
  return { kx, ky, k: Math.sqrt(kx * ky), into: ([x, y]) => [vx + (x - pin.x) / kx, vy + (y - pin.y) / ky], out: ([x, y]) => [pin.x + (x - vx) * kx, pin.y + (y - vy) * ky] };
}

/** The box round some points, with room for the nib, in whole units. */
function boxOf(pts, w) {
  const pad = w / 2 + PAD;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const x = Math.floor(x0 - pad), y = Math.floor(y0 - pad);
  return { x, y, w: Math.max(24, Math.ceil(x1 + pad) - x), h: Math.max(24, Math.ceil(y1 + pad) - y) };
}
const union = (a, b) => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; };

/** The pin's box and view for a new board box. */
function reframe(pin, box) {
  const m = mapping(pin);
  const [x, y] = m.into([box.x, box.y]);
  return { x: box.x, y: box.y, w: box.w, h: box.h, view: [x, y, box.w / m.kx, box.h / m.ky].map((n) => Math.round(n * 1000) / 1000) };
}

/**
 * A stroke (points and width in board units) added to a drawing, or starting one: the fields to save,
 * { x, y, w, h, view, strokes }.
 */
export function addStroke(pin, pts, { c = "ink", w = 4 } = {}) {
  const box = boxOf(pts, w);
  const stroke = (into, k) => ({ c: cleanInk(c), w: Math.round((w / k) * 100) / 100, d: pts.map((p) => into(p).map(r1).join(" ")).join(" ") });
  if (!pin) return { ...box, view: [0, 0, box.w, box.h], strokes: [stroke(([x, y]) => [x - box.x, y - box.y], 1)] };
  const m = mapping(pin);
  return { ...reframe(pin, union(pin, box)), strokes: [...(pin.strokes || []), stroke(m.into, m.k)] };
}

/** Whether a new stroke belongs with this drawing: near it, and it isn't full. */
export function sameDrawing(pin, pts, gap = 400) {
  if (!pin || (pin.strokes || []).length >= MAX_STROKES) return false;
  const b = boxOf(pts, 0);
  return b.x < pin.x + pin.w + gap && b.y < pin.y + pin.h + gap && b.x + b.w > pin.x - gap && b.y + b.h > pin.y - gap;
}

/**
 * Rub out every stroke passing within `r` of a point (board units). Null if nothing was hit; otherwise the
 * fields to save, with the box drawn in round what's left. `strokes: []` means nothing is left.
 */
export function eraseAt(pin, point, r) {
  const m = mapping(pin);
  const at = m.into(point);
  const all = pin.strokes || [];
  const left = all.filter((s) => {
    const pts = pointsOf(s);
    const reach = r / m.k + cleanWidth(s.w) / 2;
    return !pts.some((p, i) => segDist(at, p, pts[i + 1] || p) <= reach);
  });
  if (left.length === all.length) return null;
  const boxes = left.map((s) => ({ pts: pointsOf(s).map(m.out), w: cleanWidth(s.w) * m.k })).filter((s) => s.pts.length).map((s) => boxOf(s.pts, s.w));
  return boxes.length ? { ...reframe(pin, boxes.reduce(union)), strokes: left } : { strokes: [] };
}
