// What a pin says from far away. Zoomed out, its own words shrink to a smudge; instead it shows a few
// words that stay the same size on screen: its title, what it is (and whether it waits on you), and a
// small picture. A bit closer, one to three lines of what it says. Silica asked for this on 1 Jan 2027.
// It only ever fills the pin's own box, so nothing on the board moves or overlaps.
// Pure: no DOM here (src/research/views/board.js draws it).

import { stripFormat } from "./textformat.js";

/** Under this many px on screen, a pin's own words can't be read. */
export const READABLE_PX = 7;

const PAD = 8; // both sides together
const KICKER = 13, LINE = 15, SUM = 14, CHAR = 6.6;

const words = (s) => stripFormat(String(s || ""))
  .replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "").replace(/[*`]|__/g, "").replace(/[ \t]+/g, " ").trim();

/** { title, summary } from a pin's title and body: without a title, its first sentence is the title. */
export function digestWords(title, body) {
  const t = words(title).replace(/\s+/g, " "), b = words(body);
  if (t) {
    const rest = b.replace(/\s+/g, " ");
    return { title: t, summary: (rest.startsWith(t) ? rest.slice(t.length).replace(/^[\s.:·—-]+/, "") : rest).slice(0, 400) }; // not the same words twice
  }
  const first = b.split("\n")[0];
  const cut = first.match(/^.{8,90}?[.!?:](?=\s)/)?.[0] || first;
  return { title: cut, summary: b.slice(cut.length).replace(/\s+/g, " ").trim().slice(0, 400) };
}

/**
 * How much fits in a box of w × h px on screen: lines of title and summary, and whether the kicker
 * (type and status) and the picture have room. Whole lines only, so no word is ever cut in half.
 */
export function digestLayout(w, h, { title = "", summary = "", thumb = false } = {}) {
  const W = w - PAD, H = h - PAD + 2;
  if (W < 26 || H < LINE) return { mode: "dot", kicker: false, title: 0, summary: 0, thumb: false };
  const mid = W >= 110 && H >= 54;
  const kicker = H >= KICKER + LINE && W >= 44;
  let left = H - (kicker ? KICKER : 0);
  const lines = Math.max(1, Math.min(mid ? 2 : 4, Math.floor(left / LINE), Math.ceil((title.length * CHAR * 1.15) / W) || 1));
  left -= lines * LINE;
  const sum = mid && summary ? Math.min(3, Math.floor(left / SUM)) : 0;
  left -= sum * SUM;
  return { mode: mid ? "mid" : "far", kicker, title: lines, summary: sum, thumb: !!thumb && left >= 24 };
}

/** The size a fitted pin's words come to, near enough to tell whether they can be read. */
export const fittedPx = (w, h, chars, max) => Math.max(1, Math.min(max, Math.sqrt((Math.max(1, w - 28) * Math.max(1, h - 34)) / (Math.max(1, chars) * 0.75))));
