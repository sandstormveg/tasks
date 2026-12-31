// Tidying a frame on the corkboard. Browser-side only (the research tool never lays out boards),
// so it lives here and not in src/core, which is bundled into the tool. Pure: no DOM.

const round = (n) => Math.round(n);
/**
 * Tidy a frame (Silica, 23 Dec: "all of the cards moved to the top, so I don't have to do that all the
 * time"): what sits directly in it is packed from its top-left corner in reading order (top to bottom,
 * then left to right), wrapping at the frame's width, and the frame shrinks or grows to fit. A frame
 * inside it moves as one piece; its own contents are the caller's to carry. Returns
 * { moves: { id: {x, y} }, size: {w, h} | null }, only what changes.
 */
export function tidyFrame(frame, kids, { pad = 20, top = 36, gap = 14, minH = 110 } = {}) {
  const moves = {};
  const x0 = frame.x + pad;
  const right = frame.x + Math.max(frame.w, Math.max(0, ...kids.map((k) => k.w)) + pad * 2) - pad;
  // Rows first: a pin starts a new row when its top is below the middle of the row so far.
  const sorted = [...kids].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const k of sorted) {
    const row = rows.at(-1);
    if (row && k.y < row.y + row.h / 2) { row.items.push(k); row.h = Math.max(row.h, k.h); } else rows.push({ y: k.y, h: k.h, items: [k] });
  }
  let y = frame.y + top;
  let bottom = y;
  for (const row of rows) {
    let x = x0;
    let rowH = 0;
    for (const k of row.items.sort((a, b) => a.x - b.x)) {
      if (x > x0 && x + k.w > right) { y += rowH + gap; x = x0; rowH = 0; }
      if (round(x) !== k.x || round(y) !== k.y) moves[k.id] = { x: round(x), y: round(y) };
      x += k.w + gap;
      rowH = Math.max(rowH, k.h);
      bottom = Math.max(bottom, y + k.h);
    }
    y += rowH + gap;
  }
  const w = round(right + pad - frame.x);
  const h = round(Math.max(minH, bottom + pad - frame.y));
  return { moves, size: w !== frame.w || h !== frame.h ? { w, h } : null };
}

const centre = (p) => ({ x: p.x + p.w / 2, y: p.y + p.h / 2 });
const overlapsX = (p, a, b) => p.x < b && p.x + p.w > a;

/**
 * Tidy a frame on a whole board: tidyFrame for what sits directly in it, with each frame inside carried
 * as one piece, drawings carried with the card they're drawn on, and room made when the frame grows.
 * `framesOf` comes from src/core/boards.js. Returns the changed pins as full records.
 *
 * Making room: a frame that grows taller would otherwise swallow the pins and frames below it (stacked
 * frames sit close together), and they'd be packed into it next time. So everything below the frame's
 * old bottom, under the outermost frame it sits in, moves down by the growth, and the frames it sits in
 * grow by the same amount so nothing falls out of them.
 */
export function planTidy(f, pins, framesOf) {
  const byId = new Map(pins.map((p) => [p.id, p]));
  const within = (c, id) => c.id !== id && framesOf(c, pins).some((g) => g.id === id);
  const inside = pins.filter((c) => c.id !== f.id && framesOf(c, pins)[0]?.id === f.id);
  // Something drawn over a card goes where the card goes; a drawing on its own is packed like a card.
  const over = new Map();
  for (const d of inside.filter((c) => c.kind === "drawing")) {
    const { x, y } = centre(d);
    const host = inside.find((c) => c.kind !== "drawing" && x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h);
    if (host) over.set(d.id, host.id);
  }
  const kids = inside.filter((c) => !over.has(c.id));
  const { moves, size } = tidyFrame(f, kids);
  const out = new Map();
  const shift = (q, dx, dy) => out.set(q.id, { ...(out.get(q.id) || q), x: (out.get(q.id) || q).x + dx, y: (out.get(q.id) || q).y + dy });
  for (const [id, to] of Object.entries(moves)) {
    const q = byId.get(id);
    out.set(id, { ...q, ...to });
    if (q.kind === "frame") for (const c of pins) if (!moves[c.id] && within(c, q.id)) shift(c, to.x - q.x, to.y - q.y);
  }
  for (const [id, host] of over) {
    const to = moves[host], h = byId.get(host), d = byId.get(id);
    if (to && h && d) shift(d, to.x - h.x, to.y - h.y);
  }
  if (!size) return [...out.values()];
  out.set(f.id, { ...(out.get(f.id) || f), ...size });
  const grow = f.y + size.h - (f.y + f.h);
  if (grow > 0) {
    const ancestors = framesOf(f, pins);
    const outer = ancestors.at(-1) || { x: f.x, w: Math.max(f.w, size.w) };
    const oldBottom = f.y + f.h;
    const family = new Set([f.id, ...pins.filter((c) => within(c, f.id)).map((c) => c.id), ...ancestors.map((a) => a.id)]);
    const below = new Set();
    for (const p of pins) {
      if (family.has(p.id)) continue;
      const underOuter = p.y >= oldBottom && overlapsX(p, outer.x, outer.x + outer.w);
      const underFrame = centre(p).y > oldBottom && overlapsX(p, f.x, f.x + size.w);
      if (underOuter || underFrame) below.add(p.id);
    }
    // A frame that moves takes everything in it, even what sits outside the line.
    for (const id of [...below]) if (byId.get(id).kind === "frame") for (const c of pins) if (!family.has(c.id) && within(c, id)) below.add(c.id);
    for (const id of below) shift(byId.get(id), 0, grow);
    for (const a of ancestors) out.set(a.id, { ...(out.get(a.id) || a), h: a.h + grow });
  }
  return [...out.values()];
}
