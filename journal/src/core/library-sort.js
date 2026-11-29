// Sorting the Library: which of your reading shows, in what order, and how it's grouped.
// Pure (no DOM) so it runs in Node and is tested there. Nothing here changes a record.
//
// The default ("Reading order") is the Library as it always was: what you're reading now,
// then the queue oldest first, then what you've finished newest first. The other orders
// answer other questions: what came in lately, what you finished lately, or A–Z to find
// something by name. Groups reuse the Deposit's (by tag, by site) plus "by status".

import { depositGroups } from "./deposit-sort.js";

export const LIB_SORTS = { reading: "Reading order", added: "Recently added", finished: "Recently finished", title: "A–Z" };
export const LIB_GROUPS = { status: "By status", tag: "By tag", site: "By site", none: "One list" };
const SHELF = ["to-read", "reading", "read"];
const STATUS_RANK = { reading: 0, "to-read": 1, read: 2, dropped: 3 };
const STATUS_LABEL = { reading: "Reading now", "to-read": "Up next", read: "Read", dropped: "Dropped" };

/**
 * The Library's items for a filter: "unread" | "read" | "all" | "fav" | "dropped" | "#tag" | "kind:<k>".
 * Favourites, tags and kinds look across everything on the shelf (To read, Reading, Read).
 */
export function libraryItems(sources, { filter = "unread", sort = "reading" } = {}) {
  const live = sources.filter((s) => !s.deleted);
  let list;
  if (filter === "unread") list = live.filter((s) => s.status === "to-read" || s.status === "reading");
  else if (filter === "read") list = live.filter((s) => s.status === "read");
  else if (filter === "dropped") list = live.filter((s) => s.status === "dropped");
  else {
    list = live.filter((s) => SHELF.includes(s.status));
    if (filter === "fav") list = list.filter((s) => s.favourite);
    else if (filter.startsWith("#")) list = list.filter((s) => (s.tags || []).includes(filter.slice(1)));
    else if (filter.startsWith("kind:")) list = list.filter((s) => (s.kind || "article") === filter.slice(5));
  }
  return list.sort(SORTERS[sort] || SORTERS.reading);
}

const str = (v) => String(v || "");
const newest = (k) => (a, b) => str(b[k] || b.added).localeCompare(str(a[k] || a.added));
const tie = (a, b) => str(a.id).localeCompare(str(b.id));
const SORTERS = {
  // Reading now (latest started first), Up next (oldest added first), Read (latest finished first).
  reading: (a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9)
    || (a.status === "to-read" ? str(a.added).localeCompare(str(b.added))
      : a.status === "reading" ? newest("started")(a, b) : newest("finished")(a, b))
    || tie(a, b),
  added: (a, b) => str(b.added).localeCompare(str(a.added)) || tie(a, b),
  finished: (a, b) => (!!b.finished - !!a.finished) || str(b.finished).localeCompare(str(a.finished)) || newest("added")(a, b) || tie(a, b),
  title: (a, b) => str(a.title || a.url).localeCompare(str(b.title || b.url), undefined, { sensitivity: "base" }) || tie(a, b),
};

/** Labelled groups for a view, each { key, label, items }; items keep the sort order inside a group. */
export function libraryGroups(items, group = "status") {
  if (group !== "status") return depositGroups(items, group === "tag" || group === "site" ? group : "none");
  const groups = new Map();
  for (const s of items) {
    if (!groups.has(s.status)) groups.set(s.status, { key: s.status, label: STATUS_LABEL[s.status] || s.status, items: [] });
    groups.get(s.status).items.push(s);
  }
  return [...groups.values()].sort((a, b) => (STATUS_RANK[a.key] ?? 9) - (STATUS_RANK[b.key] ?? 9));
}

/** Counts for the filter chips. */
export function libraryFacets(sources) {
  const live = sources.filter((s) => !s.deleted);
  const shelf = live.filter((s) => SHELF.includes(s.status));
  const kinds = new Map();
  for (const s of shelf) kinds.set(s.kind || "article", (kinds.get(s.kind || "article") || 0) + 1);
  return {
    unread: shelf.filter((s) => s.status !== "read").length,
    read: shelf.filter((s) => s.status === "read").length,
    all: shelf.length,
    fav: shelf.filter((s) => s.favourite).length,
    dropped: live.filter((s) => s.status === "dropped").length,
    kinds: [...kinds.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  };
}

/**
 * A source's saved website preview, if it still matches the source's link (one fetched
 * for a link that has since changed is stale and isn't shown). Null when there's none.
 */
export function previewFor(s) {
  const pv = s?.preview;
  if (!pv || typeof pv !== "object" || !(pv.title || pv.description || pv.image)) return null;
  return pv.url && pv.url === s.url ? pv : null;
}
