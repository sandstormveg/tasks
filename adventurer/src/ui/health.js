// Today's steps from the native shell's Health Connect plugin, for Train only.
// The permission prompt is asked at most once per page load, when Train opens.
// On the plain web health() is null and this returns null, so nothing changes.

import { health, readDelta } from "../data/health.js";
import { STEPS_PER_VIT } from "../core/steps.js";
import { html } from "./dom.js";

let asked = false;

/** {available, granted, steps, meters} for local midnight until now, or null without the plugin. */
export async function healthToday(now = new Date()) {
  const plugin = health();
  if (!plugin) return null;
  let st = null;
  try {
    st = await plugin.status();
  } catch {
    return { available: false, granted: false, steps: 0, meters: null };
  }
  // Ask again when workouts aren't allowed either: without them a watch workout can't count.
  if ((!st?.granted || (st?.available && !st?.exercise)) && !asked) {
    asked = true;
    try { await plugin.requestPermissions(); } catch {}
    try { st = await plugin.status(); } catch {}
  }
  if (!st?.available) return { available: false, granted: false, steps: 0, meters: null };
  if (!st.granted) return { available: true, granted: false, steps: 0, meters: null };
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  try {
    const d = await readDelta(plugin, start.toISOString(), now.toISOString());
    return { available: true, granted: true, steps: d.steps, meters: d.meters, readAt: now.toISOString() };
  } catch {
    return { available: true, granted: true, error: true };
  }
}

/** Daily totals and activity imports are separate. Web only shows the shared daily total. */
export function healthCard(h, { native = !!h, reading = false, synced } = {}) {
  if (!native) {
    const steps = Number.isFinite(synced) ? synced.toLocaleString("en-AU") + " steps" : "No total synced yet";
    return html`<section class="health-card"><h3>Today’s steps</h3>
      <p>${steps} <span class="muted small">· last synced total</span></p>
      <p class="muted small">This browser can’t read Health Connect. Open Train in the Android app to check today’s steps and import watch workouts.</p>
    </section>`;
  }
  const km = h?.meters == null ? "" : " · " + (h.meters / 1000).toFixed(1) + " km";
  const readAt = h?.readAt ? new Date(h.readAt).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "";
  return html`<section class="health-card"><h3>Today’s steps</h3>
    ${h?.available && h.granted && !h.error ? html`<p>${h.steps.toLocaleString("en-AU")} steps${km} · +${Math.floor(h.steps / STEPS_PER_VIT)} VIT</p>
      <p class="small muted">Health Connect · read at ${readAt}. Your watch can have a newer total.</p>`
      : h?.error ? html`<p role="status">Couldn’t read the latest step total. Try Refresh.</p>`
      : h ? html`<p class="small muted">Allow step access for Adventurer and check that your watch app shares steps to Health Connect.</p>
        <button type="button" class="btn small" data-hc-open>Open Health Connect</button>`
      : html`<p role="status">Checking Health Connect…</p>`}
    <p class="small muted">Runs and walks import automatically when Health Connect has a workout at least 10 minutes long with steps in it. The daily total is separate.</p>
    <button type="button" class="btn small" data-refresh-health ${reading ? "disabled" : ""}>${reading ? "Reading steps…" : "Refresh steps and workouts"}</button>
  </section>`;
}

export function openHealthSettings() {
  try { health()?.openSettings(); } catch {}
}

/**
 * One line on what the last workout import did, for Train and Settings. When workouts
 * aren't allowed in Health Connect it says so, with a button (data-allow-workouts).
 */
export function workoutStatus(r) {
  if (!r || !health()) return "";
  if (r.note === "no-exercise-permission") {
    return html`<p class="notice small">Workouts can't count yet: allow workouts in Health Connect for Adventurer. <button type="button" class="btn small" data-allow-workouts>Allow workouts</button></p>`;
  }
  const when = new Date(r.at).toLocaleString("en-AU", { weekday: "short", hour: "numeric", minute: "2-digit" });
  if (r.note) return html`<p class="small muted">Last workout check (${when}): ${r.note}</p>`;
  const seen = r.seen ? `${r.seen} workout${r.seen === 1 ? "" : "s"} in the last 7 days (${(r.types || []).join(", ")})` : "no workouts in Health Connect for the last 7 days";
  const skipped = (r.skipped || []).length ? ` Skipped: ${r.skipped.join("; ")}.` : "";
  return html`<p class="small muted">Last workout check (${when}): ${seen}; ${r.logged} newly logged.${skipped}</p>`;
}
