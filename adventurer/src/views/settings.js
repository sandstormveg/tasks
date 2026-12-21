// Settings, in foldable sections (settings pattern v1): Account & sync, Appearance,
// Characters & voice, Stats profile, Notifications, Privacy and Advanced. Which
// sections are open is remembered on this device. Every setting keeps its name and
// stored key; only the layout and grouping changed.

import { html, toast, errorToast, confirmSheet } from "../ui/dom.js";
import { DESK_MODES, deskMode } from "../core/joydesk.js";
import { workoutStatus } from "../ui/health.js";
import { AGE_BANDS } from "../core/norms.js";
import { primerEntries, sortPrimer } from "../core/primer.js";
import { speak, voices, bestVoice, hasClips } from "../ui/voice.js";
import { PACKS } from "../core/voicepack.js";
import { coachVoice } from "../ui/coach.js";
import { canAutoCheckin, requestAlways } from "../data/checkin.js";
import { CARD_STYLES, cardStyle } from "../core/permit.js";
import { portraitFromFile } from "../ui/guildcard.js";
import { permitPortrait, usesSharedPortrait, receivePermitPortrait, sharePermitPortrait, stopPermitPortraitSync, removeSharedPermitPortrait } from "../data/permit-portrait.js";
import { canSignIn, startSignIn, awaitSignIn, cancelSignIn, checkUpdate, installUpdate } from "../data/shell.js";

const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString();
};

// A short (i) beside a label: the story in a tooltip, and the same words for screen readers.
const tip = (text) => html`<span class="hint" title="${text}">ⓘ</span><span class="sr-only">${text}</span>`;

// The seven sections, in the fixed order; Account & sync opens first time.
const SECTION_KEY = "adventurer:settings-open";
const sectionOpen = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(SECTION_KEY) || "null");
    return v && typeof v === "object" ? { ...v } : {};
  } catch { return {}; }
})();
if (sectionOpen.account === undefined) sectionOpen.account = true; // first visit: Account & sync is open
const rememberSections = () => {
  try { localStorage.setItem(SECTION_KEY, JSON.stringify(sectionOpen)); } catch {}
};

const coachOpts = (f) => ({ coachVoice: !!f.coachVoice, coachName: (f.coachName || "Sergeant Brass").trim().slice(0, 24) || "Sergeant Brass", coachVoiceName: f.coachVoiceName || "", coachVoicePack: f.coachVoicePack ?? "", coachVolume: Number(f.coachVolume), coachRate: Number(f.coachRate), coachPitch: Number(f.coachPitch), deviceFallback: !!f.deviceFallback });
const voiceOpts = (f) => ({ voicePack: f.voicePack ?? "", deviceFallback: !!f.deviceFallback, voiceName: f.voiceName || "", voiceVolume: Number(f.voiceVolume), voiceRate: Number(f.voiceRate), voicePitch: Number(f.voicePitch) });

function primerSection(store) {
  const entries = sortPrimer(primerEntries(store.primer?.text));
  if (!entries.length) return html`<p class="muted">Nothing shared with the Primer yet.</p>`;
  return html`<div class="primer-list">${entries.map((e) => html`<div class="primer-line">
    <div class="primer-themes">${e.themes.map((t) => html`<span class="primer-theme">${t}</span>`)}</div>
    <div class="muted small">Shared ${when(e.toggledAt) || "date unknown"}${e.untoggledAt ? ` · ${when(e.untoggledAt) ? `Switched off ${when(e.untoggledAt)}` : "Retired"}` : ""}</div>
    ${e.untoggledAt ? "" : html`<button type="button" class="btn small" data-primer-off="${e.id}">Switch off</button>`}
  </div>`)}</div>`;
}

// The device's English voices, filled in once the browser has listed them (Chrome lists them late).
function fillVoices(sel, chosen, kind) {
  if (!sel) return;
  const best = bestVoice(kind);
  sel.replaceChildren(new Option(best ? `Best on this device (${best})` : "Best on this device", ""), ...voices().map((v) => new Option(`${v.name} · ${v.lang}`, v.name, false, v.name === chosen)));
}

/**
 * One Voice dropdown per character: Off, the Piper voices for that character, then
 * this device's voice. The hidden inputs keep the old names/keys (voice/voicePack,
 * coachVoice/coachVoicePack) so nothing else in the app has to change.
 */
function voicePicker(who, s, note) {
  const on = who === "joy" ? !!s.voice : !!s.coachVoice;
  const pack = (who === "joy" ? s.voicePack : s.coachVoicePack) ?? "";
  return html`<div class="voice-row">
    <label class="field grow"><span>Voice ${tip(note)}</span>
      <select class="input" data-voice-select="${who}" aria-label="${PACKS[who].name}'s voice">
        <option value="off" ${!on ? "selected" : ""}>Off</option>
        ${PACKS[who].voices.map((v) => html`<option value="${who}:${v.id}" ${on && pack === v.id ? "selected" : ""}>${v.label}</option>`)}
        <option value="device" ${on && !pack ? "selected" : ""}>This device's voice</option>
      </select>
    </label>
    <button type="button" class="btn small" data-voice-test="${who}">▶ Test</button>
    ${who === "joy"
      ? html`<input type="hidden" name="voice" value="${on ? "1" : ""}"><input type="hidden" name="voicePack" value="${pack}">`
      : html`<input type="hidden" name="coachVoice" value="${on ? "1" : ""}"><input type="hidden" name="coachVoicePack" value="${pack}">`}
  </div>`;
}

export async function mount(el, ctx, route, ui) {
  let pending = null; // the device code while sign-in waits
  let update = null; // the shell's update check, fetched once
  const signIn = async () => {
    let code;
    try { code = await startSignIn(); } catch (err) { return toast(err.message || "Couldn't reach GitHub.", { error: true }); }
    pending = code;
    draw();
    navigator.clipboard?.writeText(code.userCode).catch(() => {});
    const res = await awaitSignIn(code).catch(() => ({ error: "failed" }));
    pending = null;
    if (res?.token) {
      ctx.store.setSecrets({ githubToken: res.token });
      toast("Signed in with GitHub.");
      draw();
      ctx.syncNow();
    } else {
      if (res?.error !== "cancelled") toast(res?.error === "denied" ? "Sign-in was declined on GitHub." : "Sign-in timed out. Try again.", { error: true });
      draw();
    }
  };
  const signInBlock = () => !canSignIn() ? "" : pending
    ? html`<div class="signin"><p>On GitHub, enter this code and approve <b>Adventurer</b>:</p>
      <p class="signin-code"><b>${pending.userCode}</b> <button type="button" class="btn small" data-a="signin-copy" data-code="${pending.userCode}">Copy</button></p>
      <p class="hint">GitHub opened in your browser; the code is copied. Come back here once you've approved it. <button type="button" class="btn small" data-a="signin-cancel">Cancel</button></p></div>`
    : html`<div class="signin"><button type="button" class="btn" data-a="signin">Sign in with GitHub</button>
      <p class="hint">No token to paste: you approve a short code on github.com instead.</p></div>`;
  const versionBlock = () => !update ? "" : update.available
    ? html`<p>App version ${update.currentName || update.current}. <b>Version ${update.latestName || update.latest} is ready.</b> ${update.notes || ""}</p><button type="button" class="btn" data-a="update" data-url="${update.url}">Update the app</button>`
    : html`<p class="small muted">App version ${update.currentName || update.current}${update.error ? " (couldn't check for updates)" : ", up to date"}.</p>`;
  const runUpdate = async (url) => {
    try {
      const r = await installUpdate(url);
      if (r?.needsPermission) toast("Allow Adventurer to install updates, then tap Update again.", { timeout: 8000 });
    } catch (err) { toast(err.message || "Couldn't download the update.", { error: true }); }
  };
  const section = (id, title, body) => html`<details class="settings-section" data-section="${id}" ${sectionOpen[id] ? "open" : ""}>
    <summary>${title}</summary>
    <div class="settings-body">${body}</div>
  </details>`;
  const draw = () => {
    // Keep the sections as the user left them before replacing the markup.
    el.querySelectorAll("details.settings-section[data-section]").forEach((d) => { sectionOpen[d.dataset.section] = d.open; });
    const s = ctx.settings();
    const tok = ctx.token();
    const prof = ctx.store.profile();
    const st = ctx.store.status;
    const repoLabel = s.owner && s.repo ? `${s.owner}/${s.repo}` : "";
    const repoLine = repoLabel ? `your private repo ${repoLabel}` : "your private GitHub repo";
    el.innerHTML = String(html`<h2 class="view-title">⚙ Settings</h2>
    <form class="form settings" data-f>
      ${section("account", "Account & sync", html`
        <p class="small muted">${tok.from === "own" ? "Using your own token on this device." : tok.from ? `Using ${tok.from}'s token.` : "No token yet — the board stays on this device until you add one."}</p>
        <label class="field"><span>GitHub token ${tip(`Fine-grained token with contents read/write on ${s.owner}/${s.repo}.`)}</span>
          <input class="input" type="password" name="token" autocomplete="off" placeholder="${tok.from && tok.from !== "own" ? `Leave empty to keep using ${tok.from}'s` : "github_pat_…"}"></label>
        ${signInBlock()}
        ${tok.from === "own" ? html`<button type="button" class="btn small" data-a="forget">Forget my token</button>` : ""}
        <div class="grid2">
          <label class="field"><span>Private repo</span><input class="input" name="repo" value="${s.owner}/${s.repo}"></label>
          <label class="field"><span>Folder ${tip("Adventurer only writes inside this folder, and refuses a public repo.")}</span><input class="input" name="folder" value="${s.folder}"></label>
        </div>
        <label class="check"><input type="checkbox" name="autoSync" ${s.autoSync ? "checked" : ""}> Sync automatically ${tip(`Sends quests, stats, skills and trophies to ${repoLine}.`)}</label>
        <p class="small muted">${st.error ? `Last problem: ${st.error}` : st.lastSync ? `Last synced ${new Date(st.lastSync).toLocaleString()}` : "Not synced yet."}</p>
        <div class="row"><button type="button" class="btn" data-a="sync">Sync now</button></div>
        <div data-version>${versionBlock()}</div>`)}
      ${section("appearance", "Appearance", html`
        <p class="small muted">Changes how Joy looks in Reception, not the chat model or how messages are sent.</p>
        <label class="field"><span>Theme ${tip("Guild Hall: parchment notices pinned to a walnut board, wax seals and lantern light, to match MindPrimer.")}</span>
          <select class="input" name="theme"><option value="" ${s.theme !== "hall" ? "selected" : ""}>Terminal (default)</option><option value="hall" ${s.theme === "hall" ? "selected" : ""}>Guild Hall</option></select></label>`)}
      ${section("characters", "Characters & voice", html`
        <label class="check"><input type="checkbox" name="muteAll" ${s.muteAll ? "checked" : ""}> Mute all characters ${tip("Silences Joy and Sergeant Brass everywhere, whatever their voices are set to.")}</label>
        <div class="character">
          <label class="check"><input type="checkbox" name="relay" ${s.relay ? "checked" : ""}> Show at the counter ${tip("Joy greets you at the Board and cheers when you accept or turn in a quest; tap her portrait to hush her.")}</label>
          <div class="grid2">
            <label class="field"><span>Name</span><input class="input" name="relayName" value="${s.relayName}" maxlength="24"></label>
            <label class="field"><span>Joy's desk ${tip("When desktop Joy runs on this PC, she can step off the desktop and stand at the Guild's reception desk instead.")}</span><select class="input" name="joyDesk">${Object.entries(DESK_MODES).map(([k, v]) => html`<option value="${k}" ${deskMode(s.joyDesk) === k ? "selected" : ""}>${v}</option>`)}</select></label>
            <label class="field"><span>Chattiness</span><select class="input" name="chattiness">${["quiet", "normal", "chatty"].map((c) => html`<option ${s.chattiness === c ? "selected" : ""}>${c}</option>`)}</select></label>
          </div>
          ${voicePicker("joy", s, "The named voices are recorded with Piper, a free offline voice engine, and play from this site; speed and pitch apply to them too. With \"Device voice for lines without a Piper clip\" off (Advanced), a sentence they don't cover is skipped rather than said in another voice. Device voices: on Windows the \"Online (Natural)\" voices (Aria, Jenny) sound the most human; on iPhone, download an \"Enhanced\" voice in Settings › Accessibility › Spoken Content.")}
          <details class="adjust"><summary>Adjust</summary>
            <div class="grid2">
              <label class="field"><span>Device voice</span><select class="input" name="voiceName" data-voices><option value="">Best on this device</option></select></label>
              <label class="field"><span>Volume</span><input class="input" type="range" name="voiceVolume" min="0" max="1" step="0.05" value="${s.voiceVolume ?? 1}"></label>
              <label class="field"><span>Speed</span><input class="input" type="range" name="voiceRate" min="0.6" max="1.6" step="0.05" value="${s.voiceRate ?? 1}"></label>
              <label class="field"><span>Pitch</span><input class="input" type="range" name="voicePitch" min="0.5" max="2" step="0.05" value="${s.voicePitch ?? 1.1}"></label>
            </div>
          </details>
        </div>
        <div class="character">
          <label class="field"><span>Name</span><input class="input" name="coachName" value="${s.coachName}" maxlength="24"></label>
          ${voicePicker("brass", s, "Rep counts and the like play as a chain of short clips. Anything the clips don't cover uses the device voice only if \"Device voice for lines without a Piper clip\" is on (Advanced). For that he picks a male voice, British if your device has one (on Windows, \"Ryan\" or \"Thomas Online (Natural)\"). Phones that only name voices by language get the UK one, pitched down.")}
          <details class="adjust"><summary>Adjust</summary>
            <div class="grid2">
              <label class="field"><span>Device voice</span><select class="input" name="coachVoiceName" data-coach-voices><option value="">Best on this device</option></select></label>
              <label class="field"><span>Volume</span><input class="input" type="range" name="coachVolume" min="0" max="1" step="0.05" value="${s.coachVolume ?? 1}"></label>
              <label class="field"><span>Speed</span><input class="input" type="range" name="coachRate" min="0.6" max="1.6" step="0.05" value="${s.coachRate ?? 1}"></label>
              <label class="field"><span>Pitch</span><input class="input" type="range" name="coachPitch" min="0.6" max="1.5" step="0.05" value="${s.coachPitch ?? 1}"></label>
            </div>
          </details>
        </div>`)}
      ${section("stats", "Stats profile", html`
        <div class="grid2">
          <label class="field"><span>Compare with ${tip("Only used to pick the right population table. Synced to your private repo.")}</span><select class="input" name="sex"><option value="male" ${prof.sex !== "female" ? "selected" : ""}>men</option><option value="female" ${prof.sex === "female" ? "selected" : ""}>women</option></select></label>
          <label class="field"><span>Age band</span><select class="input" name="ageBand"><option value="">—</option>${AGE_BANDS.map((b) => html`<option ${prof.ageBand === b ? "selected" : ""}>${b}</option>`)}</select></label>
        </div>`)}
      ${section("notifications", "Notifications", html`
        <label class="check"><input type="checkbox" name="trainingReminders" ${s.trainingReminders !== false ? "checked" : ""}> Training reminders ${tip("Brass pings at 18:00 if today's set is still waiting.")}</label>
        ${canAutoCheckin() ? html`<label class="check"><input type="checkbox" name="autoCheckin" ${s.autoCheckin ? "checked" : ""}> Automatic check-ins ${tip('The phone notices when you reach a quest place, even with the app closed, and the Guild credits it next time it opens (needs location "Allow all the time"; only the quest places are kept, never where you are).')}</label>` : ""}
        <label class="check"><input type="checkbox" name="journalNudge" ${s.journalNudge !== false ? "checked" : ""}> Journal nudge ${tip("Quicksilver pings between 21:00 and 23:00 if you haven't written today (Android app; it only sees whether an entry exists).")}</label>
        ${ctx.store.lastWorkout ? html`<p class="small muted">Last watch workout seen: ${ctx.store.lastWorkout.name}, ${new Date(ctx.store.lastWorkout.start).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}.</p>` : html`<p class="small muted">No watch workout seen yet. Once your watch's workouts reach Health Connect, the newest shows here.</p>`}
        ${workoutStatus(ctx.store.lastImport)}`)}
      ${section("privacy", "Privacy", html`
        <h3 class="settings-sub">What the Primer sees</h3>
        <p class="small">Themes the journal exports for Another World when you toggle a note. Only themes, never text. Switching one off keeps the line in the feed, marked retired.</p>
        ${primerSection(ctx.store)}
        <ul class="privacy-list">
          <li><b>Quests and stats:</b> to ${repoLine}${s.folder ? html` (in <code>${s.folder}/</code>)` : ""}.</li>
          <li><b>Photo proof:</b> to ${repoLine} only.</li>
          <li><b>Tasks:</b> accepted quests and completed task ticks go to the task list in ${repoLine}.</li>
          <li><b>Steps:</b> daily totals go to <code>steps.json</code> in ${repoLine}; never a route.</li>
          <li><b>Journal themes:</b> only the themes you share, to <code>primer/themes.jsonl</code> in ${repoLine}; never the text.</li>
          <li><b>Scouting:</b> one Wikipedia request with your position blurred to about a kilometre; Wikipedia never sees where you are.</li>
          <li><b>Check-ins:</b> only the distance from a quest place is saved, never where you stood.</li>
          <li><b>Camera:</b> frames are counted on this device and never uploaded.</li>
          <li><b>Guild card and voice:</b> your name and device voice stay on this device. Your portrait does too, unless you choose Share portrait.</li>
        </ul>`)}
      ${section("advanced", "Advanced", html`
        <label class="check"><input type="checkbox" name="deviceFallback" ${s.deviceFallback ? "checked" : ""}> Device voice for lines without a Piper clip ${tip("Joy and the coach use the device voice for sentences the clips don't cover. With this off, those sentences are skipped rather than said in another voice.")}</label>
        <h3 class="settings-sub">Guild card</h3>
        <div class="grid2">
          <label class="field"><span>Name on your card</span><input class="input" name="cardName" value="${s.cardName || ""}" maxlength="40" autocomplete="off" placeholder="Enter your name"></label>
          <label class="field"><span>Card style</span><select class="input" name="cardStyle">${CARD_STYLES.map((c) => html`<option value="${c.id}" ${cardStyle(s.cardStyle) === c.id ? "selected" : ""}>${c.label}</option>`)}</select></label>
        </div>
        <label class="field"><span>Portrait ${tip("Optional; otherwise a sigil from your initials. Your local picture is never uploaded automatically.")}</span><input class="input" type="file" accept="image/*" data-portrait></label>
        ${ctx.store.portrait ? html`<div class="row"><img src="${ctx.store.portrait}" alt="Portrait stored on this device" width="48" height="60" style="object-fit:cover;border-radius:4px"><button type="button" class="btn small" data-a="portrait-clear">Remove local picture</button></div>` : ""}`)}
      <p class="small muted">${usesSharedPortrait(ctx) ? "Using the shared portrait on this device when available." : "Portrait is local on this device."} Sharing stores a resized image in the private sync repository, whose history can retain old copies.</p>
      <div class="row">
        ${ctx.store.portrait ? html`<button type="button" class="btn small" data-a="portrait-share">Share this device’s portrait</button>` : ""}
        <button type="button" class="btn small" data-a="portrait-use">Use shared portrait</button>
        ${usesSharedPortrait(ctx) ? html`<button type="button" class="btn small" data-a="portrait-stop">Use only local portrait</button>
          <button type="button" class="btn small" data-a="portrait-unshare">Remove shared portrait</button>` : ""}
      </div>
      ${usesSharedPortrait(ctx) && permitPortrait(ctx) !== ctx.store.portrait && permitPortrait(ctx) ? html`<p class="small"><img src="${permitPortrait(ctx)}" alt="Shared permit portrait" width="48" height="60" style="object-fit:cover;border-radius:4px"> Shared preview</p>` : ""}
      <div class="row"><button class="btn primary" type="submit">Save</button></div>
    </form>`);
    fillVoices(el.querySelector("[data-voices]"), s.voiceName);
    fillVoices(el.querySelector("[data-coach-voices]"), s.coachVoiceName, "male");
  };
  draw();
  checkUpdate().then((u) => { if (u && el.isConnected) { update = u; draw(); } });
  if ("speechSynthesis" in window) { const refill = () => { fillVoices(el.querySelector("[data-voices]"), ctx.settings().voiceName); fillVoices(el.querySelector("[data-coach-voices]"), ctx.settings().coachVoiceName, "male"); }; speechSynthesis.addEventListener("voiceschanged", refill); ui.cleanup(() => speechSynthesis.removeEventListener("voiceschanged", refill)); }
  ui.onStore((c) => { if (["sync", "sync-end", "sync-error", "primer"].includes(c.op)) draw(); });

  // Open/closed sections are remembered on this device (toggle doesn't bubble, so capture).
  el.addEventListener("toggle", (e) => {
    const d = e.target.closest?.("details.settings-section[data-section]");
    if (!d) return;
    sectionOpen[d.dataset.section] = d.open;
    rememberSections();
  }, true);

  el.addEventListener("click", async (e) => {
    if (e.target.closest("[data-allow-workouts]")) { const ok = await ctx.allowWorkouts(); return toast(ok ? "Workouts allowed. Checking the last 7 days." : "Workouts still aren't allowed in Health Connect.", { error: !ok }); }
    const off = e.target.closest("[data-primer-off]")?.dataset.primerOff;
    if (off) {
      const yes = await confirmSheet("Switch this line off? Another World will stop receiving these themes. The line stays in the feed, marked retired.", { title: "Switch off Primer line", confirm: "Switch off" });
      if (!yes) return;
      try { await ctx.switchOffPrimer(off); toast("Switched off."); }
      catch (err) { toast(err?.message || "Couldn't switch it off.", { error: true }); }
      return;
    }
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "sync") { await ctx.syncNow(); toast(ctx.store.status.error ? ctx.store.status.error : "Synced.", { error: !!ctx.store.status.error }); }
    const form = () => Object.fromEntries(new FormData(el.querySelector("form")));
    const line = (who) => PACKS[who].preview[Math.floor(Math.random() * PACKS[who].preview.length)];
    // ▶ beside a character's Voice dropdown: hear the voice currently chosen there.
    const testWho = e.target.closest("[data-voice-test]")?.dataset.voiceTest;
    if (testWho) {
      const chosen = el.querySelector(`[data-voice-select="${testWho}"]`)?.value || "off";
      if (chosen === "off") return toast("Pick a voice to test.");
      const device = chosen === "device";
      const text = device ? "Testing, one two three." : line(testWho);
      if (!device && !hasClips(chosen, text)) toast("That voice isn't on this device yet; the device voice will say it.");
      const opts = testWho === "brass" ? coachVoice(coachOpts(form())) : voiceOpts(form());
      speak(text, device ? opts : { ...opts, pack: chosen });
      return;
    }
    if (a === "voice-test") speak(line("joy"), voiceOpts(form()));
    if (a === "coach-test") speak(line("brass"), coachVoice(coachOpts(form())));
    const pv = e.target.closest("[data-preview]")?.dataset.preview;
    if (pv) {
      const [who] = pv.split(":"), text = line(who);
      if (!hasClips(pv, text)) toast("That voice isn't on this device yet; the device voice will say it.");
      speak(text, who === "brass" ? { ...coachVoice(coachOpts(form())), pack: pv } : { ...voiceOpts(form()), pack: pv });
    }
    if (["portrait-share", "portrait-use", "portrait-stop", "portrait-unshare"].includes(a)) {
      if (a === "portrait-stop") { stopPermitPortraitSync(ctx); toast("Using only the local portrait."); return draw(); }
      if (a === "portrait-share" && !await confirmSheet("Share this device’s portrait?", {
        confirm: "Share", detail: "This replaces the shared portrait in the private sync repository. People with repository access can see it. Git history can retain older copies.",
      })) return;
      if (a === "portrait-unshare" && !await confirmSheet("Remove the shared portrait?", {
        confirm: "Remove shared portrait", detail: "This removes the shared copy from the current version. It does not erase Git history or other devices’ local pictures.",
      })) return;
      const btn = e.target.closest("[data-a]");
      if (btn) btn.disabled = true;
      try {
        if (a === "portrait-share") { await sharePermitPortrait(ctx, ctx.store.portrait); toast("Shared privately. On your other device, select Use shared portrait."); }
        if (a === "portrait-use") toast(await receivePermitPortrait(ctx, { enable: true }) ? "Using the shared portrait." : "No shared portrait yet. Share it from the device that has it.");
        if (a === "portrait-unshare") { await removeSharedPermitPortrait(ctx); toast("Shared portrait removed from the current version."); }
      } catch (err) { errorToast(err, "Couldn’t update the permit portrait"); }
      finally { if (btn) btn.disabled = false; }
      return draw();
    }
    if (a === "portrait-clear") { ctx.store.setPortrait(""); toast("Picture removed."); return draw(); }
    if (a === "signin") return signIn();
    if (a === "signin-cancel") { cancelSignIn(); return; }
    if (a === "signin-copy") { navigator.clipboard?.writeText(e.target.dataset.code).then(() => toast("Code copied."), () => {}); return; }
    if (a === "update") return runUpdate(e.target.dataset.url);
    if (a === "forget" && await confirmSheet("Forget the token saved on this device?", { confirm: "Forget" })) { ctx.store.setSecrets({ githubToken: "" }); ctx.forgetNoticesAuth(); draw(); }
  });
  // Keep the old keys in step with the one Voice dropdown (Off / a Piper voice / device).
  el.addEventListener("change", async (e) => {
    const sel = e.target.closest("[data-voice-select]");
    if (sel) {
      const who = sel.dataset.voiceSelect;
      const f = el.querySelector("form");
      const nameOn = who === "joy" ? "voice" : "coachVoice";
      const namePack = who === "joy" ? "voicePack" : "coachVoicePack";
      const on = sel.value !== "off";
      f.elements[nameOn].value = on ? "1" : "";
      if (on) f.elements[namePack].value = sel.value === "device" ? "" : sel.value.split(":")[1];
      return;
    }
    const file = e.target.closest("[data-portrait]")?.files?.[0];
    if (!file) return;
    try { ctx.store.setPortrait(await portraitFromFile(file)); toast("Picture set on this device."); draw(); }
    catch { toast("Couldn't read that picture.", { error: true }); }
  });
  el.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    let autoCheckin = !!f.autoCheckin;
    if (autoCheckin && !ctx.settings().autoCheckin) {
      const st = await requestAlways();
      if (!st?.background) { autoCheckin = false; toast('Automatic check-ins need location set to "Allow all the time" for Adventurer.', { error: true, timeout: 8000 }); }
    }
    const [owner, repo] = String(f.repo || "").split("/").map((x) => x.trim());
    if (!owner || !repo) return toast("Repo should look like owner/name.", { error: true });
    ctx.store.setSettings({ owner, repo, folder: (f.folder || "quests").trim().replace(/^\/+|\/+$/g, "") || "quests",
      relay: !!f.relay, relayName: (f.relayName || "Joy").trim().slice(0, 24) || "Joy", chattiness: f.chattiness, joyDesk: deskMode(f.joyDesk), voice: !!f.voice, ...voiceOpts(f), ...coachOpts(f), autoSync: !!f.autoSync, trainingReminders: !!f.trainingReminders, theme: f.theme === "hall" ? "hall" : "", cardName: String(f.cardName || "").trim().slice(0, 40), cardStyle: cardStyle(f.cardStyle), journalNudge: !!f.journalNudge, autoCheckin, muteAll: !!f.muteAll });
    if (f.token?.trim()) ctx.store.setSecrets({ githubToken: f.token.trim() });
    const prof = ctx.store.profile();
    if (prof.sex !== f.sex || (prof.ageBand || "") !== f.ageBand) ctx.store.setStats({ profile: { sex: f.sex, ageBand: f.ageBand || undefined } });
    toast("Saved.");
    draw();
    ctx.syncNow();
  });
}
