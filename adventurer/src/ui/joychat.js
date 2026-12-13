// Talk to Joy: tap her counter on the board. Each message is saved as an ask in the private
// tasks-data repo (guild-log/asks/); desktop Joy on om answers it, usually within a minute or two
// while she's running. No AI runs in the app: it only writes the message and reads the answer.
import { sheet, raw, escapeHtml, errorToast } from "./dom.js";
import { QuestRemote } from "../data/github.js";

const FACE = (n) => `icons/joy/${n}.webp`;
const TALK = ["talk", "talk-wide", "calm", "talk", "oh", "calm"];
const POLL_MS = 15000;

function bubbles(asks, name) {
  if (!asks.length) return `<p class="small muted">No messages yet. Say hello.</p>`;
  return asks.map((a) => `<div class="jc-me">${escapeHtml(a.text)}</div>` + (a.status === "answered"
    ? `<div class="jc-joy"><b>${escapeHtml(name)}:</b> ${escapeHtml(a.answer || "")}</div>`
    : `<div class="jc-joy jc-wait"><b>${escapeHtml(name)}:</b> …</div>`)).join("");
}

export async function openJoyChat(ctx) {
  const { token } = ctx.token();
  if (!token) return errorToast(new Error("Add a GitHub token in Settings first, so your messages can reach Joy."));
  const s = ctx.settings();
  const name = s.relayName || "Joy";
  const remote = new QuestRemote({ token, owner: s.owner, repo: s.repo, folder: s.folder });
  let asks = [];
  let timer = 0;

  return sheet({
    title: `Talk to ${name}`,
    body: raw(`<div class="jc-head"><img class="jc-face" data-face src="${FACE("calm")}" alt="${escapeHtml(name)}" width="96" height="96">
      <p class="small muted" data-status>Fetching your messages…</p></div>
      <div class="jc-log" data-log aria-live="polite"></div>`),
    foot: raw(`<form class="jc-form" data-send><textarea name="text" rows="2" maxlength="2000" placeholder="Message ${escapeHtml(name)}…" autofocus></textarea>
      <button class="btn" type="submit">Send</button></form>`),
    setup(d) {
      const img = d.querySelector("[data-face]");
      const log = d.querySelector("[data-log]");
      const status = d.querySelector("[data-status]");
      const face = (n) => { img.src = FACE(n); };
      const draw = () => { log.innerHTML = bubbles(asks, name); log.scrollTop = log.scrollHeight; };
      const talk = (text) => {   // mouth moves for roughly as long as the answer takes to read
        let i = 0;
        const steps = Math.min(16, Math.max(4, Math.round(text.length / 25)));
        const t = setInterval(() => { face(TALK[i++ % TALK.length]); if (i > steps) { clearInterval(t); face("calm"); } }, 220);
      };
      const waiting = () => asks.some((a) => a.status !== "answered");
      const schedule = () => { clearTimeout(timer); if (d.isConnected && waiting()) timer = setTimeout(poll, POLL_MS); };
      async function poll() {
        if (!d.isConnected) return;
        try {
          for (const [i, a] of asks.entries()) {
            if (a.status === "answered") continue;
            const got = await remote.readJoyAsk(`${a.id}.json`);
            if (got?.status === "answered") { asks[i] = got; draw(); talk(got.answer || ""); }
          }
          status.textContent = waiting() ? `${name} is thinking (she answers from the om PC).` : `${name} is at the counter.`;
          if (waiting()) face("smile-closed");
        } catch (err) { status.textContent = `Couldn't check for answers: ${err.message}`; }
        schedule();
      }
      (async () => {
        try {
          const names = (await remote.listJoyAsks()).slice(-8);
          asks = (await Promise.all(names.map((n) => remote.readJoyAsk(n)))).filter(Boolean);
          draw();
          status.textContent = waiting() ? `${name} is thinking (she answers from the om PC).` : `${name} is at the counter.`;
          schedule();
        } catch (err) { status.textContent = `Couldn't load messages: ${err.message}`; }
      })();
      d.querySelector("[data-send]").addEventListener("submit", async (e) => {
        e.preventDefault();
        const box = e.target.elements.text;
        const text = box.value.trim();
        if (!text) return;
        const btn = e.target.querySelector("button");
        btn.disabled = true;
        try {
          await remote.checkPrivate();
          face("oh");
          asks.push(await remote.newJoyAsk(text));
          box.value = "";
          draw();
          status.textContent = `Sent. ${name} usually answers within a minute or two while her desktop is on.`;
          setTimeout(() => face("smile-closed"), 900);
          schedule();
        } catch (err) { errorToast(err, "Couldn't send"); face("calm"); }
        btn.disabled = false;
      });
      d.addEventListener("close", () => clearTimeout(timer));
    },
  });
}
