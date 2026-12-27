// Something copied elsewhere and fed to the donut from outside the app: the Copied clipboard on your PC
// (joyvis donut/) sends what it was and the page it came from. It's sorted with the donut's own rules
// (sources.js sortDrop), with one more: words copied off somebody's web page are a quote with that page as
// its "where", never a thought of yours. Pure, so the app and tools/research.mjs file things the same way.

import { newId } from "./ids.js";
import { mediaPath, MIME_EXT } from "./format.js";
import { sortDrop, parseShared, makeSource, findDuplicate, normalizeUrl, siteOf, statusPatch } from "./sources.js";
import { makePin, makeString, placeNear, defaultSize, boardParts } from "./boards.js";

// Pages where the words are your own: this app, wherever it's served from.
const OWN = /^https?:\/\/(?:sandstormveg\.github\.io|localhost|127\.0\.0\.1)(?:[:/]|$)/i;

/** Were these words copied off someone's web page? */
export const isQuotation = (from) => !!normalizeUrl(from?.url) && !OWN.test(from.url);

/** Where something was copied from, as a line a person can use: "Page title — https://…". */
export function whereFrom(from) {
  const url = normalizeUrl(from?.url);
  return [String(from?.title || "").replace(/\s+/g, " ").trim().slice(0, 200), url].filter(Boolean).join(" — ");
}

const clip = (s, most, keep) => (s.length > most ? `${s.slice(0, keep).replace(/\s+\S*$/, "")}…` : s);

/** A quote's record fields: its first words as the title, the words untouched. */
export function quoteFields({ text, who }, from) {
  const where = whereFrom(from);
  return {
    kind: "thought", title: `“${clip(text.replace(/\s+/g, " "), 90, 87)}”`, authors: who ? [who] : undefined,
    quotes: [{ text, ...(where ? { where } : {}) }], site: isQuotation(from) ? siteOf(from.url) : undefined,
  };
}

/** The picture of an image source (or null). */
export const imageOf = (s) => (s?.kind === "image" && s.media?.find((m) => m.type === "photo")) || null;

/** A pin's size for an image: its own shape, about 260px across, with room for a caption. */
export function imagePinSize(s, width = 260) {
  const m = imageOf(s);
  const ratio = m?.width && m?.height ? m.height / m.width : 0.75;
  return { w: width, h: Math.round(Math.min(2.2, Math.max(0.35, ratio)) * (width - 8)) + 22 };
}

/**
 * What one drop becomes. drop: { text?, picture?: { mime, width, height, name? }, from?: { url, title } }.
 * Returns [{ sort, record, existing }]; `existing` means it was saved already and nothing new is needed.
 * A picture's record names where its two files go (media[0].path and .thumb); the caller puts them there.
 */
export function recordsFromDrop(drop, sources, { now, device = "", via = "clipboard" } = {}) {
  const at = { now, device, via };
  const known = [...sources];
  const add = (sort, fields) => { const record = makeSource({ status: "inbox", ...fields }, at); known.push(record); return { sort, record, existing: false }; };
  if (drop.picture) {
    const p = drop.picture;
    const id = newId("m", now);
    const day = String(now).slice(0, 10);
    const ext = MIME_EXT[p.mime] || "jpg";
    const media = { id, type: "photo", mime: p.mime || "image/jpeg", path: mediaPath(day, id, ext), thumb: mediaPath(day, id, ext, { thumb: true }), width: p.width, height: p.height };
    const page = isQuotation(drop.from) ? String(drop.from.title || "").replace(/\s+/g, " ").trim() : "";
    return [add("image", { kind: "image", title: page ? `Picture from ${clip(page, 90, 87)}` : `Picture · ${day}`, media: [media], site: page ? siteOf(drop.from.url) : undefined,
      body: page ? `Copied from ${whereFrom(drop.from)}` : "" })];
  }
  return sortDrop(drop.text).map((it) => {
    if (it.sort === "quote" || (it.sort === "thought" && isQuotation(drop.from))) return add("quote", quoteFields(it, drop.from));
    if (it.sort === "thought") {
      const first = it.text.split("\n")[0].trim();
      const long = first.length > 120;
      return add("thought", { kind: "thought", title: clip(first, 120, 117), body: long || it.text !== first ? it.text : "" });
    }
    const shared = parseShared({ text: it.text });
    const old = findDuplicate(known, { url: shared.url, doi: shared.doi });
    if (old) return { sort: "dup", record: old, existing: true };
    return add(it.sort, { url: shared.url || `https://doi.org/${shared.doi}`, title: shared.title, doi: shared.doi || undefined });
  });
}

/**
 * Filing something from the Deposit to a home (deposit.js suggestHomes): a pin on the board beside the pins it
 * shares most with, tied by red string (noticed, not synthesised), or a link from a piece of writing. A thought
 * becomes "filed"; a link waiting in the Deposit moves to To read. Returns { records, pin }: save them all.
 */
export function filing(source, home, records, { now }) {
  const out = [];
  let pin = null;
  if (home.kind === "board") {
    const { pins } = boardParts(records, home.id);
    const near = (home.near || []).filter((n) => pins.some((p) => p.id === n.id));
    const size = imageOf(source) ? imagePinSize(source) : defaultSize("source");
    const spot = placeNear(pins, { anchor: pins.find((p) => p.id === near[0]?.id) || null, ...size });
    pin = makePin({ board: home.id, kind: "source", source: source.id, title: source.title, ...size, ...spot }, { now });
    out.push(pin);
    for (const n of near) out.push(makeString({ board: home.id, from: pin.id, to: n.id, label: n.shared?.length ? `shares: ${n.shared.slice(0, 3).join(", ")}` : undefined }, { now }));
  } else if (home.kind === "piece") {
    const p = records.find((r) => r.id === home.id && !r.deleted);
    if (p) out.push({ ...p, sources: [...new Set([...(p.sources || []), source.id])], updated: now });
  }
  if (source.status === "inbox") out.push({ ...source, ...(source.kind === "thought" ? { status: "filed" } : statusPatch(source, "to-read", now)) });
  return { records: out, pin };
}
