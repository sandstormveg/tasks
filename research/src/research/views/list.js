// The reading lists. The Deposit: anything you've dropped in — links, quotes,
// thoughts — each with where it might belong (a board or a piece of writing);
// file it there, or sort it into your reading. It groups what's waiting (items
// already on a board first, since they clear with one tap; or by tag or site),
// filters it, shows how much is left, and offers three fast ways through: Sort one
// at a time, Select several, and Clear what's already pinned (src/research/deposit-triage.js).
// The Library is your reading in one place (it was two tabs, To read and Read), sorted,
// grouped and filtered by src/core/library-sort.js, with website previews on its cards when
// Settings → Library says so:
// Unread shows what you're reading now, then the queue, oldest first; Read shows
// what you've finished, newest first; All shows both. ⭐ favourites, your tags and
// dropped ones are filters too. The old #/queue and #/read addresses open it filtered.

import { html, raw, on } from "../../ui/dom.js";
import { icon } from "../../ui/icons.js";
import { tagCounts, KINDS, findSources } from "../../core/sources.js";
import { sourceCard, moveSource, addSheet, homesFor, fileTo } from "../ui.js";
import { mountDonut } from "../donut.js";
import { mountCopied } from "../copied.js";
import { libraryState, marginaliaLines, seedOf } from "../../core/companions.js";
import { mountCompanion } from "../../ui/companion.js";
import { mountDesk, lastSeen } from "../desk.js";
import { boardsBySource, depositItems, depositGroups, depositFacets, depositProgress, VIEWS, ORDERS } from "../../core/deposit-sort.js";
import { triage, moveMany, tagMany, fileMany, fileOne, sortedCount } from "../deposit-triage.js";
import { libraryItems, libraryGroups, libraryFacets, LIB_SORTS, LIB_GROUPS } from "../../core/library-sort.js";

const TITLES = { inbox: "Deposit", library: "Library" };
const OLD = { queue: "unread", read: "read" }; // the two tabs the Library replaced

// The Deposit remembers how you last looked at it (view, order, filter) on this device only.
const PREF = "research.deposit.view";
const LIB_PREF = "research.library.view";
const loadPref = (key = PREF) => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; } };
const savePref = (p, key = PREF) => { try { localStorage.setItem(key, JSON.stringify(p)); } catch { /* private window: fine */ } };
const facetHas = (f, v) => (v === "unpinned" ? f.unpinned > 0 : v === "untagged" ? f.untagged > 0
  : v.startsWith("#") ? f.tags.some(([t]) => `#${t}` === v) : v.startsWith("kind:") ? f.kinds.some(([k]) => `kind:${k}` === v) : true);

// Marginalia's finder: type and it searches everything you've kept (Deposit, Library, read and dropped)
// on this device. Plain matching, no AI: nothing you type leaves the app.
function mountSeek(box, ctx) {
  box.innerHTML = String(html`<section class="seek" aria-label="Ask Marginalia to find something">
    <label class="seek-label" for="seek-in">${raw(icon("search"))}Ask Marginalia to find…</label>
    <input id="seek-in" class="input seek-in" type="search" data-seek-in placeholder="a word, an author, #tag" autocomplete="off">
    <div class="seek-out" data-seek-out aria-live="polite"></div></section>`);
  const input = box.querySelector("[data-seek-in]");
  const out = box.querySelector("[data-seek-out]");
  let t = 0;
  const run = () => {
    const q = input.value.trim();
    if (!q) { out.innerHTML = ""; return; }
    const { total, hits } = findSources(ctx.sources(), q);
    out.innerHTML = String(total
      ? html`<p class="small muted seek-say">${total === 1 ? "One on the shelves:" : `${total} on the shelves${total > hits.length ? `, the first ${hits.length}` : ""}:`}</p>
        <ul class="seek-hits">${hits.map((h) => html`<li><a href="#/source/${h.id}">${h.title}</a> <span class="faint small">${[h.shelf, h.kind].filter(Boolean).join(" · ")}</span></li>`)}</ul>`
      : html`<p class="small muted seek-say">Nothing by that name in the stacks. Try fewer words, or feed it to the donut.</p>`);
  };
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(run, 120); });
}

export async function mount(el, ctx, route, ui) {
  const mode = route.tab === "inbox" ? "inbox" : "library";
  ui.setTitle(TITLES[mode]);
  // The Deposit has the donut for adding; the other lists keep the Add button.
  ui.setActions(mode === "inbox" ? "" : html`<button class="btn small primary" data-act="add">${raw(icon("plus"))}Add</button>`);
  let filter = route.query.filter || OLD[route.path] || "unread"; // library: unread | read | all | fav | dropped | #tag
  ui.onAction((e, b) => { if (b.dataset.act === "add") addSheet(ctx, { status: mode === "inbox" ? "inbox" : filter === "read" ? "read" : "to-read" }); });
  // The Deposit opens on the everything donut, front and centre; the list redraws beneath it without
  // touching what you're typing. Marginalia sits to the side (below the donut on a phone), in both the
  // Deposit and the Library, with a finder that searches everything you've kept.
  ui.wide?.(true);
  el.innerHTML = `<div class="research-split"><div class="research-main">${mode === "inbox" ? "<div data-donut-dock></div><div data-copied></div>" : ""}<div data-list></div></div>
    <aside class="research-aside" aria-label="Marginalia"><div data-companion-box></div><div data-desk></div><div data-seek></div></aside></div>`;
  if (mode === "inbox") mountCopied(el.querySelector("[data-copied]"), ctx, mountDonut(el.querySelector("[data-donut-dock]"), ctx), { cleanup: ui.cleanup });
  const listEl = el.querySelector("[data-list]");
  mountSeek(el.querySelector("[data-seek]"), ctx);

  // Marginalia: the library's state from templates (no AI), redrawn only when it changes. Her desk
  // (src/research/desk.js) sits under her: the boards' questions waiting for your answer and answers
  // nobody has acted on, each a link to its card. "New" means it arrived since you last looked here.
  let said = "";
  let desk = null;
  const seen = lastSeen(ctx.now());
  const companion = () => {
    const box = el.querySelector("[data-companion-box]");
    if (!box) return;
    const now = ctx.now();
    const lines = marginaliaLines({ ...libraryState([...ctx.sources(), ...ctx.store.all("board"), ...ctx.store.all("string")], { now }), desk },
      { chattiness: ctx.settings().companion?.chattiness, seed: seedOf(now.slice(0, 10)) });
    const key = JSON.stringify([lines, ctx.settings().companion || {}]);
    if (key === said) return;
    said = key;
    mountCompanion(box, ctx, "marginalia", lines, { day: now.slice(0, 10), cleanup: ui.cleanup });
  };

  // Deposit state: how it's grouped and filtered, and which cards are ticked in Select.
  // `all` false: the Deposit shows just the three newest things, with the whole pile a tap away.
  const pref = { view: "pinned", order: "new", filter: "", all: false, ...loadPref() };
  if (!VIEWS[pref.view]) pref.view = "pinned";
  if (!ORDERS[pref.order]) pref.order = "new";
  let selecting = false;
  const picked = new Set();
  const boardTitle = (id) => ctx.store.get(id)?.title || "a board";
  const visible = () => depositItems(ctx.sources(), { order: pref.order, filter: pref.filter, pinned: boardsBySource(ctx.records()) });

  function depositBody(all) {
    const pinned = boardsBySource(ctx.records());
    const facets = depositFacets(all, pinned);
    if (pref.filter && !facetHas(facets, pref.filter)) pref.filter = "";
    const items = depositItems(all, { order: pref.order, filter: pref.filter, pinned });
    for (const id of [...picked]) if (!items.some((s) => s.id === id)) picked.delete(id);
    const groups = depositGroups(items, pref.view, { pinned });
    const prog = depositProgress(facets.total, sortedCount());
    const anyHome = ctx.boards().length + ctx.pieces().length > 0;

    if (!facets.total) {
      return html`<div class="deposit-clear">${raw(icon("check"))}<h3>${prog.sorted ? "The Deposit is clear" : "Nothing waiting"}</h3>
        <p class="muted">${prog.sorted ? `You sorted ${prog.sorted} ${prog.sorted === 1 ? "thing" : "things"} this visit. Everything has a home.` : "Feed the donut, or share anything to Tasks from any app."}</p></div>`;
    }
    const homes = (s) => {
      const on = pinned[s.id] || [];
      const h = homesFor(ctx, s).filter((x) => !on.includes(x.id));
      const clear = on.length ? html`<button class="chip home on" data-clear="${s.id}" title="It's pinned on ${on.map(boardTitle).join(", ")} already">${raw(icon("check"))}Clear · on ${boardTitle(on[0])}${on.length > 1 ? ` +${on.length - 1}` : ""}</button>` : "";
      if (!h.length && !anyHome && !clear) return "";
      return html`<div class="src-homes">${clear}${h.length ? html`<span class="faint">${on.length ? "Also could go:" : "Could go:"}</span>` : ""}${h.map((x) => html`<button class="chip home" data-home="${x.id}" data-src="${s.id}" title="Shares: ${x.shared.join(", ")}">${raw(icon(x.kind === "board" ? "map" : "edit"))}${x.title}</button>`)}<button class="chip ghost" data-elsewhere="${s.id}">${h.length ? "Elsewhere…" : "File to…"}</button></div>`;
    };
    const card = (s) => (selecting
      ? html`<label class="deposit-pick ${picked.has(s.id) ? "on" : ""}"><input type="checkbox" data-pick="${s.id}" ${picked.has(s.id) ? "checked" : ""}>${sourceCard(s, { actions: false, preview: previews() })}</label>`
      : sourceCard(s, { extra: homes(s), preview: previews() }));
    // Just the latest three: what you dropped in a moment ago, and a way to the rest.
    if (!pref.all && !selecting) {
      const latest = depositItems(all, { order: "new", pinned }).slice(0, 3);
      const more = facets.total - latest.length;
      return html`<div class="deposit-recent">
        <div class="section-title">Just deposited <span class="faint">· ${facets.total} waiting</span></div>
        ${latest.map(card)}
        <div class="deposit-more">
          <button class="btn small" data-dep="show-all">${more > 0 ? `Show all ${facets.total}` : "Sorting tools"}</button>
          <button class="btn small primary" data-dep="triage">${raw(icon("sparkle"))}Sort one at a time</button>
        </div></div>`;
    }
    const chip = (key, val, label, n) => html`<button class="chip ${pref[key] === val ? "on" : ""}" data-pref="${key}" data-val="${val}" aria-pressed="${pref[key] === val}">${label}${n != null ? html` <span class="faint">${n}</span>` : ""}</button>`;
    const onBoards = facets.total - facets.unpinned;
    const bar = html`<div class="deposit-bar">
      <div class="deposit-progress"><div class="triage-bar"><span style="width:${prog.pct}%"></span></div>
        <span class="small"><b>${prog.left}</b> waiting${prog.sorted ? html` · <span class="ok">${prog.sorted} sorted</span>` : ""}${onBoards ? html` · ${onBoards} already on a board` : ""}</span></div>
      <div class="deposit-go">
        <button class="btn primary small" data-dep="triage">${raw(icon("sparkle"))}Sort one at a time</button>
        <button class="btn small ${selecting ? "on" : ""}" data-dep="select" aria-pressed="${selecting}">${raw(icon("check"))}${selecting ? "Done selecting" : "Select"}</button>
        ${onBoards && !selecting ? html`<button class="btn small" data-dep="clear-pinned" title="Each is already pinned on a board">Clear the ${onBoards} on boards</button>` : ""}
        ${selecting ? "" : html`<button class="btn small ghost" data-dep="show-latest">Just the latest 3</button>`}
      </div>
      <div class="chips scroll deposit-chips">${Object.entries(VIEWS).map(([k, l]) => chip("view", k, l))}<span class="chip-sep"></span>${Object.entries(ORDERS).map(([k, l]) => chip("order", k, l))}</div>
      <div class="chips scroll deposit-chips">
        ${chip("filter", "", "All", facets.total)}${facets.unpinned && onBoards ? chip("filter", "unpinned", "On no board", facets.unpinned) : ""}${facets.untagged ? chip("filter", "untagged", "No tag", facets.untagged) : ""}
        ${facets.kinds.length > 1 ? facets.kinds.map(([k, n]) => chip("filter", `kind:${k}`, KINDS[k] || k, n)) : ""}${facets.tags.slice(0, 14).map(([t, n]) => chip("filter", `#${t}`, `#${t}`, n))}
      </div>
    </div>`;
    const bulk = selecting ? html`<div class="deposit-bulk" role="toolbar" aria-label="With the selected items">
      <span class="small"><b>${picked.size}</b> selected</span>
      <button class="btn small ghost" data-dep="all">${picked.size === items.length ? "None" : `All ${items.length}`}</button>
      <span class="grow"></span>
      <button class="btn small" data-bulk="tag" ${picked.size ? "" : "disabled"}>${raw(icon("tag"))}Tag</button>
      <button class="btn small" data-bulk="file" ${picked.size ? "" : "disabled"}>${raw(icon("map"))}File</button>
      <button class="btn small" data-bulk="drop" ${picked.size ? "" : "disabled"}>Drop</button>
      <button class="btn small primary" data-bulk="read" ${picked.size ? "" : "disabled"}>To read</button>
    </div>` : "";
    const list = groups.length
      ? groups.map((g) => html`${g.label ? html`<div class="section-title">${g.label} <span class="faint">· ${g.items.length}</span></div>` : ""}${g.items.map(card)}`)
      : html`<p class="small muted list-hint">Nothing in the Deposit matches this filter.</p>`;
    return html`${bar}${bulk}${list}`;
  }

  // Library state: order, grouping and compact rows, remembered on this device like the Deposit's.
  const lib = { sort: "reading", group: "status", compact: false, ...loadPref(LIB_PREF) };
  if (!LIB_SORTS[lib.sort]) lib.sort = "reading";
  if (!LIB_GROUPS[lib.group]) lib.group = "status";
  const previews = () => ctx.settings().libraryPreviews !== false;

  function libraryBody(all) {
    const f = libraryFacets(all);
    const tags = tagCounts(all.filter((s) => ["to-read", "reading", "read"].includes(s.status))).slice(0, 12);
    const chip = (v, label, n) => html`<button class="chip ${filter === v ? "on" : ""}" data-filter="${v}" aria-pressed="${filter === v}">${label}${n != null ? html` <span class="faint">${n}</span>` : ""}</button>`;
    const opt = (key, val, label) => html`<button class="chip ${lib[key] === val ? "on" : ""}" data-lib="${key}" data-val="${val}" aria-pressed="${lib[key] === val}">${label}</button>`;
    const bar = html`<div class="lib-bar">
      <div class="chips scroll lib-filters">
        ${chip("unread", "Unread", f.unread)}${chip("read", "Read", f.read)}${chip("all", "All", f.all)}
        ${f.fav ? chip("fav", html`${raw(icon("star"))}Favourites`, f.fav) : ""}
        ${f.kinds.length > 1 ? f.kinds.map(([k, n]) => chip(`kind:${k}`, KINDS[k] || k, n)) : ""}
        ${tags.map(([t, n]) => chip(`#${t}`, `#${t}`, n))}${f.dropped ? chip("dropped", "Dropped", f.dropped) : ""}</div>
      <div class="chips scroll lib-filters">
        ${Object.entries(LIB_SORTS).map(([k, l]) => opt("sort", k, l))}<span class="chip-sep"></span>
        ${Object.entries(LIB_GROUPS).map(([k, l]) => opt("group", k, l))}<span class="chip-sep"></span>
        <button class="chip ${lib.compact ? "on" : ""}" data-lib="compact" aria-pressed="${lib.compact}">${raw(icon("shrink"))}Compact</button></div>
    </div>`;
    const items = libraryItems(all, { filter, sort: lib.sort });
    if (!items.length) {
      const [t, x, ic] = filter === "unread" ? ["Nothing to read", "Move things here from your Deposit when you mean to read them.", "bookmark"]
        : filter === "read" ? ["Nothing read yet", "Finished things land here.", "check"]
        : filter === "all" ? ["Your library is empty", "Sort things here from your Deposit.", "library"]
        : filter === "fav" ? ["No favourites yet", "Tap ☆ on something that earned it.", "star"]
        : ["Nothing here", "Nothing matches this filter.", "check"];
      return html`${bar}${empty(t, x, ic)}`;
    }
    const pv = previews() && !lib.compact;
    const groups = libraryGroups(items, lib.group);
    const list = groups.map((g) => html`${g.label ? html`<div class="section-title">${g.label} <span class="faint">· ${g.items.length}</span></div>` : ""}${g.items.map((s) => sourceCard(s, { preview: pv }))}`);
    return html`${bar}<div class="lib-list${lib.compact ? " lib-compact" : ""}">${list}</div>`;
  }

  // The desk's every redraw (store changes, a live check of the repos) also refreshes Marginalia's lines.
  const drawDesk = mountDesk(el.querySelector("[data-desk]"), ctx, { seen, onDesk: (d) => { desk = d; companion(); }, cleanup: ui.cleanup });

  function render() {
    drawDesk();
    const all = ctx.sources();
    let body;
    if (mode === "inbox") {
      body = depositBody(all);
    } else {
      body = libraryBody(all);
    }
    listEl.innerHTML = String(body);
    ctx.media.hydrate(listEl);
  }
  const empty = (title, text, ic = "inbox") => html`<div class="empty">${raw(icon(ic))}<h3>${title}</h3><p>${text}</p></div>`;

  render();
  ui.onStore(() => render());
  on(listEl, "click", "[data-act=move]", async (e, b) => {
    e.preventDefault();
    // In the Deposit, moves go through the Undo stack and count toward the progress bar.
    if (mode === "inbox" && ctx.store.get(b.dataset.id)?.status === "inbox") await moveMany(ctx, [b.dataset.id], b.dataset.to);
    else await moveSource(ctx, b.dataset.id, b.dataset.to);
  });
  on(el, "click", "[data-filter]", (e, b) => { filter = b.dataset.filter; render(); });
  on(el, "click", "[data-lib]", (e, b) => {
    if (b.dataset.lib === "compact") lib.compact = !lib.compact;
    else lib[b.dataset.lib] = b.dataset.val;
    savePref(lib, LIB_PREF);
    render();
  });
  on(el, "click", "[data-home]", async (e, b) => {
    const s = ctx.store.get(b.dataset.src);
    const home = homesFor(ctx, s).find((h) => h.id === b.dataset.home);
    if (!home) return;
    if (mode === "inbox") await fileOne(ctx, s.id, { home });
    else await fileTo(ctx, s.id, home);
  });
  on(el, "click", "[data-elsewhere]", (e, b) => fileOne(ctx, b.dataset.elsewhere, { pick: true }));
  if (mode !== "inbox") return;

  // The Deposit's own controls.
  on(listEl, "click", "[data-pref]", (e, b) => { pref[b.dataset.pref] = b.dataset.val; savePref(pref); render(); });
  on(listEl, "click", "[data-clear]", (e, b) => moveMany(ctx, [b.dataset.clear], "leave"));
  // In Select, tapping a card ticks it rather than opening it.
  on(listEl, "click", ".deposit-pick a", (e, a) => { e.preventDefault(); const box = a.closest(".deposit-pick").querySelector("[data-pick]"); box.checked = !box.checked; box.dispatchEvent(new Event("change", { bubbles: true })); });
  on(listEl, "change", "[data-pick]", (e, b) => { if (b.checked) picked.add(b.dataset.pick); else picked.delete(b.dataset.pick); render(); });
  on(listEl, "click", "[data-dep]", async (e, b) => {
    const t = b.dataset.dep;
    if (t === "show-all" || t === "show-latest") { pref.all = t === "show-all"; savePref(pref); render(); }
    else if (t === "select") { selecting = !selecting; picked.clear(); render(); }
    else if (t === "all") { const ids = visible().map((s) => s.id); if (picked.size === ids.length) picked.clear(); else ids.forEach((id) => picked.add(id)); render(); }
    else if (t === "clear-pinned") { const pinned = boardsBySource(ctx.records()); await moveMany(ctx, visible().filter((s) => pinned[s.id]?.length).map((s) => s.id), "leave"); }
    else if (t === "triage") {
      // Same order as the list you're looking at, group by group.
      const pinned = boardsBySource(ctx.records());
      await triage(ctx, depositGroups(visible(), pref.view, { pinned }).flatMap((g) => g.items.map((s) => s.id)));
      render();
    }
  });
  on(listEl, "click", "[data-bulk]", async (e, b) => {
    const ids = [...picked];
    if (!ids.length) return;
    const t = b.dataset.bulk;
    if (t === "read") await moveMany(ctx, ids, "to-read");
    else if (t === "drop") await moveMany(ctx, ids, "dropped");
    else if (t === "tag") await tagMany(ctx, ids);
    else if (t === "file") await fileMany(ctx, ids);
    if (t !== "tag") picked.clear();
    render();
  });
}
