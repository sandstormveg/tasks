// The Library shelf: your own notes, lists and starred passages, kept apart from the day-by-day journal.
// They're ordinary entries with `shelf: "library"`, so they sync, seal, search and keep history like any
// entry; day views (Today, the day panel, Timeline) leave them out. Pure, so it runs in Node.

export const SHELF = "library";

export const onShelf = (e) => !!e && e.shelf === SHELF;

/** A starred passage's body: the words, quoted, so it reads as a quote wherever it shows. */
export function passageBody(text) {
  return String(text || "").trim().split(/\r?\n/).map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");
}

/** A new list's body from lines of text: one unticked item per non-empty line. */
export function listBody(lines) {
  return String(lines || "").split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*]\s*(?:\[[ xX]\]\s*)?)?/, "").trim())
    .filter(Boolean).map((l) => `- [ ] ${l}`).join("\n");
}

const ITEM = /^(\s*[-*]\s+\[)([ xX])(\]\s?)(.*)$/;

/** The checklist items in a body, in order: { line, text, done }. */
export function listItems(body) {
  const out = [];
  String(body || "").split("\n").forEach((raw, line) => {
    const m = ITEM.exec(raw.replace(/\r$/, ""));
    if (m) out.push({ line, text: m[4], done: m[2] !== " " });
  });
  return out;
}

/** Tick or untick the item on that line; any other line is left exactly as it was. */
export function toggleItem(body, line) {
  const lines = String(body || "").split("\n");
  const m = ITEM.exec((lines[line] || "").replace(/\r$/, ""));
  if (!m) return body;
  const cr = lines[line].endsWith("\r") ? "\r" : "";
  lines[line] = `${m[1]}${m[2] === " " ? "x" : " "}${m[3]}${m[4]}${cr}`;
  return lines.join("\n");
}

/** Add one unticked item to the end of a list body. */
export function addItem(body, text) {
  const t = String(text || "").trim();
  if (!t) return body;
  const b = String(body || "").replace(/\s+$/, "");
  return (b ? b + "\n" : "") + `- [ ] ${t}`;
}

/** The Library's own sections, newest first. */
export function shelfSections(entries) {
  const mine = entries.filter((e) => onShelf(e) && !e.deleted).sort((a, b) => String(b.updated || b.created).localeCompare(String(a.updated || a.created)));
  return {
    starred: mine.filter((e) => e.kind === "passage"),
    lists: mine.filter((e) => e.kind === "list"),
    notes: mine.filter((e) => e.kind !== "passage" && e.kind !== "list"),
  };
}
