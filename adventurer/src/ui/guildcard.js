// The Guild Adventurer Permit: one card, three looks (Settings › Guild card › Style).
// The markup is the same for every style; styles/card.css and the SVG classes decide
// whether the rank sits in a neon seal, a wax seal or a pixel shield. The portrait is
// a sigil drawn from the holder's initials, or a picture kept on this device only
// (localStorage, never synced or uploaded).

import { html, raw, escapeHtml } from "./dom.js";
import { sigilOf } from "../core/permit.js";

const f1 = (n) => n.toFixed(1);

/** The portrait: a star sigil with rings and the initials, sized to its frame. */
export function sigilSvg(name, letters) {
  const { points, step, turn, rings } = sigilOf(name);
  const c = 50, R = 34;
  const at = (i, r) => { const t = ((turn + (i * step * 360) / points) * Math.PI) / 180 - Math.PI / 2; return [c + r * Math.cos(t), c + r * Math.sin(t)]; };
  const star = Array.from({ length: points }, (_, i) => at(i, R).map(f1).join(",")).join(" ");
  const spoke = (i, r) => { const t = ((turn + (i * 360) / points) * Math.PI) / 180 - Math.PI / 2; return [c + r * Math.cos(t), c + r * Math.sin(t)]; };
  const ticks = Array.from({ length: points }, (_, i) => { const [x1, y1] = spoke(i, R), [x2, y2] = spoke(i, 44); return `<line x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}"/>`; }).join("");
  const ring = Array.from({ length: rings }, (_, i) => `<circle cx="50" cy="50" r="${44 + i * 2.5}"/>`).join("");
  const text = letters || "?";
  return `<svg class="gc-sigil" viewBox="0 0 100 100" role="img" aria-label="Sigil${letters ? ` for ${escapeHtml(letters)}` : ""}">
    <g class="gc-sigil-lines">${ring}${ticks}<polygon points="${star}"/></g>
    <circle class="gc-sigil-core" cx="50" cy="50" r="19"/>
    <text x="50" y="51" text-anchor="middle" dominant-baseline="central" class="gc-sigil-text" font-size="${text.length > 1 ? 18 : 22}">${escapeHtml(text)}</text></svg>`;
}

/** The rank stamp: a round seal (Neon, Parchment) and a pixel shield (8-bit); CSS shows one. */
export function sealSvg(rank) {
  const teeth = Array.from({ length: 48 }, (_, i) => { const t = (i * Math.PI) / 24, r = i % 2 ? 54 : 58; return `${f1(60 + r * Math.cos(t))},${f1(60 + r * Math.sin(t))}`; }).join(" ");
  const r = escapeHtml(rank);
  return `<svg class="gc-seal-svg" viewBox="0 0 120 120" role="img" aria-label="${r}-rank">
    <defs><path id="gc-arc" d="M60,60 m-40,0 a40,40 0 1,1 80,0 a40,40 0 1,1 -80,0"/></defs>
    <g class="gc-round">
      <polygon class="gc-seal-edge" points="${teeth}"/>
      <circle class="gc-seal-face" cx="60" cy="60" r="50"/>
      <circle class="gc-seal-ring" cx="60" cy="60" r="46"/>
      <circle class="gc-seal-ring gc-dots" cx="60" cy="60" r="32"/>
      <text class="gc-seal-arc"><textPath href="#gc-arc" startOffset="0" textLength="246" lengthAdjust="spacing">ADVENTURER GUILD ✦ SANDSTORM CHAPTER ✦</textPath></text>
      <path class="gc-seal-shine" d="M28,40 A38,38 0 0 1 60,22" />
      <text class="gc-seal-letter" x="60" y="62" text-anchor="middle" dominant-baseline="central">${r}</text>
    </g>
    <g class="gc-shield">
      <path class="gc-shield-out" d="M16 10H104V70H98V82H90V92H80V100H70V108H50V100H40V92H30V82H22V70H16Z"/>
      <path class="gc-shield-in" d="M24 18H96V66H90V78H82V88H72V96H62V100H58V96H48V88H38V78H30V66H24Z"/>
      <path class="gc-shield-hi" d="M28 22H52V28H34V58H28Z"/>
      <text class="gc-shield-letter" x="60" y="56" text-anchor="middle" dominant-baseline="central">${r}</text>
    </g></svg>`;
}

/**
 * The permit. `p` is cardOf(snapshot); `style` one of CARD_STYLES; `portrait` a data URL or "".
 * An unnamed traveller gets an "Enter your name" button (data-card-name) instead of a name.
 */
export function guildCard(p, { style = "neon", portrait = "" } = {}) {
  const frame = portrait
    ? html`<img class="gc-photo" src="${portrait}" alt="Portrait">`
    : raw(sigilSvg(p.name, p.initials));
  return html`<section class="gcard" data-style="${style}" data-metal="${(p.metal || "").toLowerCase()}" aria-label="Guild Adventurer Permit, ${p.rank}-rank, ${p.metal} seal">
    <i class="gc-corner tl"></i><i class="gc-corner tr"></i><i class="gc-corner bl"></i><i class="gc-corner br"></i>
    <header class="gc-head">
      <div class="gc-title">Guild Adventurer Permit <span class="gc-title-rank">(${p.rank}-rank)</span></div>
      ${p.name
        ? html`<div class="gc-name">${p.name}</div>`
        : html`<button type="button" class="gc-name gc-name-prompt" data-card-name>Enter your name</button>`}
      ${p.epithet ? html`<div class="gc-epithet">${p.epithet}</div>` : ""}
    </header>
    <div class="gc-body">
      <div class="gc-portrait">${frame}</div>
      <dl class="gc-fields">
        <div><dt>Class</dt><dd>${p.className}${p.classLevel ? html` <small>Lv ${p.classLevel}</small>` : ""}</dd></div>
        ${p.title ? html`<div><dt>Title</dt><dd>${p.title}</dd></div>` : ""}
        <div><dt>Issued by</dt><dd>${p.issuedBy}</dd></div>
        <div><dt>Issuer</dt><dd>${p.issuer}</dd></div>
        <div><dt>Certified</dt><dd>${p.certified || "First quest pending"}</dd></div>
        <div><dt>Quests</dt><dd>${p.cleared} cleared</dd></div>
      </dl>
      <div class="gc-seal">${raw(sealSvg(p.rank))}<div class="gc-lv">${p.metal} · Lv ${p.level}</div></div>
    </div>
    <p class="gc-registered">${p.registered}</p>
    ${p.eligible ? html`<p class="gc-eligible">${p.eligible}</p>` : ""}
    <footer class="gc-foot">
      <div class="gc-sign"><span class="gc-sig">${p.name}</span></div>
      <div class="gc-sign-label">Traveller's signature</div>
    </footer>
  </section>`;
}

/** Earned titles and epithets, under the card. Quiet: closed by default. */
export function deedsDetails(p) {
  if (!p.titles.length && !p.epithets.length) return "";
  return html`<details class="gc-deeds"><summary>Titles and epithets</summary>
    ${p.titles.length ? html`<p class="small muted">Titles (from each attribute's XP: 25, 150, 600)</p><ul>${p.titles.map((t) => html`<li><b>${t.title}</b> <span class="muted small">${t.attr.toUpperCase()} · ${t.xp} XP</span></li>`)}</ul>` : ""}
    ${p.epithets.length ? html`<p class="small muted">Epithets (earned by what you've done; the newest shows on the card)</p><ul>${p.epithets.map((e) => html`<li><b>${e.name}</b> <span class="muted small">${e.why} · ${e.on}</span></li>`)}</ul>` : ""}
  </details>`;
}

/** A picked image, cropped to the frame (4:5) and shrunk so it fits in device storage. */
export async function portraitFromFile(file, { w = 240, h = 300 } = {}) {
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const s = Math.max(w / bmp.width, h / bmp.height);
  const dw = bmp.width * s, dh = bmp.height * s;
  canvas.getContext("2d").drawImage(bmp, (w - dw) / 2, (h - dh) / 2, dw, dh);
  bmp.close?.();
  return canvas.toDataURL("image/jpeg", 0.85);
}
