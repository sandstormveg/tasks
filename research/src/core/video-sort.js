// Sorting the Video archive: which videos show, in what order, and how they're grouped.
// Pure (no DOM) so it runs in Node and is tested there. Nothing here changes a record.
//
// "Watched" is the Library's own Read status, so a video you've watched counts as read there too.

import { depositGroups } from "./deposit-sort.js";
import { extractYouTubeVideoId } from "./youtube.js";

export const VIDEO_SORTS = { newest: "Newest first", oldest: "Oldest first", title: "Title A–Z", channel: "Channel A–Z", watched: "Last watched" };
export const VIDEO_GROUPS = { none: "No groups", channel: "By channel", tag: "By tag", status: "Watched or not" };

const str = (v) => String(v || "");
const time = (v) => Date.parse(v) || 0; // devices write their own time zones, so the text itself doesn't sort
const alpha = (a, b) => str(a).localeCompare(str(b), undefined, { sensitivity: "base", numeric: true });
const tie = (a, b) => time(b.added) - time(a.added) || str(a.id).localeCompare(str(b.id));
// Unnamed channels and titles go last, rather than to the top of A–Z.
const named = (k) => (a, b) => !str(a[k]).trim() - !str(b[k]).trim() || alpha(a[k], b[k]);
const SORTERS = {
  newest: tie,
  oldest: (a, b) => time(a.added) - time(b.added) || str(a.id).localeCompare(str(b.id)),
  title: (a, b) => named("title")(a, b) || tie(a, b),
  channel: (a, b) => named("author")(a, b) || tie(a, b),
  watched: (a, b) => isWatched(b) - isWatched(a) || time(b.finished) - time(a.finished) || tie(a, b),
};

export const isWatched = (s) => s.status === "read";
const hasTranscript = (s) => !!str(s.transcript).trim();
const hasSummary = (s) => { const a = s.videoAnalysis; return Array.isArray(a) ? a.length > 0 : !!a; };

/** Ids of videos that are in the archive more than once. */
export function repeatedVideos(videos) {
  const by = new Map();
  for (const s of videos) { const id = extractYouTubeVideoId(s.url || ""); if (id) by.set(id, [...(by.get(id) || []), s.id]); }
  return new Set([...by.values()].filter((ids) => ids.length > 1).flat());
}

const FILTERS = {
  all: () => true,
  unwatched: (s) => !isWatched(s),
  watched: isWatched,
  fav: (s) => !!s.favourite,
  summary: hasSummary,
  "no-transcript": (s) => !hasTranscript(s),
};

/** The videos for a filter ("all", "unwatched", … "repeat", or "#tag") and a search, in order. */
export function videoItems(videos, { filter = "all", sort = "newest", query = "" } = {}) {
  const twice = filter === "repeat" ? repeatedVideos(videos) : null;
  const keep = twice ? (s) => twice.has(s.id) : filter.startsWith("#") ? (s) => (s.tags || []).includes(filter.slice(1)) : FILTERS[filter] || FILTERS.all;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (s) => [s.title, s.author, s.body, s.why, ...(s.tags || []).map((t) => `#${t}`)].map(str).join(" ").toLowerCase();
  return videos.filter((s) => keep(s) && (!words.length || words.every((w) => text(s).includes(w)))).sort(SORTERS[sort] || SORTERS.newest);
}

/** Labelled groups, each { key, label, items }; items keep their order inside a group. */
export function videoGroups(items, group = "none") {
  if (group === "tag") return depositGroups(items, "tag");
  if (group !== "channel" && group !== "status") return [{ key: "", label: "", items }];
  const by = new Map();
  for (const s of items) {
    const key = group === "status" ? (isWatched(s) ? "Watched" : "To watch") : str(s.author).trim() || "Unknown channel";
    if (!by.has(key)) by.set(key, { key, label: key, items: [] });
    by.get(key).items.push(s);
  }
  const last = (k) => k === "Watched" || k === "Unknown channel";
  return [...by.values()].sort((a, b) => last(a.key) - last(b.key) || alpha(a.key, b.key));
}

/** Counts for the filter chips. */
export function videoFacets(videos) {
  const n = Object.fromEntries(Object.entries(FILTERS).map(([k, f]) => [k, videos.filter(f).length]));
  const tags = new Map();
  for (const s of videos) for (const t of s.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
  return { ...n, repeat: repeatedVideos(videos).size, tags: [...tags].sort((a, b) => b[1] - a[1] || alpha(a[0], b[0])) };
}
