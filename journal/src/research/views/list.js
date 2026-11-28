// The reading lists. The Deposit: anything you've dropped in — links, quotes,
// thoughts — each with where it might belong (a board or a piece of writing);
// file it there, or sort it into your reading. It groups what's waiting (items
// already on a board first, since they clear with one tap; or by tag or site),
// filters it, shows how much is left, and offers three fast ways through: Sort one
// at a time, Select several, and Clear what's already pinned (src/research/deposit-triage.js).
// The Library is your reading in one place (it was two tabs, To read and Read):
// Unread shows what you're reading now, then the queue, oldest first; Read shows
// what you've finished, newest first; All shows both. ⭐ favourites, your tags and
// dropped ones are filters too. The old #/queue and #/read addresses open it filtered.

import { html, raw, on } from "../../ui/dom.js";
import { icon } from "../../ui/icons.js";
import { tagCounts, KINDS } from "../../core/sources.js";
import { sourceCard, moveSource, addSheet, homesFor, fileTo } from "../ui.js";
import { mountDonut } from "../donut.js";
import { libraryState, marginaliaLines, seedOf } from "../../core/companions.js";
import { mountCompanion } from "../../ui/companion.js";
import { boardsBySource, depositItems, depositGroups, depositFacets, depositProgress, VIEWS, ORDERS } from "../../core/deposit-sort.js";
import { triage, moveMany, tagMany, fileMany, fileOne, sortedCount } from "../deposit-triage.js";

const TITLES = { inbox: "Deposit", library: "Library" };
const OLD = { queue: "unread", read: "read" }; // the two tabs the Library replaced
const by = (k, dir = -1) => (a, b) => dir * String(a[k] || a.added || "").localeCompare(String(b[k] || b.added || ""));

// The Deposit remembers how you last looked at it (view, order, filter) on this device only.
const PREF = "research.deposit.view";
const loadPref = () => { try { return JSON.parse(localStorage.getItem(PREF)) || {}; } catch { return {}; } };
const savePref = (p) => { try { localStorage.setItem(PREF, JSON.stringify(p)); } catch { /* private window: fine */ } };
const facetHas = (f, v) => (v === "unpinned" ? f.unpinned > 0 : v === "untagged" ? f.untagged > 0
  : v.startsWith("#") ? f.tags.some(([t]) => `#${t}` === v) : v.startsWith("kind:") ? f.kinds.some(([k]) => `kind:${k}` === v) : true);

export async function mount(el, ctx, route, ui) {
  const mode = route.tab === "inbox" ? "inbox" : "library";
  ui.setTitle(TITLES[mode]);
  // The Deposit has the donut for adding; the other lists keep the Add button.
  ui.setActions(mode === "inbox" ? "" : html`<button class="btn small primary" data-act="add">${raw(icon("plus"))}Add</button>`);
  let filter = route.query.filter || OLD[route.path] || "unread"; // library: unread | read | all | fav | dropped | #tag
  ui.onAction((e, b) => { if (b.dataset.act === "add") addSheet(ctx, { status: mode === "inbox" ? "inbox" : filter === "read" ? "read" : "to-read" }); });
  // The Deposit opens on the everything donut; the list redraws beneath it without touching what you're typing.
  let listEl = el;
  if (mode === "inbox") {
    el.innerHTML = '<div data-companion-box></div><div data-donut-dock></div><div data-list></div>';
    mountDonut(el.querySelector("[data-donut-dock]"), ctx);
    listEl = el.querySelector("[data-list]");
  }

  // Marginalia, at the Deposit's door: the library's state from templates (no AI), redrawn only when it changes.
  let said = "";
  const companion = () => {
    const box = el.querySelector("[data-companion-box]");
    if (!box) return;
    const now = ctx.now();
    const lines = marginaliaLines(libraryState([...ctx.sources(), ...ctx.store.all("board"), ...ctx.store.all("string")], { now }),
      { chattiness: ctx.settings().companion?.chattiness, seed: seedOf(now.slice(0, 10)) });
    const key = JSON.stringify([lines, ctx.settings().companion || {}]);
    if (key === said) return;
    said = key;
    mountCompanion(box, ctx, "marginalia", lines, { day: now.slice(0, 10), cleanup: ui.cleanup });
  };

  // Deposit state: how it's grouped and filtered, and which cards are ticked in Select.
  const pref = { view: "pinned", order: "new", filter: "", ...loadPref() };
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
      ? html`<label class="deposit-pick ${picked.has(s.id) ? "on" : ""}"><input type="checkbox" data-pick="${s.id}" ${picked.has(s.id) ? "checked" : ""}>${sourceCard(s, { actions: false })}</label>`
      : sourceCard(s, { extra: homes(s) }));
    const chip = (key, val, label, n) => html`<button class="chip ${pref[key] === val ? "on" : ""}" data-pref="${key}" data-val="${val}" aria-pressed="${pref[key] === val}">${label}${n != null ? html` <span class="faint">${n}</span>` : ""}</button>`;
    const onBoards = facets.total - facets.unpinned;
    const bar = html`<div class="deposit-bar">
      <div class="deposit-progress"><div class="triage-bar"><span style="width:${prog.pct}%"></span></div>
        <span class="small"><b>${prog.left}</b> waiting${prog.sorted ? html` · <span class="ok">${prog.sorted} sorted</span>` : ""}${onBoards ? html` · ${onBoards} already on a board` : ""}</span></div>
      <div class="deposit-go">
        <button class="btn primary small" data-dep="triage">${raw(icon("sparkle"))}Sort one at a time</button>
        <button class="btn small ${selecting ? "on" : ""}" data-dep="select" aria-pressed="${selecting}">${raw(icon("check"))}${selecting ? "Done selecting" : "Select"}</button>
        ${onBoards && !selecting ? html`<button class="btn small" data-dep="clear-pinned" title="Each is already pinned on a board">Clear the ${onBoards} on boards</button>` : ""}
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

  function render() {
    if (mode === "inbox") companion();
    const all = ctx.sources();
    let body;
    if (mode === "inbox") {
      body = depositBody(all);
    } else {
      const reading = all.filter((s) => s.status === "reading").sort(by("started"));
      const next = all.filter((s) => s.status === "to-read").sort(by("added", 1));
      const read = all.filter((s) => s.status === "read").sort(by("finished"));
      const tags = tagCounts(all.filter((s) => ["to-read", "reading", "read"].includes(s.status))).slice(0, 12);
      const chip = (f, label, n) => html`<button class="chip ${filter === f ? "on" : ""}" data-filter="${f}" aria-pressed="${filter === f}">${label}${n != null ? html` <span class="faint">${n}</span>` : ""}</button>`;
      const chips = html`<div class="chips scroll lib-filters" style="margin:4px -16px 10px">
        ${chip("unread", "Unread", reading.length + next.length)}${chip("read", "Read", read.length)}${chip("all", "All")}
        ${chip("fav", html`${raw(icon("star"))}Favourites`)}${tags.map(([t, n]) => chip(`#${t}`, `#${t}`, n))}${chip("dropped", "Dropped")}</div>`;
      const unread = reading.length || next.length
        ? html`${reading.length ? html`<div class="section-title">Reading now</div>${reading.map((s) => sourceCard(s))}` : ""}
          ${next.length ? html`<div class="section-title">Up next <span class="faint">· oldest first</span></div>${next.map((s) => sourceCard(s))}` : ""}`
        : "";
      const readList = read.length ? html`<div class="section-title">Read <span class="faint">· newest first</span></div>${read.map((s) => sourceCard(s))}` : "";
      let content;
      if (filter === "unread") content = unread || empty("Nothing to read", "Move things here from your Deposit when you mean to read them.", "bookmark");
      else if (filter === "read") content = readList || empty("Nothing read yet", "Finished things land here.", "check");
      else if (filter === "all") content = unread || readList ? html`${unread}${readList}` : empty("Your library is empty", "Sort things here from your Deposit.", "library");
      else {
        const pool = all.filter((s) => (filter === "dropped" ? s.status === "dropped" : ["to-read", "reading", "read"].includes(s.status)));
        let list = filter === "fav" ? pool.filter((s) => s.favourite) : filter.startsWith("#") ? pool.filter((s) => (s.tags || []).includes(filter.slice(1))) : pool;
        list = list.sort(by("finished"));
        content = list.length ? list.map((s) => sourceCard(s)) : empty(filter === "fav" ? "No favourites yet" : "Nothing here", filter === "fav" ? "Tap ☆ on something that earned it." : "Nothing matches this filter.", filter === "fav" ? "star" : "check");
      }
      body = html`${chips}${content}`;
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
    if (t === "select") { selecting = !selecting; picked.clear(); render(); }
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
