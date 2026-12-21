import { html } from "../ui/dom.js";
import { joyChatPanel, mountJoyChat } from "../ui/joychat.js";

const key = "adventurer.reception.live-url";
let mode = "guild";
let draft = "";
let deskOpen = true;

export function privateJoyUrl(value) {
  try {
    const url = new URL(String(value).trim());
    const host = url.hostname;
    const ip = /^100\.(\d+)\.\d+\.\d+$/.exec(host);
    const privateHost = (host.endsWith(".ts.net") && host.split(".").length >= 4)
      || (ip && Number(ip[1]) >= 64 && Number(ip[1]) <= 127);
    if (!privateHost || !["http:", "https:"].includes(url.protocol)
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return "";
    return url.origin + "/";
  } catch {
    return "";
  }
}

function savedUrl() {
  try { return privateJoyUrl(localStorage.getItem(key)); }
  catch { return ""; }
}

export function mount(el, ctx, _route, ui) {
  const name = ctx.settings().relayName || "Joy";
  el.innerHTML = String(html`
    <section class="panel" aria-labelledby="reception-title">
      <div class="reception-heading">
        <h2 id="reception-title">Reception</h2>
        <button type="button" class="btn small" data-toggle-desk aria-controls="reception-desk" aria-expanded="true">Hide Desk</button>
      </div>
      <div id="reception-desk" class="reception-scene" data-joy-scene data-state="idle" aria-hidden="true">
        <div class="reception-figure">
          <img class="reception-full" src="icons/joy/desk/guild.webp" width="159" height="484" alt="">
        </div>
      </div>
      <p class="muted">Talk to ${name} from the Guild or open your private desktop chat.</p>
      <div role="group" aria-label="Conversation route">
        <button type="button" class="btn" data-route="guild">Guild · Async</button>
        <button type="button" class="btn" data-route="live">Live · Desktop</button>
      </div>
      <section data-guild>
        <p class="small muted">Messages are queued privately. Desktop Joy answers when it can pick them up.</p>
        ${joyChatPanel(name, !!ctx.token().token, { reception: true })}
      </section>
      <section data-live hidden>
        <p class="small muted">Opens Joy’s separate phone chat. Your PC and Joy must be running and this device must be on your Tailscale network. No Guild draft is forwarded.</p>
        <form data-live-form>
          <label class="field"><span>Private phone-chat address</span>
            <input class="input" name="address" type="url" placeholder="http://my-pc.example.ts.net/" autocomplete="off" autocapitalize="off" spellcheck="false">
          </label>
          <p class="small muted">Copy this from Joy Studio → Settings → Away from home.</p>
          <button type="submit" class="btn small">Save address</button>
          <button type="button" class="btn small" data-forget>Forget address</button>
        </form>
        <p class="small muted" role="status" data-live-status></p>
        <a class="btn primary" data-open target="_blank" rel="noopener noreferrer" hidden>Open private Joy chat ↗</a>
      </section>
    </section>`);
  const q = (s) => el.querySelector(s);
  const form = q("[data-live-form]");
  const field = form.elements.address;
  const status = q("[data-live-status]");
  const open = q("[data-open]");
  let address = savedUrl();
  field.value = address;
  const updateAddress = () => {
    open.hidden = !address;
    q("[data-forget]").hidden = !address;
    if (address) open.href = address;
    else open.removeAttribute("href");
    status.textContent = address ? "Address saved on this device. Connection is checked when you open it." : "No desktop address saved.";
  };
  const updateMode = () => {
    q("[data-guild]").hidden = mode !== "guild";
    q("[data-live]").hidden = mode !== "live";
    for (const button of el.querySelectorAll("[data-route]")) {
      const on = button.dataset.route === mode;
      button.setAttribute("aria-pressed", String(on));
      button.classList.toggle("primary", on);
    }
  };
  const fire = (route) => { mode = route; updateMode(); };
  for (const button of el.querySelectorAll("[data-route]")) button.addEventListener("click", () => fire(button.dataset.route));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const candidate = privateJoyUrl(field.value);
    if (!candidate) { status.textContent = "Paste the private Tailscale address from Joy Studio, with http:// or https://."; return; }
    try { localStorage.setItem(key, candidate); }
    catch { status.textContent = "Couldn’t save the address on this device."; return; }
    address = field.value = candidate;
    updateAddress();
  });
  q("[data-forget]").addEventListener("click", () => {
    try { localStorage.removeItem(key); }
    catch { status.textContent = "Couldn’t forget the saved address on this device."; return; }
    address = field.value = "";
    updateAddress();
  });
  const chatField = q("[data-send] textarea");
  if (chatField) {
    chatField.value = draft;
    chatField.addEventListener("input", () => { draft = chatField.value; });
  }
  const scene = q("[data-joy-scene]");
  const toggle = q("[data-toggle-desk]");
  const updateDesk = () => {
    scene.hidden = !deskOpen;
    toggle.setAttribute("aria-expanded", String(deskOpen));
    toggle.textContent = deskOpen ? "Hide Desk" : "Show Desk";
  };
  toggle.addEventListener("click", () => { deskOpen = !deskOpen; updateDesk(); });
  updateDesk();
  let restingState = "idle", returnTimer = null, active = true;
  const onState = (state) => {
    if (!active) return;
    if (state === "answered") {
      clearTimeout(returnTimer);
      scene.dataset.state = state;
      returnTimer = setTimeout(() => {
        returnTimer = null;
        scene.dataset.state = restingState;
      }, 2400);
    } else {
      restingState = state;
      if (!returnTimer) scene.dataset.state = state;
    }
  };
  const clean = mountJoyChat(q("[data-joychat]"), ctx, { reception: true, onState });
  ui.cleanup(() => {
    active = false;
    clearTimeout(returnTimer);
    clean?.();
  });
  updateAddress();
  updateMode();
}
