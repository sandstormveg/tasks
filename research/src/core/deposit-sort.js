// Sorting the Deposit: what's waiting, how it groups, and how far along you are.
// Pure (no DOM) so it runs in Node and is tested there. Nothing here changes a
// record; the view moves things with the same status changes the cards always used
// (To read, Drop, File), so the data format is untouched.
//
// Groups answer "what can I clear fastest?": items already pinned on a board need
// only a tap to leave the Deposit, so they come first; then by tag, by site, or a
// plain list. Filters narrow to one tag, one kind, or what's on no board yet.

/** Board ids each source is already pinned on: { sourceId: [boardId, …] }. */
export function boardsBySource(records) {
  const live = new Set(records.filter((r) => r.type === "board" && !r.deleted).map((r) => r.id));
  const out = {};
  for (const r of records) {
    if (r.type !== "pin" || r.deleted || r.kind !== "source" || !r.source || !live.has(r.board)) continue;
    const list = (out[r.source] ||= []);
    if (!list.includes(r.board)) list.push(r.board);
  }
  return out;
}

export const VIEWS = { pinned: "On a board first", tag: "By tag", site: "By site", none: "One list" };
export const ORDERS = { new: "Newest first", old: "Oldest first" };

/**
 * The Deposit's items, filtered and in order. opts: { order: "new"|"old",
 * filter: ""|"#tag"|"kind:<kind>"|"unpinned"|"untagged" }, pinned from boardsBySource.
 */
export function depositItems(sources, { order = "new", filter = "", pinned = {} } = {}) {
  let list = sources.filter((s) => s.status === "inbox" && !s.deleted);
  if (filter.startsWith("#")) list = list.filter((s) => (s.tags || []).includes(filter.slice(1)));
  else if (filter.startsWith("kind:")) list = list.filter((s) => (s.kind || "article") === filter.slice(5));
  else if (filter === "unpinned") list = list.filter((s) => !pinned[s.id]?.length);
  else if (filter === "untagged") list = list.filter((s) => !(s.tags || []).length);
  const dir = order === "old" ? 1 : -1;
  return list.sort((a, b) => dir * String(a.added || "").localeCompare(String(b.added || "")) || String(a.id).localeCompare(String(b.id)));
}

/**
 * Split items into labelled groups for a view. Each group: { key, label, items, pinned? }.
 * "tag" puts an item under its first tag (the one you gave first), so nothing shows twice.
 */
export function depositGroups(items, view = "pinned", { pinned = {} } = {}) {
  if (view === "none") return items.length ? [{ key: "all", label: "", items }] : [];
  const groups = new Map();
  const put = (key, label, s, extra = {}) => {
    if (!groups.has(key)) groups.set(key, { key, label, items: [], ...extra });
    groups.get(key).items.push(s);
  };
  for (const s of items) {
    if (view === "pinned") {
      const on = pinned[s.id] || [];
      if (on.length) put("on", "Already on a board · one tap to clear", s, { pinned: true });
      else put("off", "Not on a board yet", s);
    } else if (view === "tag") {
      const t = (s.tags || [])[0];
      put(t ? `#${t}` : "~", t ? `#${t}` : "No tag yet", s);
    } else if (view === "site") {
      const site = s.kind === "thought" ? "Your thoughts" : s.kind === "image" ? "Pictures" : s.site || "Other";
      put(site, site, s);
    }
  }
  const out = [...groups.values()];
  if (view === "pinned") return out.sort((a, b) => (a.key === "on" ? -1 : b.key === "on" ? 1 : 0));
  // Biggest groups first: clearing a big one feels like progress. "No tag" goes last.
  return out.sort((a, b) => (a.key === "~") - (b.key === "~") || b.items.length - a.items.length || a.label.localeCompare(b.label));
}

/** Filter chips worth offering: tags and kinds present in the Deposit, with counts. */
export function depositFacets(sources, pinned = {}) {
  const inbox = sources.filter((s) => s.status === "inbox" && !s.deleted);
  const tags = new Map(), kinds = new Map();
  for (const s of inbox) {
    for (const t of s.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
    const k = s.kind || "article";
    kinds.set(k, (kinds.get(k) || 0) + 1);
  }
  const by = (m) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    total: inbox.length,
    unpinned: inbox.filter((s) => !pinned[s.id]?.length).length,
    untagged: inbox.filter((s) => !(s.tags || []).length).length,
    tags: by(tags),
    kinds: by(kinds),
  };
}

/**
 * How far along today's sorting is: items that left the Deposit today (their status
 * changed from inbox) aren't recorded as such, so the view counts its own sorts in
 * this session and passes them in. Returns { left, sorted, pct } for the progress bar.
 */
export function depositProgress(left, sortedThisSession) {
  const total = left + sortedThisSession;
  return { left, sorted: sortedThisSession, pct: total ? Math.round((sortedThisSession / total) * 100) : 100 };
}

/** A record put back as it was before a status change (Undo): only status, started and finished. */
export function restored(current, before) {
  const out = { ...current, status: before.status };
  for (const k of ["started", "finished"]) {
    if (before[k] === undefined) delete out[k];
    else out[k] = before[k];
  }
  return out;
}
