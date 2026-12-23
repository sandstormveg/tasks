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
