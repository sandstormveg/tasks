// Work receipts from desktop Joy (Joy Prime): when a message asks for work on a task, desktop Joy stamps
// `receipt` on the ask file (queued -> picked up -> done, or blocked) with the task and the worker.
// Pure: turns a receipt into one plain line for the chat. No AI.

const STATES = { queued: "Queued", "picked up": "Picked up", blocked: "Blocked", done: "Done" };

/** One line for the chat, or "" when the ask has no receipt. */
export function receiptLine(receipt) {
  if (!receipt || typeof receipt !== "object" || !STATES[receipt.state]) return "";
  const parts = [STATES[receipt.state] + (receipt.worker ? ` by ${receipt.worker}` : "")];
  if (receipt.task?.title) parts.push(`“${receipt.task.title}”`);
  if (receipt.state === "blocked" && receipt.next) parts.push(receipt.next);
  return parts.join(" · ");
}

/** True when a fresh copy of the ask carries news the open chat hasn't shown yet. */
export const receiptChanged = (before, after) =>
  JSON.stringify(before?.receipt || null) !== JSON.stringify(after?.receipt || null);
