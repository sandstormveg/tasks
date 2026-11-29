// Research settings: where it syncs (research/ in your private tasks data, with
// the token you saved in Tasks), the look, saving from your computer with a
// bookmark button, how Claude can use your library, and Marginalia, the archive's companion.

import { html, raw, on, toast } from "../../ui/dom.js";
import { icon } from "../../ui/icons.js";
import { atlasConfig, loadAtlasIndex } from "../atlas.js";
import { cleanFolder } from "../../data/folder-remote.js";
import { companionSettingsBlock, wireCompanionSettings } from "../../ui/companion.js";
import { stringsBlock, wireStringsBlock } from "../string-settings.js";

// Same steps as the Journal's Settings → Appearance → Text size.
const TEXT_SIZES = [[0.9, "Smaller"], [1, "Default"], [1.1, "Larger"], [1.22, "Largest"]];
const inlineNotesOn = () => { try { return localStorage.getItem("research.board-inline-notes") === "true"; } catch { return false; } };

export async function mount(el, ctx, route, ui) {
  ui.setTitle("Settings");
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
    render();
  }
  function render() {
    const s = ctx.settings();
    const atlas = atlasConfig(ctx);
    const sec = ctx.secrets();
    const st = ctx.sync.status;
    const conf = ctx.sync.configured();
    const where = `${s.github.owner}/${s.github.repo}${s.github.folder ? `/${s.github.folder.replace(/^\/+|\/+$/g, "")}` : ""}`;
    const themes = [["auto", "Automatic"], ["paper", "Paper"], ["ink", "Ink"], ["lantern", "Lantern"], ["terminal", "Terminal"]];
    el.innerHTML = String(html`
      <div class="section-title">Sync</div>
      <div class="card flat">
        ${conf ? html`<div class="notice ${st.state === "error" ? "danger" : "ok"}">${raw(icon(st.state === "error" ? "warn" : "cloud"))}<div class="grow small">
            ${st.state === "error" ? html`<b>Sync problem:</b> ${st.error}` : st.state === "syncing" ? "Syncing…" : html`Saved to <b>${where}</b>${st.lastSync ? html` · last synced ${new Date(st.lastSync).toLocaleString()}` : ""}.`}
            ${sec.githubTokenFrom ? html`<div>Using the token you saved in ${sec.githubTokenFrom}.</div>` : ""}</div>
            <button class="btn small" data-act="sync">Sync now</button></div>`
          : html`<p class="small" style="margin-top:0">Saved on this device only. Add a GitHub token with <b>Contents: Read and write</b> on <b>${s.github.owner}/${s.github.repo}</b> to sync${ctx.host ? html` — or save one in ${ctx.host.name}, and Research will use it` : ""}.</p>
            <label class="field"><span>Fine-grained access token</span><input class="input" type="password" data-secret="githubToken" placeholder="github_pat_…" autocomplete="off"></label>`}
        <details class="layer" style="margin-top:10px"><summary>${raw(icon("info"))}Where it's saved</summary>
          <div class="row wrap"><label class="field grow"><span>Owner</span><input class="input" data-set="github.owner" value="${s.github.owner}" autocomplete="off" autocapitalize="off"></label>
            <label class="field grow"><span>Repository</span><input class="input" data-set="github.repo" value="${s.github.repo}" autocomplete="off" autocapitalize="off"></label></div>
          <label class="field"><span>Folder in the repository</span><input class="input" data-set="github.folder" value="${s.github.folder || ""}" placeholder="none — the whole repository" autocomplete="off" autocapitalize="off"></label>
          <p class="small faint">Research reads and writes only inside that folder, and refuses to sync to a public repository.</p>
        </details>
      </div>

      <div class="section-title">Save from your computer</div>
      <div class="card flat">
        <p class="small" style="margin-top:0">Drag this button to your browser's bookmarks bar. On any page, click it to save that page to your Deposit.</p>
        <p><a class="btn bookmarklet" href="${bookmarklet}" data-bookmarklet draggable="true">${raw(icon("section"))}Save to Research</a></p>
        <p class="small faint">On your phone, use Share → <b>Tasks</b> instead${ctx.host ? "" : " (once Research lives inside Tasks)"}. Or paste a link with <b>Add</b>.</p>
      </div>

      <div class="section-title">Claude</div>
      <div class="card flat small">
        <p style="margin-top:0">Your library is plain files in <b>${where}</b>, so a Claude session with that repository can read it. Ask things like <i>“what have I read about s-risk?”</i>, <i>“find my quotes on moral circle expansion”</i> or <i>“add this article to my research”</i>.</p>
        <p class="faint">The folder's <code>CLAUDE.md</code> tells Claude how: cite your sources, keep your notes apart from its own reading, and never write your words for you — why, expectations, surprises, notes, quotes, drafts and syntheses are yours alone.</p>
        <p class="faint">On your corkboards Claude may pin notes and tie red string (marked as Claude's) — but only you synthesise a connection.</p>
        ${conf ? html`<button class="btn small" data-act="push-template">${raw(icon("upload"))}Update Claude's files in the repository</button>
        <p class="faint" style="margin-bottom:0">Writes this version's <code>CLAUDE.md</code>, skill and query tool into ${where}. Your sources, boards and writing aren't touched.</p>` : ""}
      </div>

      <div class="section-title">Atlas</div>
      <div class="card flat">
        <p class="small" style="margin-top:0">Cards on your boards can be entries from your Atlas (<b>${atlas.owner}/${atlas.repo}</b>). Research reads only the Atlas's small index — and only when it has changed — and an entry's full file when you zoom into its card.</p>
        <p class="small" data-atlas-status>${atlasStatus}</p>
        <button class="btn small" data-act="atlas-refresh">${raw(icon("sync"))}Check for a newer Atlas</button>
        <details class="layer" style="margin-top:10px"><summary>${raw(icon("info"))}If it says your token can't see the Atlas</summary>
          <p class="small">Research uses the same GitHub token as the rest of Tasks. On GitHub: <b>Settings → Developer settings → Fine-grained tokens</b>, open that token, <b>Edit</b>, and add <b>${atlas.repo}</b> under <i>Repository access</i>. Nothing to paste again — the same token just sees one more repository. (A fine-grained token has one set of permissions for all its repositories, so it will also be able to write there; Research itself only ever reads the Atlas.)</p>
          <p class="small">After you add it, the Atlas needs its index: run <code>npm run build</code> in the Atlas repo (or wait for its next build), which writes <code>generated/infodex-index.json</code>.</p>
          <div class="row wrap"><label class="field grow"><span>Owner</span><input class="input" data-atlas-set="owner" value="${atlas.owner}" autocomplete="off" autocapitalize="off"></label>
            <label class="field grow"><span>Repository</span><input class="input" data-atlas-set="repo" value="${atlas.repo}" autocomplete="off" autocapitalize="off"></label>
            <label class="field grow"><span>Branch</span><input class="input" data-atlas-set="branch" value="${atlas.branch}" autocomplete="off" autocapitalize="off"></label></div>
        </details>
      </div>

      <div class="section-title">Infodex</div>
      <div class="card flat">
        <label class="field"><span>Your Infodex's address <span class="faint">(for “Infodex” links on card pages)</span></span><input class="input" data-set-plain="infodexUrl" value="${s.infodexUrl || ""}" placeholder="https://…" inputmode="url" autocomplete="off" autocapitalize="off"></label>
        <p class="small faint" style="margin-bottom:0">Cards are made the Infodex's way from Wikidata. To bring your own Dex cards (with their finish, Insight and questions), export them in the Infodex and choose the file under Card on any board.</p>
      </div>

      <div class="section-title">Companion</div>
      ${companionSettingsBlock("marginalia", ctx)}

      <div class="section-title">Appearance</div>
      <div class="card flat"><div class="chips">${themes.map(([k, label]) => html`<button class="chip ${s.theme === k ? "on" : ""}" data-theme="${k}">${label}</button>`)}</div>
        <span class="label" style="display:block;margin-top:12px">Text size <span class="faint">— the whole app, for reading (the same choices as the Journal)</span></span>
        <div class="chips">${TEXT_SIZES.map(([v, label]) => html`<button class="chip ${Number(s.textScale || 1) === v ? "on" : ""}" data-text-scale="${v}">${label}</button>`)}</div>
        <p class="small faint" style="margin-bottom:0"><b>Aa</b> is on boards, writing and journal entries: select words there for a size or colour. Wider styling is in Settings → Themes.</p></div>

      <div class="section-title">Library</div>
      <div class="card flat">
        <label class="check"><input type="checkbox" data-lib-previews ${s.libraryPreviews !== false ? "checked" : ""}> <span>Show website previews <span class="faint">— the page's picture, icon and a line about it, on cards in the Library and the Deposit</span></span></label>
        <p class="small faint" style="margin-bottom:0">Previews are fetched once by Claude's research tool (<code>previews --library</code>), sending only the link, and saved with each source. Nothing is fetched while you browse.</p></div>

      <div class="section-title">Writing</div>
      <div class="card flat">
        <label class="check"><input type="checkbox" data-write-zen ${s.writeZen ? "checked" : ""}> <span>Open writing in focus mode <span class="faint">— when you start writing a draft or notes, the box takes the whole screen</span></span></label>
        <p class="small faint" style="margin-bottom:0">Any time: the <b>⤢</b> button by a draft or notes. <b>Esc</b> or the button again brings the page back. In the editor, <b>Ctrl+F</b> searches and <b>[[</b> links one of your sources.</p></div>

      <div class="section-title">Corkboard</div>
      <div class="card flat">
        <label class="check"><input type="checkbox" data-inline-notes ${inlineNotesOn() ? "checked" : ""}> <span>Edit notes on the board (no pop-up)</span></label>
        <label class="check"><input type="checkbox" data-cork-autofit ${s.corkAutoFit ? "checked" : ""}> <span>Auto-size pin text <span class="faint">— the words grow and shrink to fill each card, and follow it when you resize</span></span></label>
        <p class="small faint" style="margin-bottom:0">Any pin can choose for itself under <b>Aa › Fit to card</b>: <b>Auto</b> or <b>Fixed</b>. Setting a size there makes it Fixed.</p></div>
      <div class="card flat" style="margin-top:10px">${stringsBlock(s)}</div>`);
    fillVoices?.();
  }
  let fillVoices = null;
  render();
  fillVoices = wireCompanionSettings(el, ctx, "marginalia");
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
  on(el, "change", "[data-cork-autofit]", async (e, f) => { await ctx.saveSettings({ corkAutoFit: f.checked }); toast(f.checked ? "Pin text fits its card" : "Pin text keeps its size"); });
  // Strings: each chip saves as you pick it, and the board picks it up next time it draws.
  wireStringsBlock(el, ctx);
  on(el, "change", "[data-inline-notes]", (e, f) => { try { localStorage.setItem("research.board-inline-notes", String(f.checked)); } catch {} });
  on(el, "click", "[data-text-scale]", async (e, b) => { await ctx.saveSettings({ textScale: Number(b.dataset.textScale) }); render(); });
  on(el, "change", "[data-secret]", async (e, f) => { await ctx.saveSecrets({ githubToken: f.value.trim(), ignoreHostToken: false }); toast("Saved"); render(); ctx.sync.syncNow(); });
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
