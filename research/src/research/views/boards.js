// All your corkboards: how much is pinned, how much red string is still waiting
// to be synthesised, and which piece of writing a board belongs to.
// View options (per device): a drawn preview of each board's pins and strings, and
// descriptions on or off, and how the list is sorted. Each board's own settings have a MindPrimer
// switch: on means the board may appear in the game (its scrying glass opens #/boards?mindprimer=1,
// which lists only those); here a ◈ only marks the boards that are in it.
// A game board (game: true, "from the world") is the game's own noticeboard, where its people and
// Silica's agents post: hidden here unless Settings › Corkboard › "Show the game board" is on,
// and always listed (first) in the game's MindPrimer view; in Boards it comes last.
// A starred board (favourite: true, the ☆ on its tile or in Board settings) comes first, under Starred,
// whatever the sort. A No-AI board shows 🔒: agents and AI help never read it (Board settings). An archived board is put
// away, kept whole: hidden here unless the Archived chip is on, and opening it goes to where its pins
// moved (moved_to), unless you open it from the archived list.

import { html, raw, on, promptSheet } from "../../ui/dom.js";
import { icon } from "../../ui/icons.js";
import { makeBoard, boardParts, boardChanges, boardSummary, boardPreview, isOpenQuestion, boardNoAi, boardArchived } from "../../core/boards.js";

const VIEW_KEY = "research.boards-view";
const loadView = () => { try { return { preview: true, desc: true, sort: "updated", ...JSON.parse(localStorage.getItem(VIEW_KEY) || "{}") }; } catch { return { preview: true, desc: true, sort: "updated" }; } };
// When a board last changed: anything on it, not only its name (`changed` comes from boardChanges).
const changedAt = (x) => x.changed || Date.parse(x.b.updated) || 0;
const ago = (t, now) => { const m = Math.round((now - t) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" }); };
// How the list is sorted, remembered on this device. Ties fall back to the most recently updated.
const SORTS = {
  updated: { label: "Recently updated", key: (x) => changedAt(x), desc: true },
  created: { label: "Recently created", key: (x) => Date.parse(x.b.created) || 0, desc: true },
  name: { label: "Name", key: (x) => String(x.b.title || "").toLocaleLowerCase(), desc: false },
  pins: { label: "Most pins", key: (x) => x.sum.pins, desc: true },
  red: { label: "Most red string", key: (x) => x.sum.red, desc: true },
  questions: { label: "Questions waiting", key: (x) => x.open, desc: true },
};
// The game board leads the MindPrimer view (the game's own list). In Boards it goes last, whatever
// the sort, so the game's noticeboard never sits above the board you just changed.
export function sortBoards(list, sort, { gameFirst = false } = {}) {
  const s = SORTS[sort] || SORTS.updated;
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const g = (x) => (x.b.game ? 1 : 0);
  const fav = (x) => (x.b.favourite === true ? 1 : 0);
  return [...list].sort((x, y) => (gameFirst ? g(y) - g(x) : g(x) - g(y))
    || fav(y) - fav(x)
    || (s.desc ? cmp(s.key(y), s.key(x)) : cmp(s.key(x), s.key(y)))
    || cmp(changedAt(y), changedAt(x)));
}
// With "Recently updated", boards fall under Today, This week, This month and Earlier, so you can see
// at a glance what moved. The game board, last, gets its own heading.
const DAY = 864e5;
export function changeGroup(t, now = Date.now()) {
  const d = new Date(now); d.setHours(0, 0, 0, 0);
  const today = d.getTime();
  if (!t) return "Earlier";
  if (t >= today) return "Today";
  if (t >= today - 6 * DAY) return "This week";
  if (t >= today - 29 * DAY) return "This month";
  return "Earlier";
}
const saveView = (v) => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(v)); } catch { /* per-device convenience only */ } };

function previewSvg(p) {
  if (!p) return "";
  return `<svg class="bt-preview" viewBox="0 0 ${p.w} ${p.h}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${
    p.frames.map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="2" class="bt-frame"/>`).join("")}${
    p.strings.map((s) => `<line x1="${s.a.x}" y1="${s.a.y}" x2="${s.b.x}" y2="${s.b.y}" class="${s.red ? "bt-red-line" : "bt-thread"}"/>`).join("")}${
    p.notes.map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="1.5" class="bt-note"/>`).join("")}</svg>`;
}

export async function mount(el, ctx, route, ui) {
  ui.setTitle("Boards");
  ui.setActions(html`<button class="btn small primary" data-act="new">${raw(icon("plus"))}New board</button>`);
  ui.onAction(async (e, b) => {
    if (b.dataset.act !== "new") return;
    const title = await promptSheet({ title: "New board", label: "What's it about?", placeholder: "e.g. Fanaticism and AI", confirm: "Make board" });
    if (!title?.trim()) return;
    const board = makeBoard({ title }, { now: ctx.now() });
    await ctx.store.put(board);
    ctx.navigate(`#/board/${board.id}`);
  });

  let view = loadView();
  const onlyPrimer = route?.query?.mindprimer === "1";

  function render() {
    const records = ctx.records();
    const changes = boardChanges(records);
    const now = Date.now();
    const pieces = Object.fromEntries(ctx.pieces().map((p) => [p.id, p]));
    const showGame = !!ctx.settings().showGameBoard;
    const archivedCount = ctx.boards().filter(boardArchived).length;
    const boards = sortBoards(ctx.boards().filter((b) => (onlyPrimer ? (b.mindprimer || b.game) && !boardArchived(b) : (!b.game || showGame) && boardArchived(b) === !!view.archived)).map((b) => { const parts = boardParts(records, b.id); return { b, parts, changed: changes.get(b.id), sum: boardSummary(parts), open: parts.pins.filter(isOpenQuestion).length }; }), view.sort, { gameFirst: onlyPrimer });
    // One tile per board; with Recently updated they're grouped by when they last changed.
    const tile = ({ b, parts, sum, open, changed }) => html`<a class="board-tile${boardArchived(b) ? " archived" : ""}" href="#/board/${b.id}${boardArchived(b) ? "?stay=1" : ""}">
          <div class="board-tile-cork">${view.preview ? raw(previewSvg(boardPreview(parts))) : ""}${onlyPrimer ? "" : html`<button type="button" class="bt-star${b.favourite === true ? " on" : ""}" data-star="${b.id}" aria-pressed="${b.favourite === true}" title="${b.favourite === true ? "Unstar this board" : "Star this board: it stays at the top"}" aria-label="${b.favourite === true ? "Unstar" : "Star"} ${b.title}">${b.favourite === true ? "★" : "☆"}</button>`}<span class="bt-pins">${sum.pins}</span>${sum.red ? html`<span class="bt-red">〰 ${sum.red}</span>` : ""}${sum.synthesised ? html`<span class="bt-syn">━ ${sum.synthesised}</span>` : ""}${open ? html`<span class="bt-q" title="${open} question${open === 1 ? "" : "s"} waiting for your answer">? ${open}</span>` : ""}
            ${b.game ? html`<span class="bt-game" title="The game's board: its people and your agents post here">🎮 Game</span>` : b.mindprimer && !onlyPrimer ? html`<span class="bt-primer on" title="Shown in MindPrimer. Change it in the board's settings">◈</span>` : ""}${boardNoAi(b) ? html`<span class="bt-noai" title="No AI: agents and AI help never read this board">🔒</span>` : ""}</div>
          <div class="board-tile-title">${b.title}</div>
          ${changed ? html`<div class="bt-when" title="${new Date(changed).toLocaleString()}">Changed ${ago(changed, now)}</div>` : ""}
          ${view.desc ? html`<div class="src-meta bt-about">${[b.piece && pieces[b.piece] ? `for “${pieces[b.piece].title}”` : "", b.about, b.author && b.author !== "self" ? (b.author === "claude" ? "kept by Claude" : `kept by ${b.author}`) : "", boardArchived(b) && b.moved_to ? `moved to “${ctx.store.get(b.moved_to)?.title || "another board"}”` : ""].filter(Boolean).join(" · ")}</div>` : ""}
        </a>`;
    const gridOf = (list) => html`<div class="board-grid ${view.preview ? "" : "no-preview"}">${list.map(tile)}</div>`;
    const grid = () => {
      const starred = boards.some((x) => x.b.favourite === true && !x.b.game);
      if (onlyPrimer || (view.sort !== "updated" && !starred)) return gridOf(boards);
      const groups = [];
      for (const x of boards) {
        const name = x.b.game ? "The game's board" : x.b.favourite === true ? "Starred" : view.sort === "updated" ? changeGroup(changedAt(x), now) : "All boards";
        const last = groups[groups.length - 1];
        if (last && last.name === name) last.list.push(x); else groups.push({ name, list: [x] });
      }
      return html`${groups.map((g) => html`<section class="board-group"><h3 class="board-group-head">${g.name} <span class="faint">${g.list.length}</span></h3>${gridOf(g.list)}</section>`)}`;
    };
    el.innerHTML = String(boards.length
      ? html`${onlyPrimer ? "" : html`<p class="small muted list-hint">〰 red string: noticed, not worked out yet · ━ synthesised · ? questions waiting for you</p>
        <div class="row wrap board-view-opts">
          <button class="chip ${view.preview ? "on" : ""}" data-view="preview">Preview</button>
          <button class="chip ${view.desc ? "on" : ""}" data-view="desc">Descriptions</button>
          <a class="chip" href="#/boards?mindprimer=1">◈ MindPrimer only</a>
          ${archivedCount || view.archived ? html`<button class="chip ${view.archived ? "on" : ""}" data-view="archived" title="Boards you've put away, kept whole">Archived ${archivedCount}</button>` : ""}
          <label class="board-sort"><span class="small muted">Sort</span> <select class="input small" data-sort aria-label="Sort boards">${Object.entries(SORTS).map(([k, v]) => html`<option value="${k}" ${view.sort === k ? "selected" : ""}>${v.label}</option>`)}</select></label>
        </div>`}
        ${grid()}`
      : onlyPrimer ? html`<div class="empty"><h3>No boards in MindPrimer yet</h3><p>Switch on ◈ MindPrimer on a board in <a href="#/boards">Boards</a> to show it here.</p></div>`
      : html`<div class="empty">${raw(icon("map"))}<h3>No boards yet</h3><p>A board is a corkboard for one question or project: pin notes, sources and Infodex cards, and tie red string between what connects.</p><p><button class="btn primary" data-act-inline="new">${raw(icon("plus"))}New board</button></p></div>`);
  }
  render();
  ui.onStore(() => render());
  // The star sits inside the tile's link: it toggles the star and doesn't open the board. Starring
  // isn't a change to the board, so it doesn't move it up Recently updated.
  on(el, "click", "[data-star]", async (e, b) => {
    e.preventDefault(); e.stopPropagation();
    const rec = ctx.store.get(b.dataset.star);
    if (!rec) return;
    await ctx.store.put({ ...rec, favourite: rec.favourite === true ? undefined : true });
  });
  on(el, "click", "[data-view]", (e, b) => { e.preventDefault(); view = { ...view, [b.dataset.view]: !view[b.dataset.view] }; saveView(view); render(); });
  on(el, "change", "[data-sort]", (e, s) => { view = { ...view, sort: s.value }; saveView(view); render(); el.querySelector("[data-sort]")?.focus(); });
  on(el, "click", "[data-act-inline=new]", () => document.querySelector('#topbar-actions [data-act="new"]')?.click());
}
