// Talk to Joy: the chat sits inside her counter on the board (no pop-up). Each message is saved as an ask in the private
// tasks-data repo (guild-log/asks/); desktop Joy on om answers it, usually within a minute or two
// while she's running. No AI runs in the app: it only writes the message and reads the answer.
import { html, escapeHtml, errorToast } from "./dom.js";
import { QuestRemote, joyAskId } from "../data/github.js";
import { visibleItems } from "../core/joyinbox.js";
import { receiptLine, receiptChanged } from "../core/joyreceipt.js";

const POLL_MS = 15000;

const STATUS = { approved: "Approved: Joy starts it when her desktop is free", started: "Started", denied: "Denied" };

function suggestions(items) {
  if (!items.length) return "";
  return `<h4 class="jc-sub">Joy's suggestions</h4>` + items.map((i) => `<div class="jc-sug" data-sug="${escapeHtml(i.id)}">
    <b>${escapeHtml(i.task || "")}</b><div>${escapeHtml(i.text)}</div>
    <div class="jc-sug-foot"><small class="muted">${escapeHtml(i.author || "")}</small>${i.status === "pending"
      ? `<span><button class="btn small" data-decide="denied">Deny</button> <button class="btn small primary" data-decide="approved">Approve</button></span>`
      : `<small class="muted">${escapeHtml(STATUS[i.status] || i.status)}</small>`}</div></div>`).join("");
}

export function receptionReceipt(ask) {
  if (ask.status === "answered") return "Answered";
  if (ask.status === "closed") return "Closed";
  return receiptLine(ask.receipt) || (ask.acked ? "Picked up" : "Queued");
}

function bubbles(asks, name, reception) {
  const label = (a) => reception ? receptionReceipt(a) : receiptLine(a.receipt);
  if (!asks.length) return `<p class="small muted">No messages yet. Say hello.</p>`;
  return asks.map((a) => `<div class="jc-me">${escapeHtml(a.text)}</div>` +
    (label(a) ? `<div class="jc-receipt small muted">${escapeHtml(label(a))}</div>` : "") +
    (a.status === "answered"
    ? `<div class="jc-joy"><b>${escapeHtml(name)}:</b> ${escapeHtml(a.answer || "")}</div>`
    : `<div class="jc-joy jc-wait"><b>${escapeHtml(name)}:</b> …</div>`)).join("");
}

const waitLine = (name) => `${name} is thinking (she answers from the om PC).`;
const idleLine = (name) => `${name} is at the counter.`;

// Kept between board redraws (switching filters redraws the board), so it doesn't refetch every time.
let memo = null;
const pendingReception = new Map();
const MEMO_MS = 60000;

/** The chat that sits inside Joy's counter: suggestions, the last few messages and a box to write in. */
export function joyChatPanel(name, hasToken) {
  if (!hasToken) return html`<div class="jc-inline"><p class="small muted">Add a GitHub token in Settings to talk to ${name} here.</p></div>`;
  return html`<div class="jc-inline" data-joychat>
    <div class="jc-inbox" data-inbox></div>
    <div class="jc-log" data-log aria-live="polite"></div>
    <p class="small muted jc-status" data-status>Fetching your messages…</p>
    <form class="jc-form" data-send><textarea name="text" rows="1" maxlength="2000" placeholder="Message ${name}…" aria-label="Message ${name}"></textarea>
      <button class="btn small" type="submit">Send</button></form>
  </div>`;
}

/** Wire up a panel from joyChatPanel. Polls for answers only while a message is waiting and the panel is on screen. */
export function mountJoyChat(root, ctx, { reception = false, onState = () => {} } = {}) {
  if (!root) return;
  const { token } = ctx.token();
  if (!token) return;
  const s = ctx.settings();
  const name = s.relayName || "Joy";
  const remote = new QuestRemote({ token, owner: s.owner, repo: s.repo, folder: s.folder });
  const pendingKey = s.owner + "/" + s.repo;
  let asks = memo?.asks || [];
  let inbox = memo?.inbox || [];
  let timer = 0;
  let misses = 0;   // a phone drops the odd request; only say so after two in a row
  const log = root.querySelector("[data-log]");
  const status = root.querySelector("[data-status]");
  const box = root.querySelector("[data-inbox]");
  const portrait = root.closest(".relay, .joy-desk")?.querySelector(".portrait");
  const remember = () => { memo = { asks, inbox, at: Date.now() }; };
  const draw = () => { log.innerHTML = bubbles(asks, name, reception); log.scrollTop = log.scrollHeight; };
  const drawInbox = () => { box.innerHTML = suggestions(visibleItems(inbox)); };
  const talk = (text) => {   // her portrait's mouth moves for roughly as long as the answer takes to read
    if (!portrait) return;
    portrait.classList.add("talking");
    setTimeout(() => portrait.classList.remove("talking"), Math.min(4000, Math.max(900, text.length * 40)));
  };
  const open = (a) => !["answered", "closed"].includes(a.status);
  const waiting = () => asks.some(open);
  const pose = () => {
    const pending = asks.filter(open);
    return pending.some((a) => a.acked || a.receipt?.state === "picked up") ? "picked-up" : pending.length ? "queued" : "idle";
  };
  const say = () => { onState(pose()); status.textContent = reception && pendingReception.has(pendingKey) ? "Send not confirmed. Keep the same message and press Check send." : waiting() ? (reception ? "Waiting for a Guild reply." : waitLine(name)) : idleLine(name); };
  const schedule = () => { clearTimeout(timer); if (root.isConnected && waiting()) timer = setTimeout(poll, POLL_MS); };
  async function poll() {
    if (!root.isConnected) return;
    try {
      let answered = false;
      for (const [i, a] of asks.entries()) {
        if (!open(a)) continue;
        const got = await remote.readJoyAsk(`${a.id}.json`);
        if (got?.status === "answered") { asks[i] = got; draw(); talk(got.answer || ""); answered = true; }
        else if (got && (receiptChanged(a, got) || a.status !== got.status || Boolean(a.acked) !== Boolean(got.acked))) { asks[i] = got; draw(); }
      }
      remember();
      say();
      if (answered) onState("answered");
      misses = 0;
    } catch (err) {
      misses += 1;
      if (misses > 1) status.textContent = `Couldn't check for answers (${err.message}). Trying again.`;
      clearTimeout(timer);
      if (root.isConnected) timer = setTimeout(poll, misses > 1 ? POLL_MS : 4000);
      return;
    }
    schedule();
  }

  const fresh = memo && Date.now() - memo.at < MEMO_MS;
  if (fresh) { draw(); drawInbox(); say(); schedule(); }
  else {
    // Joy's suggestions: approve or deny here; desktop Joy's Studio shows the same list.
    (async () => {
      try {
        const names = (await remote.listJoyInbox()).slice(-30);
        inbox = (await Promise.all(names.map((n) => remote.readJoyInbox(n)))).filter(Boolean).map((x) => x.item);
        drawInbox(); remember();
      } catch (err) { box.innerHTML = `<p class="small muted">Couldn't load ${escapeHtml(name)}'s suggestions: ${escapeHtml(err.message)}</p>`; }
    })();
    (async () => {
      try {
        const names = (await remote.listJoyAsks()).slice(-8);
        const loaded = (await Promise.all(names.map((n) => remote.readJoyAsk(n)))).filter(Boolean);
        const byId = new Map(loaded.map((a) => [a.id, a]));
        for (const a of asks) if (!byId.has(a.id)) byId.set(a.id, a);
        asks = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
        draw(); say(); remember(); schedule();
      } catch (err) { status.textContent = `Couldn't load messages: ${err.message}`; }
    })();
  }

  box.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-decide]");
    if (!b) return;
    const id = b.closest("[data-sug]").dataset.sug;
    for (const x of b.parentElement.querySelectorAll("button")) x.disabled = true;
    try {
      await remote.checkPrivate();
      const saved = await remote.decideJoyInbox(`${id}.json`, b.dataset.decide);
      if (saved) inbox = inbox.map((i) => (i.id === id ? saved : i));
      remember();
    } catch (err) { errorToast(err, "Couldn't save that"); }
    drawInbox();
  });
  const form = root.querySelector("[data-send]");
  const sendButton = form.querySelector("button");
  if (reception && pendingReception.has(pendingKey)) sendButton.textContent = "Check send";
  form.elements.text.addEventListener("keydown", (e) => {   // Enter sends; Shift+Enter for a new line
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const field = form.elements.text;
    const text = field.value.trim();
    if (!text) return;
    const btn = sendButton;
    if (btn.disabled) return;
    let pending = reception ? pendingReception.get(pendingKey) : null;
    if (pending && pending.text !== text) {
      status.textContent = "Check the previous send first. Its text has been restored.";
      field.value = pending.text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    btn.disabled = true;
    if (reception) status.textContent = pending ? "Checking that message…" : "Saving to the Guild inbox…";
    try {
      await remote.checkPrivate();
      let sent;
      if (pending) sent = await remote.readJoyAsk(joyAskId(pending.at) + ".json");
      if (sent && sent.text !== text) {
        pendingReception.delete(pendingKey);
        throw new Error("A different message used that timestamp. Press Send to try again.");
      }
      if (!sent) {
        if (reception && !pending) {
          pending = { text, at: new Date() };
          pendingReception.set(pendingKey, pending);
        }
        sent = await remote.newJoyAsk(text, pending?.at);
      }
      if (reception) pendingReception.delete(pendingKey);
      if (!asks.some((a) => a.id === sent.id)) asks.push(sent);
      if (field.value.trim() === text) {
        field.value = "";
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      draw(); remember();
      onState(sent.status === "answered" ? "answered" : pose());
      status.textContent = reception ? (sent.status === "answered" ? "Answered." : "Queued. Joy will reply here.") : "Sent. " + name + " usually answers within a minute or two while her desktop is on.";
      schedule();
    } catch (err) {
      if (reception) status.textContent = pendingReception.has(pendingKey)
        ? "Send not confirmed. Check send will look for this exact message first."
        : "Couldn’t send: " + err.message + ". Your draft is still here.";
      else errorToast(err, "Couldn't send");
    } finally {
      btn.disabled = false;
      if (reception) btn.textContent = pendingReception.has(pendingKey) ? "Check send" : "Send";
    }
  });
  return () => clearTimeout(timer);
}
