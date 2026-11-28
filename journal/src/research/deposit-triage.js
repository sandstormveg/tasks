// Sorting the Deposit quickly, and enjoying it. Three ways in, all with Undo:
//
// - Sort one at a time: a focused sheet showing one item, with big actions and
//   keys (→ or R To read, ← or D Drop, F File, T Tag, S or Space Skip, U Undo) and
//   swipes on a phone (right To read, left Drop). A count and a bar show the way to
//   an empty Deposit; the end is calm, not confetti.
// - Select: tick several cards, then To read, Drop, Tag or File them all at once.
// - Clear: an item already pinned on a board needs only one tap to leave the Deposit.
//
// Every action is one the cards already had (a status change, a tag, filing to a
// board), so nothing about the files changes. Tags are yours to add here; nothing in
// this module writes why, expect, surprised or notes.

import { html, raw, sheet, toast, on } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { statusPatch, formatAuthors, KINDS, cleanTags } from "../core/sources.js";
import { restored } from "../core/deposit-sort.js";
import { homesFor, fileTo, fileElsewhere, tagInput } from "./ui.js";

// Undo: one shared stack for this visit, so U in the sheet and Undo on a toast agree.
const undos = [];
let sortedThisVisit = 0;
export const sortedCount = () => sortedThisVisit;

/** Where a thought goes when it leaves the Deposit without a board; links go to To read. */
const leaveStatus = (s) => (s.kind === "thought" ? "filed" : "to-read");

async function remember(ctx, ids, label, extra = {}) {
  undos.push({ label, before: ids.map((id) => structuredClone(ctx.store.get(id))).filter(Boolean), ...extra });
  if (undos.length > 50) undos.shift();
}

/** Put the last action back. Returns its label, or null when there's nothing to undo. */
export async function undoLast(ctx) {
  const u = undos.pop();
  if (!u) return null;
  for (const b of u.before) {
    const cur = ctx.store.get(b.id);
    if (cur) await ctx.store.put(u.tags ? { ...cur, tags: b.tags } : restored(cur, b));
  }
  // A filed item's new pin and its red strings go too, so the board is as it was.
  for (const pinId of u.pins || []) {
    for (const r of ctx.records()) if (r.type === "string" && !r.deleted && (r.from === pinId || r.to === pinId)) await ctx.store.remove(r.id, { reason: "undo" });
    if (ctx.store.get(pinId)) await ctx.store.remove(pinId, { reason: "undo" });
  }
  sortedThisVisit = Math.max(0, sortedThisVisit - (u.sorted || 0));
  return u.label;
}

const undoToast = (ctx, msg) => toast(msg, { action: "Undo", timeout: 6000, onAction: async () => { const l = await undoLast(ctx); if (l) toast(`Undone: ${l}`, { timeout: 2000 }); } });

/** Move several items at once (To read, Drop, or leave the Deposit), with one Undo. */
export async function moveMany(ctx, ids, to, { quiet = false } = {}) {
  ids = ids.filter((id) => ctx.store.get(id)?.status === "inbox");
  if (!ids.length) return 0;
  await remember(ctx, ids, to === "dropped" ? "drop" : "move", { sorted: ids.length });
  const now = ctx.now();
  for (const id of ids) {
    const s = ctx.store.get(id);
    const st = to === "leave" ? leaveStatus(s) : to;
    await ctx.store.put({ ...s, ...statusPatch(s, st, now) });
  }
  sortedThisVisit += ids.length;
  if (!quiet) undoToast(ctx, `${to === "dropped" ? "Dropped" : to === "leave" ? "Cleared" : "Moved to To read"}: ${ids.length === 1 ? "1 item" : `${ids.length} items`}`);
  return ids.length;
}

/** Add tags to several items (keeps the ones they have), with one Undo. */
export async function tagMany(ctx, ids, { quiet = false } = {}) {
  if (!ids.length) return 0;
  const tagger = tagInput(ctx);
  const ok = await sheet({
    title: ids.length === 1 ? "Tag it" : `Tag ${ids.length} items`,
    body: html`<p class="small faint" style="margin:0 0 8px">Added to the tags they already have.</p>${tagger.markup}`,
    foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Add tags</button>`,
    setup: (d, close) => { tagger.wire(d); d.querySelector("[data-ok]").addEventListener("click", () => close(true)); setTimeout(() => d.querySelector("[data-tag-in]")?.focus(), 30); },
  });
  const tags = cleanTags(tagger.tags);
  if (!ok || !tags.length) return 0;
  await remember(ctx, ids, "tags", { tags: true });
  for (const id of ids) {
    const s = ctx.store.get(id);
    if (s) await ctx.store.put({ ...s, tags: [...new Set([...(s.tags || []), ...tags])] });
  }
  if (!quiet) undoToast(ctx, `Tagged ${ids.length === 1 ? "1 item" : `${ids.length} items`} #${tags.join(" #")}`);
  return ids.length;
}

/** File one item to its best suggestion (or let you pick), with Undo that unpins it again. */
export async function fileOne(ctx, id, { pick = false, home: chosen = null } = {}) {
  const s = ctx.store.get(id);
  if (!s) return false;
  const before = structuredClone(s);
  const home = pick ? null : chosen || homesFor(ctx, s)[0];
  const pinId = home ? await fileTo(ctx, id, home) : await fileElsewhere(ctx, id);
  if (pinId === null && ctx.store.get(id)?.status === "inbox") return false; // cancelled the picker
  undos.push({ label: "file", before: [before], pins: pinId ? [pinId] : [], sorted: 1 });
  sortedThisVisit += 1;
  return true;
}

/** Filing many: each goes to its own best suggestion; those with none wait for you. */
export async function fileMany(ctx, ids) {
  let filed = 0, left = 0;
  for (const id of ids) {
    const s = ctx.store.get(id);
    const home = s && homesFor(ctx, s)[0];
    if (!home) { left++; continue; }
    const pinId = await fileTo(ctx, id, home);
    undos.push({ label: "file", before: [structuredClone(s)], pins: pinId ? [pinId] : [], sorted: 1 });
    sortedThisVisit += 1;
    filed++;
  }
  toast(left ? `Filed ${filed}; ${left} had no suggestion — file those one at a time.` : `Filed ${filed} to their best boards`, { timeout: 5000 });
  return filed;
}

/**
 * The one-at-a-time sheet. `queue` is the ids to go through, in order. Resolves when
 * you close it or reach the end.
 */
export function triage(ctx, queue) {
  let i = 0;
  const done = new Set();
  const total = queue.length;
  const current = () => {
    while (i < queue.length && (done.has(queue[i]) || ctx.store.get(queue[i])?.status !== "inbox")) i++;
    return i < queue.length ? ctx.store.get(queue[i]) : null;
  };

  return sheet({
    title: "Sort the Deposit",
    wide: true,
    body: html`<div class="triage" data-triage tabindex="-1">
      <div class="triage-progress"><div class="triage-bar"><span data-bar></span></div><span class="small faint" data-count></span></div>
      <div class="triage-stage" data-stage></div>
      <div class="triage-actions" data-acts>
        <button class="btn triage-drop" data-t="drop" title="Drop (← or D)">${raw(icon("close"))}Drop</button>
        <button class="btn" data-t="skip" title="Skip (S or Space)">Skip</button>
        <button class="btn" data-t="tag" title="Tag (T)">${raw(icon("tag"))}Tag</button>
        <button class="btn" data-t="file" title="File to its best board (F)">${raw(icon("map"))}File</button>
        <button class="btn primary" data-t="read" title="To read (→ or R)">${raw(icon("bookmark"))}To read</button>
      </div>
      <p class="small faint triage-keys">Keys: → To read · ← Drop · F File · T Tag · S Skip · U Undo. On a phone, swipe the card.</p>
    </div>`,
    foot: html`<button class="btn ghost" data-t="undo">${raw(icon("history"))}Undo</button><button class="btn" data-close>Done for now</button>`,
    setup: (d) => {
      const stage = d.querySelector("[data-stage]");
      const draw = (flash = "") => {
        const s = current();
        const sortedHere = done.size;
        d.querySelector("[data-bar]").style.width = `${total ? Math.round((sortedHere / total) * 100) : 100}%`;
        d.querySelector("[data-count]").textContent = s ? `${sortedHere} sorted · ${queue.length - i} to go` : `${sortedHere} sorted`;
        d.querySelector("[data-acts]").hidden = !s;
        if (!s) {
          stage.innerHTML = String(html`<div class="triage-done">${raw(icon("check"))}<h3>${sortedHere ? "That's the lot" : "Nothing to sort here"}</h3>
            <p class="muted">${sortedHere ? `You sorted ${sortedHere} ${sortedHere === 1 ? "thing" : "things"}. The Deposit is lighter.` : "Everything in this view has a home."}</p></div>`);
          return;
        }
        const by = [formatAuthors(s.authors), s.year].filter(Boolean).join(", ");
        const homes = homesFor(ctx, s);
        stage.innerHTML = String(html`<article class="triage-card ${flash}" data-card>
          <div class="triage-kind faint small">${[KINDS[s.kind || "article"], s.site].filter(Boolean).join(" · ")}</div>
          <h3 class="triage-title">${s.title || s.url}</h3>
          ${by ? html`<div class="small muted">${by}</div>` : ""}
          ${s.tags?.length ? html`<div class="src-tags">${s.tags.map((t) => html`<span class="tag">#${t}</span>`)}</div>` : ""}
          ${s.why ? html`<p class="triage-why">${s.why}</p>` : ""}
          ${s.kind === "thought" && s.body ? html`<p class="triage-why">${s.body.slice(0, 400)}${s.body.length > 400 ? "…" : ""}</p>` : ""}
          ${homes.length ? html`<div class="small faint" style="margin-top:10px">Could go: ${homes.map((h) => h.title).join(" · ")}</div>` : ""}
          ${s.url ? html`<a class="small" href="${s.url}" target="_blank" rel="noopener">${raw(icon("external"))}Open the link</a>` : ""}
        </article>`);
      };

      const act = async (t) => {
        const s = current();
        if (t === "undo") {
          const l = await undoLast(ctx);
          if (!l) { toast("Nothing to undo", { timeout: 1500 }); return; }
          // Step back to the item that was just sorted, if it's back in the Deposit.
          const back = [...done].reverse().find((id) => ctx.store.get(id)?.status === "inbox");
          if (back) { done.delete(back); i = queue.indexOf(back); }
          draw("in");
          return;
        }
        if (!s) return;
        const card = stage.querySelector("[data-card]");
        const leave = async (cls, fn) => {
          card?.classList.add(cls);
          await fn();
          done.add(s.id);
          setTimeout(() => draw("in"), 160);
        };
        if (t === "read") await leave("out-right", () => moveMany(ctx, [s.id], "to-read", { quiet: true }));
        else if (t === "drop") await leave("out-left", () => moveMany(ctx, [s.id], "dropped", { quiet: true }));
        else if (t === "skip") { i++; draw("in"); }
        else if (t === "tag") { await tagMany(ctx, [s.id], { quiet: true }); draw(); }
        else if (t === "file") {
          const ok = await fileOne(ctx, s.id, { pick: !homesFor(ctx, s).length });
          if (ok) { done.add(s.id); setTimeout(() => draw("in"), 160); }
        }
      };

      on(d, "click", "[data-t]", (e, b) => act(b.dataset.t));
      d.addEventListener("keydown", (e) => {
        if (e.target.closest("input, textarea") || e.ctrlKey && e.key !== "z" || e.metaKey || e.altKey) return;
        const k = e.key.toLowerCase();
        const t = { arrowright: "read", r: "read", arrowleft: "drop", d: "drop", f: "file", t: "tag", s: "skip", " ": "skip", u: "undo", z: e.ctrlKey ? "undo" : "" }[k];
        if (t) { e.preventDefault(); act(t); }
      });

      // Swipes: drag the card; past a third of its width it goes, otherwise it springs back.
      let x0 = null, dx = 0;
      stage.addEventListener("pointerdown", (e) => { if (e.target.closest("a, button")) return; x0 = e.clientX; dx = 0; stage.setPointerCapture?.(e.pointerId); });
      stage.addEventListener("pointermove", (e) => {
        if (x0 === null) return;
        dx = e.clientX - x0;
        const card = stage.querySelector("[data-card]");
        if (card) { card.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`; card.dataset.lean = dx > 40 ? "read" : dx < -40 ? "drop" : ""; }
      });
      const end = () => {
        if (x0 === null) return;
        x0 = null;
        const card = stage.querySelector("[data-card]");
        const far = (card?.offsetWidth || 300) / 3;
        if (card) { card.style.transform = ""; card.dataset.lean = ""; }
        if (dx > far) act("read");
        else if (dx < -far) act("drop");
      };
      stage.addEventListener("pointerup", end);
      stage.addEventListener("pointercancel", end);

      draw();
      setTimeout(() => d.querySelector("[data-triage]")?.focus(), 30);
    },
  });
}
