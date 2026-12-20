/* Runs on the timesheet calculator. Takes the week the app posts and keeps it in
   the extension's own storage, where payroller.js picks it up, and hands back a
   week Payroller has saved so the app can commit it. Nothing leaves this browser. */
document.documentElement.dataset.sbFiller = "1";
document.documentElement.dataset.sbJibble = "1";

const toPage = (msg) => window.postMessage({ source: "sb-filler", ...msg }, location.origin);

/* With the app open in two tabs both would commit the week, and its km would be
   counted twice. The lock lets one tab claim it. The claim runs out, so a tab that
   closed before answering doesn't lose the week. */
const CLAIM_MS = 20000;
let pageReady = false;
const deliver = () => navigator.locks.request("sb-saved", async () => {
  const { saved } = await chrome.storage.local.get("saved");
  if (!pageReady || !saved || Date.now() - (saved.claimedAt || 0) < CLAIM_MS) return;
  await chrome.storage.local.set({ saved: { ...saved, claimedAt: Date.now() } });
  toPage({ type: "saved", sentAt: saved.sentAt, record: saved.record });
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.saved?.newValue && !changes.saved.newValue.claimedAt) deliver();
});

// The week on its way back from Jibble, and how it is going.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === "jibble") toPage(msg);
  if (msg.type === "answer" || msg.type === "autoStop") toPage(msg);
  // The toolbar button. An app still loading asks for itself once it is ready.
  if (msg.type === "auto") { if (pageReady) toPage({ type: "auto", week: msg.week }); reply(pageReady); }
});

window.addEventListener("message", async (ev) => {
  if (ev.source !== window || ev.origin !== location.origin) return;
  const d = ev.data;
  if (!d || d.source !== "sb-timesheet") return;
  if (d.type === "ready") {
    pageReady = true; deliver();
    const week = await chrome.runtime.sendMessage({ type: "run-ready" }).catch(() => null);
    if (week) toPage({ type: "auto", week });
  }
  if (d.type === "committed") chrome.runtime.sendMessage({ type: "run-committed", text: d.text }).catch(() => {});
  if (d.type === "autoState") chrome.runtime.sendMessage({ type: "run-state", text: d.text, question: d.question }).catch(() => {});
  if (d.type === "autoLook") chrome.runtime.sendMessage({ type: "run-look" }).catch(() => {});
  if (d.type === "autoEnd") chrome.runtime.sendMessage({ type: "run-end", text: d.text }).catch(() => {});
  if (d.type === "committed") {
    const { saved } = await chrome.storage.local.get("saved");
    if (saved?.sentAt === d.sentAt) await chrome.storage.local.remove("saved");
  }
  if (d.type === "jibbleFetch") {
    try { await chrome.runtime.sendMessage({ type: "jibble-start", from: d.from, to: d.to }); }
    catch (e) { toPage({ type: "jibble", state: "failed", text: "The extension was updated. Reload this page, then try again." }); }
  }
  if (d.type !== "week") return;
  let ok = false;
  try {
    await chrome.storage.local.set({ week: d.week });
    ok = d.go ? await chrome.runtime.sendMessage({ type: "run-pay" }) : true;
  } catch (e) { /* the extension was reloaded under this page; the app says so */ }
  toPage({ ok: !!ok });
});
