// Arranging pins: align and spread a selection, snap a moving pin to its neighbours, and
// find what a marquee touches. These are the hand tools of a whiteboard (Excalidraw's
// align bar and smart guides); the maths first came from the Chalkboard prototype
// (src/utils/autoLayout.ts and geometry.ts), rewritten here so equal spacing really is
// equal and the first and last pins never move.
//
// Every function takes plain {id, x, y, w, h} boxes and returns new positions, never
// changes its input, so the board can save only what moved. Pure: no DOM.

export const ALIGNMENTS = {
  left: "Left edges",
  center: "Centres, across",
  right: "Right edges",
  top: "Top edges",
  middle: "Centres, down",
  bottom: "Bottom edges",
  spread_h: "Spread across",
  spread_v: "Spread down",
};

const round = (n) => Math.round(n);

/** The box around some pins. */
export function boundsOfBoxes(boxes) {
  if (!boxes.length) return null;
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w));
  const y1 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * New positions for `boxes` aligned as `how` says: { id: {x, y} } for the ones that move.
 * Aligning needs two pins; spreading needs three (the outer two stay, the gaps between
 * all of them become equal).
 */
export function arrange(boxes, how) {
  const out = {};
  const b = boundsOfBoxes(boxes);
  if (!b) return out;
  const set = (p, x, y) => { if (round(x) !== p.x || round(y) !== p.y) out[p.id] = { x: round(x), y: round(y) }; };
  if (how === "spread_h" || how === "spread_v") {
    if (boxes.length < 3) return out;
    const h = how === "spread_h";
    const sorted = [...boxes].sort((p, q) => (h ? p.x + p.w / 2 - (q.x + q.w / 2) : p.y + p.h / 2 - (q.y + q.h / 2)));
    const size = (p) => (h ? p.w : p.h);
    const start = h ? sorted[0].x : sorted[0].y;
    const end = h ? sorted.at(-1).x + sorted.at(-1).w : sorted.at(-1).y + sorted.at(-1).h;
    const gap = (end - start - sorted.reduce((s, p) => s + size(p), 0)) / (sorted.length - 1);
    let at = start;
    for (const p of sorted) {
      if (h) set(p, at, p.y); else set(p, p.x, at);
      at += size(p) + gap;
    }
    return out;
  }
  if (boxes.length < 2) return out;
  for (const p of boxes) {
    if (how === "left") set(p, b.x, p.y);
    else if (how === "center") set(p, b.x + b.w / 2 - p.w / 2, p.y);
    else if (how === "right") set(p, b.x + b.w - p.w, p.y);
    else if (how === "top") set(p, p.x, b.y);
    else if (how === "middle") set(p, p.x, b.y + b.h / 2 - p.h / 2);
    else if (how === "bottom") set(p, p.x, b.y + b.h - p.h);
  }
  return out;
}

/**
 * Snap a moving box to the others: if its left, centre or right comes within `threshold`
 * of another box's left, centre or right, it moves to line up (and the same down the
 * page). Returns the nudge and the guide lines to draw, in board units.
 */
export function snapBox(box, others, threshold = 6) {
  const xs = (b) => [b.x, b.x + b.w / 2, b.x + b.w];
  const ys = (b) => [b.y, b.y + b.h / 2, b.y + b.h];
  let best = { x: null, y: null };
  for (const o of others) {
    for (const [mine, theirs, axis] of [[xs(box), xs(o), "x"], [ys(box), ys(o), "y"]]) {
      for (const m of mine) for (const t of theirs) {
        const d = t - m;
        if (Math.abs(d) <= threshold && (best[axis] == null || Math.abs(d) < Math.abs(best[axis].d))) best[axis] = { d, at: t, o };
      }
    }
  }
  const dx = best.x ? best.x.d : 0;
  const dy = best.y ? best.y.d : 0;
  const moved = { ...box, x: box.x + dx, y: box.y + dy };
  const guides = [];
  if (best.x) {
    const o = best.x.o;
    guides.push({ x1: best.x.at, y1: Math.min(moved.y, o.y) - 12, x2: best.x.at, y2: Math.max(moved.y + moved.h, o.y + o.h) + 12 });
  }
  if (best.y) {
    const o = best.y.o;
    guides.push({ x1: Math.min(moved.x, o.x) - 12, y1: best.y.at, x2: Math.max(moved.x + moved.w, o.x + o.w) + 12, y2: best.y.at });
  }
  return { dx, dy, guides };
}

/** The boxes a marquee touches (any overlap), or only those wholly inside it with `inside`. */
export function inMarquee(rect, boxes, { inside = false } = {}) {
  const r = { x: Math.min(rect.x, rect.x + rect.w), y: Math.min(rect.y, rect.y + rect.h), w: Math.abs(rect.w), h: Math.abs(rect.h) };
  return boxes.filter((b) => (inside
    ? b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h
    : b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y)).map((b) => b.id);
}

// ---- resizing from any side, as in whiteboard apps
// Eight handles: four corners and four edges. A handle names the sides it moves:
// n (top), s (bottom), e (right), w (left). Shift keeps the shape's proportions, Alt resizes
// from the centre, and a box never flips inside out: it stops at its smallest size instead.
export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
export const HANDLE_CURSORS = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };

/**
 * The box after dragging `handle` by (dx, dy) board units from `start`.
 * Options: keepRatio (Shift), fromCenter (Alt), min [w, h].
 */
export function resizeBox(start, handle, dx, dy, { keepRatio = false, fromCenter = false, min = [40, 40] } = {}) {
  const left = handle.includes("w");
  const right = handle.includes("e");
  const top = handle.includes("n");
  const bottom = handle.includes("s");
  const k = fromCenter ? 2 : 1;
  let w = start.w + (right ? dx * k : left ? -dx * k : 0);
  let h = start.h + (bottom ? dy * k : top ? -dy * k : 0);
  const [minW, minH] = min;
  if (keepRatio && start.w > 0 && start.h > 0) {
    const sx = w / start.w;
    const sy = h / start.h;
    // A corner follows whichever way you dragged further; an edge drives the other side.
    let s = (left || right) && (top || bottom) ? (Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy) : left || right ? sx : sy;
    s = Math.max(s, minW / start.w, minH / start.h);
    w = start.w * s;
    h = start.h * s;
  } else {
    w = Math.max(minW, w);
    h = Math.max(minH, h);
  }
  const cx = start.x + start.w / 2;
  const cy = start.y + start.h / 2;
  // Whatever doesn't move stays put: the opposite side, or the centre.
  const x = fromCenter || (!left && !right) ? cx - w / 2 : left ? start.x + start.w - w : start.x;
  const y = fromCenter || (!top && !bottom) ? cy - h / 2 : top ? start.y + start.h - h : start.y;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/**
 * Snap the sides a handle moves to the edges and centres of the boxes around it.
 * Returns the adjusted box and guide lines, like snapBox. Proportional and centred resizes
 * aren't snapped (a snapped side would pull the others off).
 */
export function snapResize(box, handle, others, threshold = 6) {
  const out = { ...box };
  const guides = [];
  const lines = (o, axis) => (axis === "x" ? [o.x, o.x + o.w / 2, o.x + o.w] : [o.y, o.y + o.h / 2, o.y + o.h]);
  const best = (value, axis) => {
    let hit = null;
    for (const o of others) for (const t of lines(o, axis)) {
      const d = t - value;
      if (Math.abs(d) <= threshold && (!hit || Math.abs(d) < Math.abs(hit.d))) hit = { d, at: t, o };
    }
    return hit;
  };
  const sides = [];
  if (handle.includes("w")) sides.push(["x", "start"]);
  if (handle.includes("e")) sides.push(["x", "end"]);
  if (handle.includes("n")) sides.push(["y", "start"]);
  if (handle.includes("s")) sides.push(["y", "end"]);
  for (const [axis, end] of sides) {
    const size = axis === "x" ? "w" : "h";
    const value = end === "start" ? out[axis] : out[axis] + out[size];
    const hit = best(value, axis);
    if (!hit) continue;
    if (end === "start") { out[axis] += hit.d; out[size] -= hit.d; } else out[size] += hit.d;
    const o = hit.o;
    guides.push(axis === "x"
      ? { x1: hit.at, y1: Math.min(out.y, o.y) - 12, x2: hit.at, y2: Math.max(out.y + out.h, o.y + o.h) + 12 }
      : { x1: Math.min(out.x, o.x) - 12, y1: hit.at, x2: Math.max(out.x + out.w, o.x + o.w) + 12, y2: hit.at });
  }
  return { box: out, guides };
}

/** Where a nudge moves things: 1 board unit, or 10 with Shift (as in most drawing apps). */
export function nudgeDelta(key, big = false) {
  const n = big ? 10 : 1;
  return { ArrowLeft: [-n, 0], ArrowRight: [n, 0], ArrowUp: [0, -n], ArrowDown: [0, n] }[key] || null;
}
