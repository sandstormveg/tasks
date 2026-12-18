// The Broker's stall (with aworlddirector, 14 Dec 2026): spend XP on wares for Another World. Lifetime XP and
// rank never go down; the wallet is lifetime minus the shared ledger. Fixed prices and known contents.
// Each ware's one-line reason comes from the weekly stall file (the guild master writes it from totals only).
// Commissions (18 Dec 2026): the game's quest proposals; buying one asks the game's director to build it next.

import { html, toast, confirmSheet } from "../ui/dom.js";
import { curiosShelf } from "../ui/rift.js";
import { canBuy, parcelState } from "../core/broker.js";
import { canCommission, isCommission } from "../core/commissions.js";

export async function mount(el, ctx, route, ui) {
  let state = null, busy = false, error = "", rift = null;
  const draw = () => {
    if (!state) { el.innerHTML = String(html`<h2 class="view-title">⚖ The Broker</h2><p class="muted">Opening the stall…</p>`); return; }
    if (state.needsToken) {
      el.innerHTML = String(html`<h2 class="view-title">⚖ The Broker</h2><p class="notice">The Broker keeps the ledger in your private data. Add your GitHub key in Settings first.</p>`);
      return;
    }
    const { stall, owned, rows, purse, lifetime, delivered } = state;
    const mine = rows.filter((r) => r.surface === "adventurer" && !isCommission(r));
    const commissions = state.commissions || [];
    el.innerHTML = String(html`<h2 class="view-title">⚖ The Broker</h2>
      <section class="broker-purse">
        <div><span class="purse-num">${purse}</span><span class="purse-unit">XP to spend</span></div>
        <p class="muted small">Lifetime ${lifetime} XP stays yours: spending never lowers your rank. The game and the Guild share this purse.</p>
      </section>
      ${error ? html`<p class="notice">${error}</p>` : ""}
      <section class="stall" aria-label="This week's wares">
        <h3 class="stall-head">This week's wares${stall.week ? html` <span class="muted small">· ${stall.week}</span>` : ""}</h3>
        ${stall.wares.length ? stall.wares.map((w) => {
          const can = canBuy(w, { purse, owned, rows });
          return html`<article class="ware ${can.ok ? "" : "ware-off"}">
            <div class="ware-seal" aria-hidden="true">${w.kind === "curio" ? "✦" : "⚒"}</div>
            <div class="grow"><h4>${w.name}</h4><p class="ware-line">${w.line}</p></div>
            <div class="ware-buy"><span class="ware-price">${w.xp} XP</span>
              ${can.ok ? html`<button class="btn primary small" data-buy="${w.id}" ${busy ? "disabled" : ""}>Buy</button>` : html`<span class="muted small">${can.why}</span>`}</div>
          </article>`;
        }) : html`<p class="muted">The stall is empty this week.</p>`}
      </section>
      ${commissions.length ? html`<section class="stall commissions" aria-label="Quest commissions">
        <h3 class="stall-head">Commissions <span class="muted small">· quests for Another World, built to order</span></h3>
        <p class="muted small">Commission a quest and the game's director builds it next. When it's ready it goes on the Guild notice board in the game.</p>
        ${commissions.map((p) => {
          const can = canCommission(p, { purse, rows });
          return html`<article class="ware ${can.ok ? "" : "ware-off"}">
            <div class="ware-seal" aria-hidden="true">✒</div>
            <div class="grow"><h4>${p.title}</h4><p class="ware-line">${p.pitch}</p>
              <p class="muted small">${p.giver}${p.sizeLabel ? html` · ${p.sizeLabel}` : ""}</p></div>
            <div class="ware-buy"><span class="ware-price">${p.xp} XP</span>
              ${can.ok ? html`<button class="btn primary small" data-commission="${p.id}" ${busy ? "disabled" : ""}>Commission</button>` : html`<span class="muted small">${can.why}</span>`}</div>
          </article>`;
        })}
      </section>` : ""}
      ${mine.length ? html`<section class="parcels"><h3>Your purchases</h3>${mine.slice(-8).reverse().map((r) => html`<p class="small">
        <b>${r.note || r.ware}</b> · ${r.xp} XP · <span class="muted">${parcelState(r, delivered)}</span></p>`)}</section>` : ""}
      ${curiosShelf(rift)}`);
  };
  const load = async () => {
    ctx.rift().then((r) => { rift = r; if (state) draw(); }).catch(() => {});
    try { state = await ctx.broker(); error = ""; } catch (e) { error = e.message || String(e); state = state || { stall: { wares: [] }, owned: new Set(), rows: [], purse: 0, lifetime: 0, delivered: new Set(), commissions: [] }; }
    draw();
  };
  el.addEventListener("click", async (ev) => {
    const cid = ev.target.closest("[data-commission]")?.dataset.commission;
    if (cid && !busy) {
      const p = (state.commissions || []).find((x) => x.id === cid);
      if (!p) return;
      const ok = await confirmSheet(`Commission ${p.title} for ${p.xp} XP?`, { title: "Commissions", confirm: `Commission for ${p.xp} XP`,
        detail: "Your lifetime XP and rank stay the same. The game's director builds it next; it goes on the Guild notice board when it's ready." });
      if (!ok) return;
      busy = true; draw();
      try { await ctx.commission(p); toast(`✒ ${p.title} is commissioned. It goes on the notice board in the game when it's built.`, { timeout: 6000 }); }
      catch (e) { toast(e.message || String(e), { error: true }); }
      busy = false; await load();
      return;
    }
    const id = ev.target.closest("[data-buy]")?.dataset.buy;
    if (!id || busy) return;
    const ware = state.stall.wares.find((w) => w.id === id);
    const ok = await confirmSheet(`Spend ${ware.xp} XP on the ${ware.name}?`, { title: "The Broker", confirm: `Buy for ${ware.xp} XP`,
      detail: "Your lifetime XP and rank stay the same. The game delivers it to your pack next time you play." });
    if (!ok) return;
    busy = true; draw();
    try { await ctx.buy(ware); toast(`⚖ The ${ware.name} is yours. It'll be in your pack next time you play.`, { timeout: 6000 }); }
    catch (e) { toast(e.message || String(e), { error: true }); }
    busy = false; await load();
  });
  draw();
  await load();
}
