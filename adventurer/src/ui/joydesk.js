// Joy standing at the Guild's reception desk (desktop only, when desktop Joy has stepped over).
// Walnut counter, a brass lamp, her current look behind the counter, and the receptionist's lines.

import { html } from "./dom.js";
import { deskArt } from "../core/joydesk.js";

export function joyDesk(name, look, lines, tail = "") {
  return html`<section class="joy-desk" data-say-joy role="button" tabindex="0" title="Tap to talk to ${name}" aria-label="${name} at the reception desk">
    <div class="desk-back" aria-hidden="true"><span class="desk-lamp"></span><span class="desk-board"></span></div>
    <img class="desk-joy" src="${deskArt(look)}" alt="" loading="lazy" decoding="async">
    <div class="desk-say"><span class="desk-name">${name} · at the desk</span>
      ${lines.map((l, i) => html`<p class="type" style="--i:${i}" data-line>${l}</p>`)}${tail}</div>
    <div class="desk-counter" aria-hidden="true"><span class="desk-bell"></span><span class="desk-ledger"></span></div>
  </section>`;
}
