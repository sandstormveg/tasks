// The Rift Cache on the Guild board (JoyDot's mockups, design/rift-cache/): the reception painting with a tiny
// opal glint on the counter chest, a clue line, a "before opening" sheet (category and Free, never the contents),
// the reveal (1,080 ms; 160 ms fade with reduced motion), and the reward card with Send to my pack / Save.

import { html, sheet, toast, errorToast } from "./dom.js";
import { curioLine } from "../core/rift.js";

let cached = null;   // {at, rift} so redraws don't refetch
const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The painting with the glint (Guild Hall theme only) and the clue line (every theme; it's also the
 *  keyboard and screen-reader route to the cache). The cache loads after the board draws. */
export function riftHero(art) {
  return html`${art ? html`<section class="guild-hero" aria-label="The Guild's reception">
    <img src="icons/hall/reception.webp" alt="Joy at the Guild's reception desk" decoding="async">
    <span data-rift-glint></span></section>` : ""}<div data-rift-clue></div>`;
}

export async function fillRift(el, ctx, { fresh = false } = {}) {
  try {
    if (fresh || !cached || Date.now() - cached.at > 60000) cached = { at: Date.now(), rift: await ctx.rift() };
  } catch { return; }
  const r = cached.rift;
  const glint = el.querySelector("[data-rift-glint]"), clue = el.querySelector("[data-rift-clue]");
  if (!r || !clue) return;
  const st = r.state;
  if (glint) glint.outerHTML = String(st.opened ? html`<span class="rift-spent" aria-hidden="true"></span>` : html`<button class="rift-glint" data-rift aria-label="Something glints on the counter: open the Rift Cache"></button>`);
  clue.innerHTML = String(st.opened
    ? html`<button class="rift-clue opened" data-rift><span class="rift-mark">◈</span> ${r.cache.reward.title}<span class="muted small"> · ${curioLine(st) || "Saved in the Guild"}</span></button>`
    : html`<button class="rift-clue" data-rift>${r.cache.clue}</button>`);
  el.querySelectorAll("[data-rift]").forEach((b) => b.addEventListener("click", () => openRift(el, ctx)));
}

async function openRift(el, ctx) {
  const r = cached?.rift;
  if (!r) return;
  if (!r.state.opened) {
    const go = await sheet({
      title: "Rift Cache",
      body: html`<div class="rift-before"><div class="rift-box closed" aria-hidden="true"><i></i></div>
        <p class="rift-cat">${r.cache.category}</p>
        <p class="rift-cost"><b>Free</b> · nothing is spent to open this one</p>
        <p class="muted small">You'll see what's inside once it's open. "Not now" leaves it where it is.</p></div>`,
      foot: html`<button class="btn" data-close>Not now</button><button class="btn primary" data-ok>Open</button>`,
      setup: (d, close) => d.querySelector("[data-ok]").addEventListener("click", () => close(true)),
    });
    if (go !== true) return;
    try { await ctx.riftAct("open", r.cache); } catch (e) { return errorToast(e); }
    r.state.opened = true;
    await reveal();
  }
  await rewardCard(ctx, r);
  fillRift(el, ctx, { fresh: true });
}

/** The reveal: lock → click → lid and opal light → card rises → lands (reveal-motion.md). */
function reveal() {
  return new Promise((resolve) => {
    const o = document.createElement("div");
    o.className = "rift-reveal" + (reduce() ? " reduced" : "");
    o.innerHTML = `<div class="rift-box"><i class="lock"></i><i class="lid"></i><i class="light"></i></div><div class="rift-card-ghost"></div>
      <button class="btn ghost small rift-skip">Skip</button>`;
    document.body.appendChild(o);
    const done = () => { o.remove(); resolve(); };
    o.querySelector(".rift-skip").addEventListener("click", done);
    setTimeout(done, reduce() ? 200 : 1250);
  });
}

function rewardCard(ctx, r) {
  const w = r.cache.reward, b = w.back;
  return sheet({
    title: "Reward card",
    body: html`<div class="rift-card" data-face="front">
        <div class="face front"><p class="kicker">Reward card · ${r.cache.category}</p><h4>${w.title}</h4><div class="rift-sigil" aria-hidden="true"></div>
          ${w.lede ? html`<p class="lede">${w.lede}</p>` : ""}<p class="mech">${w.front}</p>
          <button class="linkish" data-flip>Flip for claim and sources</button></div>
        <div class="face back"><h4>${w.title}</h4>
          <dl><dt>Claim</dt><dd>${b.claim}</dd><dt>Source</dt><dd>${b.source}</dd><dt>Caveat</dt><dd>${b.caveat}</dd><dt>Provenance</dt><dd>${b.provenance}</dd></dl>
          <button class="linkish" data-flip>Flip back</button></div>
      </div><p class="muted small rift-status" data-status>${curioLine(r.state)}</p>`,
    foot: html`${r.state.sent ? "" : html`<button class="btn primary" data-send>Send to my pack</button>`}
      ${r.state.saved ? "" : html`<button class="btn ghost" data-save>Save</button>`}<button class="btn" data-close>Close</button>`,
    setup: (d) => {
      const card = d.querySelector(".rift-card");
      d.querySelectorAll("[data-flip]").forEach((x) => x.addEventListener("click", () => { card.dataset.face = card.dataset.face === "front" ? "back" : "front"; }));
      const act = (action, btn, line) => async () => {
        btn.disabled = true;
        try {
          await ctx.riftAct(action, r.cache);
          r.state[action === "send" ? "sent" : "saved"] = true;
          btn.remove();
          d.querySelector("[data-status]").textContent = curioLine(r.state) || line;
          toast(line);
        } catch (e) { btn.disabled = false; errorToast(e); }
      };
      const send = d.querySelector("[data-send]"), save = d.querySelector("[data-save]");
      send?.addEventListener("click", act("send", send, "Sent: it'll be in your pack next time you play."));
      save?.addEventListener("click", act("save", save, "Saved in the Guild."));
    },
  });
}

/** The Curios shelf (Broker tab): three slots; the Rift card fills one after it's answered in-game. */
export function curiosShelf(rift) {
  const curio = rift?.state?.curio;
  const slots = [curio ? html`<div class="curio filled" title="${curio.title}"><span class="rift-mark">◈</span><b>${curio.title}</b><span class="muted small">Babel keepsake</span></div>` : null, null, null];
  return html`<section class="curios" aria-label="Curios shelf"><h2 class="panel-title"><span>Curios</span><span class="muted small">${curio ? 1 : 0} of 3</span></h2>
    <div class="curio-row">${slots.map((s) => s || html`<div class="curio empty" aria-label="Empty slot"></div>`)}</div></section>`;
}
