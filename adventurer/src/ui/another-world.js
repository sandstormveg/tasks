import { activeNotices } from "../core/notices.js";
import { html } from "./dom.js";

/** The game publishes playable notices; the Broker separately shows commissions. */
export function worldNoticesAndLog(doc, now) {
  const list = activeNotices(doc, now);
  return html`<section class="another-world" aria-label="Another World">
    <h2 class="panel-title">Another World</h2>
    ${list.length ? html`<div class="notice-list">${list.map((n) => html`<article class="notice-card">
      ${n.giver ? html`<div class="muted small">${n.giver}</div>` : ""}
      <h3>${n.title}</h3>
      ${n.text ? html`<p class="small">${n.text}</p>` : ""}
      ${n.xp != null ? html`<p class="small muted">Costs ${n.xp} XP in-game</p>` : ""}
    </article>`)}</div>` : html`<p class="muted small panel-empty">${doc
      ? "No active notices in the latest game export."
      : "No game notice feed synced yet."} <a href="#/broker">Browse commissions in the Broker</a>.</p>`}
  </section>
  <section class="another-world" aria-labelledby="board-log-heading">
    <h2 class="panel-title" id="board-log-heading">Guild Log</h2>
    <p class="muted small">Review quests you’ve turned in.</p>
    <a class="btn small" href="#/log">Open Guild Log</a>
  </section>`;
}
