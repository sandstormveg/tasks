// Read the cell values out of an Excel workbook (.xlsx), one table per tab, with no library:
// an .xlsx is a zip of XML (src/core/zip.js reads the zip). Values only: a formula gives the
// value Excel last saved for it, and colours, merged cells and charts are left behind. The
// original file is kept whole beside the sheets, so nothing in it is lost.

import { openZip } from "./zip.js";

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m);
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unxml(m[1]) : undefined; };
// All the text runs inside one string item: <t>, or rich text <r><t>; phonetic hints (<rPh>) skipped.
const textOf = (xml) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => unxml(m[1] || "")).join("");

/** "C12" -> [11, 2] (row, column), counted from 0. */
export function cellRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(String(ref || "").toUpperCase());
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64;
  return [+m[2] - 1, c - 1];
}

/** One worksheet's XML -> rows of strings, trimmed of empty rows and columns at the edges. */
export function sheetXmlRows(xml, shared = []) {
  const grid = [];
  let maxC = -1, nextRow = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const r = rm[1] && attr(rm[1], "r") ? +attr(rm[1], "r") - 1 : nextRow;
    nextRow = r + 1;
    let nextCol = 0;
    for (const cm of (rm[2] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const pos = cellRef(attr(cm[1], "r"));
      const c = pos ? pos[1] : nextCol;
      nextCol = c + 1;
      const t = attr(cm[1], "t");
      const inner = cm[2] || "";
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let out = "";
      if (t === "s") out = shared[+v] ?? "";
      else if (t === "inlineStr") out = textOf(inner);
      else if (t === "b") out = v === "1" ? "TRUE" : v == null ? "" : "FALSE";
      else if (v != null) out = unxml(v);
      if (out === "") continue;
      (grid[r] ||= [])[c] = out;
      if (c > maxC) maxC = c;
    }
  }
  const rows = Array.from({ length: grid.length }, (_, r) => Array.from({ length: maxC + 1 }, (_, c) => grid[r]?.[c] ?? ""));
  while (rows.length && rows[rows.length - 1].every((v) => v === "")) rows.pop();
  while (rows.length && rows[0].every((v) => v === "")) rows.shift();
  let left = 0;
  while (rows.length && left <= maxC && rows.every((r) => r[left] === "")) left++;
  return rows.map((r) => r.slice(left));
}

/** A workbook (bytes, Blob or File) -> [{ name, rows }], in tab order. Hidden tabs are left out. */
export async function readXlsx(input) {
  const zip = await openZip(input);
  const byName = new Map(zip.entries.map((e) => [e.name, e]));
  const text = async (n) => (byName.has(n) ? zip.readText(byName.get(n)) : "");
  const book = await text("xl/workbook.xml");
  if (!book) throw new Error("Not an Excel workbook (no xl/workbook.xml)");
  const rels = new Map([...(await text("xl/_rels/workbook.xml.rels")).matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target")]));
  const shared = [...(await text("xl/sharedStrings.xml")).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const out = [];
  for (const m of book.matchAll(/<sheet\b[^>]*>/g)) {
    if (attr(m[0], "state") && attr(m[0], "state") !== "visible") continue;
    let target = rels.get(attr(m[0], "r:id")) || "";
    if (!target) continue;
    target = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    const xml = await text(target);
    if (xml) out.push({ name: attr(m[0], "name") || `Sheet ${out.length + 1}`, rows: sheetXmlRows(xml, shared) });
  }
  return out;
}
