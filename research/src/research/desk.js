// Marginalia's desk on screen (beside the Deposit and the Library): the boards' question cards that
// wait for your answer, each a link straight to the card, and the answers of yours nobody has acted
// on yet, each with why and a Done tick. The logic is core/desk.js; this is the drawing, the
// "since you last looked" mark, and a light check of the repos.
//
// Checking the repos: a question about a pull request is done once GitHub says it's merged or closed.
// The board's pr pins say what GitHub said at the last board sync; between syncs, the desk asks GitHub
// itself for just those pull requests (one small request each, at most every ten minutes, with your
// GitHub token, which needs read access to that repo). If GitHub can't be reached or the token can't
// see the repo, the last sync's word stands and nothing breaks. Nothing is ever written to GitHub.

import { html, raw, on, toast } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { boardDesk, actedPatch } from "../core/desk.js";

const SEEN = "research.desk.seen";
const PULLS = "desk-pulls";
const FRESH_MS = 10 * 60 * 1000;
const SHOW = 6; // per list; the rest are a tap away on their board

/** When you last looked at the desk on this device (ISO), and mark now as seen for next time. */
export function lastSeen(now) {
  let prev = "";
  try { prev = localStorage.getItem(SEEN) || ""; localStorage.setItem(SEEN, now); } catch { /* private window */ }
  return prev;
}

/** The live check's answers by "owner/repo#n" (from this device's cache), for boardDesk. */
export const cachedPulls = (ctx) => {
  const c = ctx.store.getKv(PULLS, {}) || {};
  return Object.fromEntries(Object.entries(c).filter(([, v]) => v?.state).map(([k, v]) => [k, v]));
};

/** Ask GitHub about the pull requests the desk is waiting on. Resolves true if any answer changed. */
export async function checkPulls(ctx, keys, { fetchFn = globalThis.fetch } = {}) {
  const token = ctx.secrets().githubToken;
  if (!keys.length || !token || !fetchFn) return false;
  const cache = { ...(ctx.store.getKv(PULLS, {}) || {}) };
  const due = keys.filter((k) => !cache[k] || Date.now() - (cache[k].checked || 0) > FRESH_MS).slice(0, 12);
  if (!due.length) return false;
  let changed = false;
  await Promise.all(due.map(async (k) => {
    const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(k);
    if (!m) return;
    try {
      const res = await fetchFn(`https://api.github.com/repos/${m[1]}/pulls/${m[2]}`, { headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` }, cache: "no-store" });
      if (!res.ok) { cache[k] = { ...(cache[k] || {}), checked: Date.now(), error: res.status }; return; }
      const pr = await res.json();
      const state = pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : pr.draft ? "draft" : "open";
      if (cache[k]?.state !== state || cache[k]?.updated_at !== pr.updated_at) changed = true;
      cache[k] = { state, updated_at: pr.updated_at, checked: Date.now() };
    } catch { cache[k] = { ...(cache[k] || {}), checked: Date.now() }; } // offline: try again later
  }));
  await ctx.store.setKv(PULLS, cache);
  return changed;
}

const item = (it, extra = "") => html`<li class="desk-item${it.fresh ? " fresh" : ""}">
  <a href="${it.href}" class="desk-link">${it.fresh ? html`<span class="desk-new">New</span>` : ""}${it.text}</a>
  <span class="faint small desk-where">${it.boardTitle}${it.about ? html` · ${it.about}` : ""}</span>${extra}</li>`;

/** The desk's markup, or "" when nothing waits. */
export function deskMarkup(desk) {
  if (!desk.open.length && !desk.undone.length) return "";
  const more = (list) => {
    if (list.length <= SHOW) return "";
    const rest = list.slice(SHOW);
    const boards = new Set(rest.map((x) => x.board)).size;
    return html`<p class="small faint desk-more">and ${rest.length} more${boards === 1 ? html` on <a href="#/board/${rest[0].board}">${rest[0].boardTitle}</a>` : ""}.</p>`;
  };
  return String(html`<section class="desk" aria-label="Waiting on you">
    ${desk.open.length ? html`<h3 class="desk-h">${raw(icon("question"))}Waiting for your answer <span class="faint">${desk.open.length}</span></h3>
      <ul class="desk-list">${desk.open.slice(0, SHOW).map((q) => item(q))}</ul>${more(desk.open)}` : ""}
    ${desk.undone.length ? html`<h3 class="desk-h">Answered, not acted on <span class="faint">${desk.undone.length}</span></h3>
      <ul class="desk-list">${desk.undone.slice(0, SHOW).map((u) => item(u, html`<span class="small desk-why${u.you ? " you" : ""}">${u.why}</span>
        <button type="button" class="chip small desk-done" data-desk-done="${u.id}" title="Mark it done, so it leaves the desk">${raw(icon("check"))}Done</button>`))}</ul>${more(desk.undone)}` : ""}
  </section>`);
}

/**
 * Draw the desk into `box` and keep it current. `onDesk(desk)` hears every new desk (for
 * Marginalia's lines). Returns a redraw function.
 */
export function mountDesk(box, ctx, { seen = "", onDesk = () => {}, cleanup } = {}) {
  let said = "";
  const draw = () => {
    const desk = boardDesk(ctx.records(), { seen, pulls: cachedPulls(ctx) });
    const markup = deskMarkup(desk);
    if (markup !== said) { said = markup; box.innerHTML = markup; }
    onDesk(desk);
    return desk;
  };
  const first = draw();
  // Check the repos once the desk is up; redraw only if GitHub said something new.
  checkPulls(ctx, first.pulls).then((changed) => { if (changed && box.isConnected) draw(); }).catch(() => {});
  if (!box._deskWired) {
    box._deskWired = true;
    on(box, "click", "[data-desk-done]", async (e, b) => {
      const q = ctx.store.get(b.dataset.deskDone);
      if (!q) return;
      await ctx.store.put({ ...q, ...actedPatch({ now: ctx.now() }) });
      toast("Marked done", { timeout: 3000, action: "Undo", onAction: async () => {
        const cur = ctx.store.get(q.id);
        if (cur) await ctx.store.put({ ...cur, acted: undefined, acted_by: undefined, acted_note: undefined, updated: ctx.now() });
      } });
    });
  }
  cleanup?.(() => { said = ""; });
  return draw;
}
