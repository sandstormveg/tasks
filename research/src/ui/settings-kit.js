// The shared settings layout (pattern v1, the same in the Guild, Tasks, the Journal and Research):
// foldable sections in one fixed order, skipping any an app doesn't need; one-line labels, with
// longer explanations behind a small (i); consent text (what leaves the device, what AI may read)
// always visible, never behind an (i).
//
// Why folds on one page rather than sub-pages: every app's settings read the same way, a closed
// page is seven short rows, and an old link (#/settings/sync) still works by opening its fold.

import { html, raw } from "./dom.js";

/** The fixed order. "app" is the one app-specific section; the app gives its title. */
export const SETTINGS_ORDER = [
  ["account", "Account & sync"],
  ["appearance", "Appearance"],
  ["characters", "Characters & voice"],
  ["app", ""],
  ["notifications", "Notifications"],
  ["privacy", "Privacy"],
  ["advanced", "Advanced"],
];

/** The page: sections = { key: { title?, sub?, body } }; open = a Set of keys to show open. */
export function settingsPage(sections, open = new Set()) {
  return html`<div class="set-folds">${SETTINGS_ORDER.filter(([k]) => sections[k]).map(([k, t]) => {
    const s = sections[k];
    return html`<details class="set-fold" data-fold="${k}" id="settings-${k}" ${open.has(k) ? "open" : ""}><summary><span class="set-fold-t">${s.title || t}</span>${s.sub ? html`<span class="set-fold-d">${s.sub}</span>` : ""}</summary><div class="set-body" data-fold-body="${k}">${s.body}</div></details>`;
  })}</div>`;
}

/** A small (i) that unfolds a longer explanation in place. */
export const info = (text, label = "More about this") => html`<details class="info-i"><summary aria-label="${label}" title="${label}">i</summary><div class="info-text small">${text}</div></details>`;

/** A one-line switch, with an optional (i). attr: the input's data attribute(s), as markup. */
export const toggle = (attr, checked, label, more) => html`<div class="set-row"><label class="check"><input type="checkbox" ${raw(attr)} ${checked ? "checked" : ""}> <span>${label}</span></label>${more ? info(more) : ""}</div>`;

/** A sub-heading inside a fold, with an optional (i). */
export const subhead = (title, more) => html`<div class="set-sub"><span>${title}</span>${more ? info(more) : ""}</div>`;

/**
 * Remembers which folds are open while the page redraws, and opens the one an address asks for.
 * Returns the Set the page draws from (pass it to settingsPage).
 */
export function foldMemory(el, initial) {
  const open = new Set(initial ? [initial] : []);
  // toggle doesn't bubble, so listen while it travels down.
  el.addEventListener("toggle", (e) => {
    const d = e.target;
    if (!(d instanceof HTMLElement) || !d.matches(".set-fold")) return;
    if (d.open) open.add(d.dataset.fold); else open.delete(d.dataset.fold);
  }, true);
  return open;
}

/** Scroll an opened fold into view (after the first draw). */
export function showFold(el, key) {
  const d = key && el.querySelector(`.set-fold[data-fold="${key}"]`);
  if (d) requestAnimationFrame(() => d.scrollIntoView({ block: "start" }));
}
