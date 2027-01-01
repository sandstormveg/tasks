// Research settings, in the shared layout (pattern v1, ui/settings-kit.js): Account & sync (where
// it syncs — research/ in your private tasks data, with the token you saved in Tasks — plus the
// Atlas and the Infodex), Appearance, Characters & voice (Marginalia), Writing & boards, Privacy
// (what leaves this device and who can read it) and Advanced (the bookmark button, Claude's files).

import { html, raw, on, toast } from "../../ui/dom.js";
import { icon } from "../../ui/icons.js";
import { atlasConfig, loadAtlasIndex } from "../atlas.js";
import { cleanFolder } from "../../data/folder-remote.js";
import { companionSettingsBlock, wireCompanionSettings, muteBlock } from "../../ui/companion.js";
import { stringsBlock, wireStringsBlock } from "../string-settings.js";
import { settingsPage, foldMemory, showFold, info, toggle, subhead } from "../../ui/settings-kit.js";
import { MODELS } from "../../ai/assistant.js";

// Same steps as the Journal's Settings › Appearance › Text size.
const TEXT_SIZES = [[0.9, "Smaller"], [1, "Default"], [1.1, "Larger"], [1.22, "Largest"]];
const boardLook = () => { try { return localStorage.getItem("research.board-theme") === "studio" ? "studio" : "cork"; } catch { return "cork"; } };
const inlineNotesOn = () => { try { return localStorage.getItem("research.board-inline-notes") === "true"; } catch { return false; } };
const MOVED = { library: "app", sync: "account", atlas: "account", infodex: "account", companion: "characters", writing: "app", corkboard: "app", boards: "app", claude: "privacy" };

export async function mount(el, ctx, route, ui) {
  ui.setTitle("Settings");
  const first = MOVED[route.params[0]] || route.params[0] || "";
  const open = foldMemory(el, first);
  // The bookmarklet opens this app with the page you're on; it's dragged, never run here.
  const appUrl = `${location.origin}${location.pathname}`;
  const bookmarklet = `javascript:(()=>{window.open(${JSON.stringify(appUrl)}+'?via=bookmarklet&url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title),'_blank')})()`;

  let atlasStatus = "Not checked on this device yet.";
  const describeAtlas = (r) => (r.index ? `${r.index.count} entries · version ${r.index.version || "?"}${r.error ? ` · couldn't check for a newer one: ${r.error}` : ""}` : `Not reachable: ${r.error || "no index yet"}`);
  async function checkAtlas(refresh) {
    atlasStatus = "Checking…";
    const box = el.querySelector("[data-atlas-status]");
    if (box) box.textContent = atlasStatus;
    atlasStatus = describeAtlas(await loadAtlasIndex(ctx, { refresh }));
    const now = el.querySelector("[data-atlas-status]");
    if (now) now.textContent = atlasStatus;
  }
  function render() {
    const s = ctx.settings();
    const atlas = atlasConfig(ctx);
    const sec = ctx.secrets();
    const st = ctx.sync.status;
    const conf = ctx.sync.configured();
    const where = `${s.github.owner}/${s.github.repo}${s.github.folder ? `/${s.github.folder.replace(/^\/+|\/+$/g, "")}` : ""}`;
    const themes = [["auto", "Automatic"], ["paper", "Paper"], ["ink", "Ink"], ["lantern", "Lantern"], ["terminal", "Terminal"]];
    const account = html`
      <div class="card flat">
        ${conf ? html`<div class="notice ${st.state === "error" ? "danger" : "ok"}">${raw(icon(st.state === "error" ? "warn" : "cloud"))}<div class="grow small">
            ${st.state === "error" ? html`<b>Sync problem:</b> ${st.error}` : st.state === "syncing" ? "Syncing…" : html`Saved to <b>${where}</b>${st.lastSync ? html` · last synced ${new Date(st.lastSync).toLocaleString()}` : ""}.`}
            ${sec.githubTokenFrom ? html`<div>Using the token you saved in ${sec.githubTokenFrom}.</div>` : ""}</div>
            <button class="btn small" data-act="sync">Sync now</button></div>`
          : html`<p class="small" style="margin-top:0">Saved on this device only. ${info(html`Add a GitHub token with <b>Contents: Read and write</b> on <b>${s.github.owner}/${s.github.repo}</b> to sync${ctx.host ? html` — or save one in ${ctx.host.name}, and Research will use it` : ""}.`)}</p>
            <label class="field"><span>Fine-grained access token</span><input class="input" type="password" data-secret="githubToken" placeholder="github_pat_…" autocomplete="off"></label>`}
        <details class="layer" style="margin-top:10px"><summary>${raw(icon("info"))}Where it's saved</summary><div>
          <div class="row wrap"><label class="field grow"><span>Owner</span><input class="input" data-set="github.owner" value="${s.github.owner}" autocomplete="off" autocapitalize="off"></label>
            <label class="field grow"><span>Repository</span><input class="input" data-set="github.repo" value="${s.github.repo}" autocomplete="off" autocapitalize="off"></label></div>
          <label class="field"><span>Folder in the repository</span><input class="input" data-set="github.folder" value="${s.github.folder || ""}" placeholder="none — the whole repository" autocomplete="off" autocapitalize="off"></label>
          <p class="small faint" style="margin-bottom:0">Research reads and writes only inside that folder, and refuses to sync to a public repository.</p>
        </div></details>
      </div>
      ${subhead("Atlas", html`Cards on your boards can be entries from your Atlas (<b>${atlas.owner}/${atlas.repo}</b>). Research reads only the Atlas's small index — and only when it has changed — and an entry's full file when you zoom into its card.`)}
      <div class="card flat">
        <p class="small" style="margin-top:0" data-atlas-status>${atlasStatus}</p>
        <button class="btn small" data-act="atlas-refresh">${raw(icon("sync"))}Check for a newer Atlas</button>
        <details class="layer" style="margin-top:10px"><summary>${raw(icon("info"))}If it says your token can't see the Atlas</summary><div>
          <p class="small">Research uses the same GitHub token as the rest of Tasks. On GitHub: <b>Settings → Developer settings → Fine-grained tokens</b>, open that token, <b>Edit</b>, and add <b>${atlas.repo}</b> under <i>Repository access</i>. Nothing to paste again — the same token just sees one more repository. (A fine-grained token has one set of permissions for all its repositories, so it will also be able to write there; Research itself only ever reads the Atlas.)</p>
          <p class="small">After you add it, the Atlas needs its index: run <code>npm run build</code> in the Atlas repo (or wait for its next build), which writes <code>generated/infodex-index.json</code>.</p>
          <div class="row wrap"><label class="field grow"><span>Owner</span><input class="input" data-atlas-set="owner" value="${atlas.owner}" autocomplete="off" autocapitalize="off"></label>
            <label class="field grow"><span>Repository</span><input class="input" data-atlas-set="repo" value="${atlas.repo}" autocomplete="off" autocapitalize="off"></label>
            <label class="field grow"><span>Branch</span><input class="input" data-atlas-set="branch" value="${atlas.branch}" autocomplete="off" autocapitalize="off"></label></div>
        </div></details>
      </div>
      ${subhead("Claude", "Optional. With your own Anthropic key, Develop by talking (on any piece) asks about your writing and arranges your answers into a draft, and Videos can summarise a transcript. What it reads is under Privacy.")}
      <div class="card flat">
        <label class="field"><span>Anthropic API key ${info("From console.anthropic.com → API keys. Stored only on this device (Research keeps its own; the Journal's key isn't shared). Requests go straight from this browser to Anthropic, and you pay for your own usage.")}</span><input class="input" type="password" data-ai-key value="${sec.anthropicKey || ""}" placeholder="sk-ant-…" autocomplete="off"></label>
        <label class="field"><span>Model</span><select class="select" data-ai-model>${Object.entries(MODELS).map(([k, m]) => html`<option value="${k}" ${s.ai?.model === k ? "selected" : ""}>${m.label} — ${m.note}</option>`)}</select></label>
      </div>
      ${subhead("Infodex")}
      <div class="card flat">
        <label class="field"><span>Your Infodex's address ${info("For “Infodex” links on card pages. Cards are made the Infodex's way from Wikidata. To bring your own Dex cards (with their finish, Insight and questions), export them in the Infodex and choose the file under Card on any board.")}</span><input class="input" data-set-plain="infodexUrl" value="${s.infodexUrl || ""}" placeholder="https://…" inputmode="url" autocomplete="off" autocapitalize="off"></label>
      </div>`;
    const appearance = html`<div class="card flat">
        <span class="label">Theme</span><div class="chips">${themes.map(([k, label]) => html`<button class="chip ${s.theme === k ? "on" : ""}" data-theme="${k}">${label}</button>`)}</div>
        <span class="label" style="display:block;margin-top:12px">Text size ${info("The whole app, for reading — the same choices as the Journal. Aa is on boards, writing and journal entries: select words there for a size or colour. Wider styling is in Settings → Themes.")}</span>
        <div class="chips">${TEXT_SIZES.map(([v, label]) => html`<button class="chip ${Number(s.textScale || 1) === v ? "on" : ""}" data-text-scale="${v}">${label}</button>`)}</div></div>`;
    const characters = html`<div class="card flat">${muteBlock(ctx)}</div>${companionSettingsBlock("marginalia", ctx)}`;
    const app = html`
      ${subhead("Library")}
      <div class="card flat">
        ${toggle(`data-lib-previews`, s.libraryPreviews !== false, "Show website previews", "The page's picture, icon and a line about it, on cards in the Library and the Deposit. Fetched once by Claude's research tool (previews --library), sending only the link, and saved with each source. Nothing is fetched while you browse.")}
        ${toggle("data-auto-summarise", s.autoSummarise === true, "Summarise new articles", "Each article link you save on this device asks an agent for a summary, as the Summarise button on its page does. The agent reads the linked page and leaves its summary under Assist. It uses some of your Claude allowance per article. Set it on each device you save from.")}
      </div>
      ${subhead("Writing")}
      <div class="card flat">
        ${toggle("data-write-zen", s.writeZen, "Open writing in focus mode", "When you start writing a draft or notes, the box takes the whole screen. Any time: the ⤢ button by a draft or notes; Esc or the button again brings the page back. In the editor, Ctrl+F searches and [[ links one of your sources.")}
      </div>
      ${subhead("Corkboard")}
      <div class="card flat">
        <label class="field"><span>Board look (this device)</span><select class="select" data-board-look>
          <option value="cork" ${boardLook() === "cork" ? "selected" : ""}>Cork — pinned paper on cork</option>
          <option value="studio" ${boardLook() === "studio" ? "selected" : ""}>Studio — a calm, flat canvas with a dot grid</option>
        </select></label>
        ${toggle(`data-inline-notes`, inlineNotesOn(), "Edit notes on the board (no pop-up)")}
        ${toggle("data-show-game", !!s.showGameBoard, "Show the game board", "The game's own board, “from the world”: the people of Another World and your agents post quests, fixes and what they noticed there. Hidden from Boards until this is on; the game always shows it.")}
        ${toggle("data-cork-digest", s.corkDigest !== false, "Readable when zoomed out", "From far away, pins show a clear title, what they are and a small picture instead of tiny words. Closer, a few lines. Close up, everything.")}
        ${toggle("data-cork-autofit", s.corkAutoFit, "Auto-size pin text", "The words grow and shrink to fill each card, and follow it when you resize. Any pin can choose for itself under Aa › Fit to card: Auto or Fixed. Setting a size there makes it Fixed.")}
      </div>
      <div class="card flat" style="margin-top:10px">${stringsBlock(s)}</div>`;
    const privacy = html`
      ${subhead("What leaves this device")}
      <div class="card flat small leaves">
        <div>• <b>Your library, boards and writing</b>, to ${conf ? html`<b>${where}</b> on GitHub (private)` : "nowhere yet: sync isn't set up, so they stay on this device"}.</div>
        <div>• <b>Claude can read them there</b>: a Claude session with that repository can read your library to answer questions and add sources. Its <code>CLAUDE.md</code> tells it to cite your sources, keep its reading apart from your notes, and never write your words — why, expectations, surprises, notes, quotes, drafts and syntheses are yours alone. On corkboards it may pin notes and tie red string, marked as its own; only you synthesise a connection.</div>
        <div>• <b>What you send to Claude in Develop by talking</b>, to Anthropic with your key${sec.anthropicKey ? "" : html` <span class="faint">(no key yet, so nothing)</span>`}: that piece's title and draft, the titles of its linked sources and why you saved them, an open question you pick up, and your answers. Only your answers become the draft; Claude's questions stay its own.</div>
        <div>• <b>Your voice, when you speak an answer</b>, to the browser's dictation service (Google in Chrome, Apple in Safari); only the text is kept.</div>
        <div>• <b>A pinned link's address</b>, to that link's own site, when Claude's research tool fetches its preview (one plain request: no board text). Private and local addresses are never fetched.</div>
        <div>• <b>Nothing to the Atlas</b>: Research only reads its index, with your token.</div>
        <div>• Nothing else: no analytics, no telemetry.</div>
      </div>`;
    const advanced = html`
      ${subhead("Save from your computer", html`On your phone, use Share → <b>Tasks</b> instead${ctx.host ? "" : " (once Research lives inside Tasks)"}. Or paste a link with <b>Add</b>.`)}
      <div class="card flat">
        <p class="small" style="margin-top:0">Drag this to your bookmarks bar; click it on any page to save that page to your Deposit.</p>
        <p style="margin-bottom:0"><a class="btn bookmarklet" href="${bookmarklet}" data-bookmarklet draggable="true">${raw(icon("section"))}Save to Research</a></p>
      </div>
      ${conf ? html`${subhead("Claude's files", html`Writes this version's <code>CLAUDE.md</code>, skill and query tool into ${where}. Your sources, boards and writing aren't touched.`)}
      <div class="card flat"><button class="btn small" data-act="push-template">${raw(icon("upload"))}Update Claude's files in the repository</button></div>` : ""}`;
    el.innerHTML = String(settingsPage({
      account: { sub: conf ? "Syncing" : "This device only", body: account },
      appearance: { body: appearance },
      characters: { body: characters },
      app: { title: "Library, writing & boards", body: app },
      privacy: { body: privacy },
      advanced: { body: advanced },
    }, open));
    fillVoices?.();
  }
  let fillVoices = null;
  render();
  fillVoices = wireCompanionSettings(el, ctx, "marginalia");
  showFold(el, first);
  checkAtlas(false);
  const off = ctx.sync.on(() => render());
  ui.cleanup(off);

  on(el, "click", "[data-bookmarklet]", (e) => { e.preventDefault(); toast("Drag it to your bookmarks bar, then click it on any page."); });
  on(el, "click", "[data-act=sync]", () => ctx.sync.syncNow());
  on(el, "click", "[data-act=push-template]", async (e, b) => {
    b.disabled = true;
    try { await ctx.sync.pushTemplate(); toast("Claude's files updated"); } catch (err) { toast(`Couldn't update them: ${err.message}`, { error: true }); }
    b.disabled = false;
  });
  on(el, "click", "[data-theme]", async (e, b) => { await ctx.saveSettings({ theme: b.dataset.theme }); render(); });
  on(el, "change", "[data-write-zen]", async (e, f) => { await ctx.saveSettings({ writeZen: f.checked }); toast(f.checked ? "Writing opens in focus mode" : "Writing opens in the page"); });
  on(el, "change", "[data-lib-previews]", async (e, f) => { await ctx.saveSettings({ libraryPreviews: f.checked }); toast(f.checked ? "Cards show website previews" : "Previews hidden"); });
  on(el, "change", "[data-auto-summarise]", async (e, f) => { await ctx.saveSettings({ autoSummarise: f.checked }); toast(f.checked ? "New articles ask for a summary" : "New articles aren't summarised"); });
  on(el, "change", "[data-show-game]", async (e, f) => { await ctx.saveSettings({ showGameBoard: f.checked }); toast(f.checked ? "The game board shows in Boards" : "The game board is hidden"); });
  on(el, "change", "[data-cork-digest]", async (e, f) => { await ctx.saveSettings({ corkDigest: f.checked }); toast(f.checked ? "Pins stay readable when zoomed out" : "Pins just shrink when zoomed out"); });
  on(el, "change", "[data-cork-autofit]", async (e, f) => { await ctx.saveSettings({ corkAutoFit: f.checked }); toast(f.checked ? "Pin text fits its card" : "Pin text keeps its size"); });
  // Strings: each chip saves as you pick it, and the board picks it up next time it draws.
  wireStringsBlock(el, ctx);
  on(el, "change", "[data-board-look]", (e, f) => { try { localStorage.setItem("research.board-theme", f.value === "studio" ? "studio" : "cork"); } catch {} toast(f.value === "studio" ? "Boards use the Studio look" : "Boards use the Cork look"); });
  on(el, "change", "[data-inline-notes]", (e, f) => { try { localStorage.setItem("research.board-inline-notes", String(f.checked)); } catch {} });
  on(el, "click", "[data-text-scale]", async (e, b) => { await ctx.saveSettings({ textScale: Number(b.dataset.textScale) }); render(); });
  on(el, "change", "[data-secret]", async (e, f) => { await ctx.saveSecrets({ githubToken: f.value.trim(), ignoreHostToken: false }); toast("Saved"); render(); ctx.sync.syncNow(); });
  on(el, "change", "[data-ai-key]", async (e, f) => { await ctx.saveSecrets({ anthropicKey: f.value.trim() }); toast(f.value.trim() ? "Key saved on this device" : "Key removed"); render(); });
  on(el, "change", "[data-ai-model]", async (e, f) => { await ctx.saveSettings({ ai: { model: f.value } }); toast("Saved"); });
  on(el, "click", "[data-act=atlas-refresh]", () => checkAtlas(true));
  on(el, "change", "[data-atlas-set]", async (e, f) => { await ctx.saveSettings({ atlas: { ...atlasConfig(ctx), [f.dataset.atlasSet]: f.value.trim() } }); await ctx.store.deleteKv("atlas-index"); toast("Saved"); checkAtlas(true); });
  on(el, "change", "[data-set-plain]", async (e, f) => { await ctx.saveSettings({ [f.dataset.setPlain]: f.value.trim() }); toast("Saved"); });
  on(el, "change", "[data-set]", async (e, f) => {
    const [a, b] = f.dataset.set.split(".");
    if (b === "folder") { try { cleanFolder(f.value); } catch (err) { return toast(err.message, { error: true }); } }
    await ctx.saveSettings({ [a]: { [b]: f.value.trim() } });
    toast("Saved");
  });
}
