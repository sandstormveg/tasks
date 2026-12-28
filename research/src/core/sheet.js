// A sheet pin: a small table you edit on a research board. Its body is plain CSV (RFC 4180),
// so the file in the repo opens in Excel, Google Sheets or any text editor, and a dropped
// .csv file becomes one. The first row is the column names. Nothing here is a formula:
// totals are worked out when shown, never written into the cells.

import { parseCsv } from "./csv.js";

export const SHEET_STARTER = "Item,Amount,Notes\n,,\n,,";
export const MAX_SHEET_CELLS = 20000; // big enough for real lists, small enough to edit in one view

/** CSV text -> rows (arrays of strings), every row as wide as the widest. Always at least one row. */
export function sheetRows(text) {
  const rows = parseCsv(String(text ?? "").replace(/\r\n?/g, "\n"));
  const width = Math.max(1, ...rows.map((r) => r.length));
  const out = rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
  return out.length ? out : [Array(width).fill("")];
}

const needsQuotes = (s) => /[",\n\r]/.test(s) || /^\s|\s$/.test(s);
const cell = (v) => { const s = String(v ?? ""); return needsQuotes(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** Rows -> CSV text. Empty rows at the end are kept (a blank row to type in is part of the sheet). */
export function sheetCsv(rows) {
  const width = Math.max(1, ...rows.map((r) => r.length));
  return rows.map((r) => Array.from({ length: width }, (_, i) => cell(r[i]))).join("\n");
}

/** A cell as a number, or null. Accepts 1,234.5  $12  -3  45%  (spaces and currency signs ignored). */
export function cellNumber(v) {
  const s = String(v ?? "").trim().replace(/^[$€£¥]|[$€£¥]$/g, "").replace(/,(?=\d{3}(\D|$))/g, "").replace(/\s/g, "");
  if (!s || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?%?$/i.test(s)) return null;
  const n = Number(s.replace(/%$/, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Where the column names are. A workbook tab often starts with a title or a line of notes in
 * the first cell only: those lines stay in the sheet, shown above the table, and the first row
 * with two or more filled cells is the names row. A sheet with one column uses its first row.
 */
export function headerAt(rows) {
  if ((rows[0]?.length || 0) < 2) return 0;
  const filled = (r) => r.filter((v) => String(v ?? "").trim() !== "").length;
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    const n = filled(rows[i]);
    if (n >= 2) return i;
    if (n === 0 && i === 0) continue;
  }
  return 0;
}

/** { intro: lines above the names row, head: the names, body: the rows under it }. */
export function sheetParts(rows) {
  const h = headerAt(rows);
  return { intro: rows.slice(0, h).map((r) => r.filter((v) => String(v).trim()).join(" ")).filter(Boolean), head: rows[h], body: rows.slice(h + 1), at: h };
}

/**
 * Per column: how many numbers it holds, and their sum and average. A column counts as numbers
 * when most of its filled cells are numbers; missing cells are not zero, so they are skipped.
 */
export function columnTotals(rows) {
  const body = rows.slice(headerAt(rows) + 1);
  const width = rows[0]?.length || 0;
  return Array.from({ length: width }, (_, c) => {
    const filled = body.map((r) => r[c]).filter((v) => String(v ?? "").trim() !== "");
    const nums = filled.map(cellNumber).filter((n) => n != null);
    if (!nums.length || nums.length * 2 < filled.length) return null;
    const sum = nums.reduce((a, b) => a + b, 0);
    return { count: nums.length, sum: tidy(sum), avg: tidy(sum / nums.length) };
  });
}
const tidy = (n) => Math.round(n * 1e6) / 1e6;

/** The body rows sorted by one column (numbers as numbers, blanks last), header kept first. */
export function sortRows(rows, col, dir = 1) {
  const h = headerAt(rows);
  const top = rows.slice(0, h + 1), body = rows.slice(h + 1);
  const key = (r) => { const v = String(r[col] ?? "").trim(); return { blank: !v, n: cellNumber(v), v }; };
  const sorted = body.map((r, i) => ({ r, i, k: key(r) })).sort((a, b) => {
    if (a.k.blank !== b.k.blank) return a.k.blank ? 1 : -1;
    let d = a.k.n != null && b.k.n != null ? a.k.n - b.k.n : a.k.v.localeCompare(b.k.v, undefined, { numeric: true, sensitivity: "base" });
    return d * dir || a.i - b.i;
  });
  return [...top, ...sorted.map((x) => x.r)];
}

/** "3 rows × 4 columns", not counting the names row. */
export function sheetSize(rows) {
  const n = Math.max(0, rows.length - 1 - headerAt(rows)), w = rows[0]?.length || 0;
  return `${n} row${n === 1 ? "" : "s"} × ${w} column${w === 1 ? "" : "s"}`;
}

/** A file name for the download: the sheet's name, made safe. */
export const sheetFileName = (title) => `${String(title || "sheet").replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "sheet"}.csv`;
