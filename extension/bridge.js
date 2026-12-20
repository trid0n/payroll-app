/* Runs on the timesheet calculator. Takes the week the app posts and keeps it in
   the extension's own storage, where payroller.js picks it up, and hands back a
   week Payroller has saved so the app can commit it. Nothing leaves this browser. */
document.documentElement.dataset.sbFiller = "1";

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

window.addEventListener("message", async (ev) => {
  if (ev.source !== window || ev.origin !== location.origin) return;
  const d = ev.data;
  if (!d || d.source !== "sb-timesheet") return;
  if (d.type === "ready") { pageReady = true; deliver(); }
  if (d.type === "committed") {
    const { saved } = await chrome.storage.local.get("saved");
    if (saved?.sentAt === d.sentAt) await chrome.storage.local.remove("saved");
  }
  if (d.type !== "week") return;
  let ok = false;
  try {
    await chrome.storage.local.set({ week: d.week });
    ok = true;
  } catch (e) { /* the extension was reloaded under this page; the app says so */ }
  toPage({ ok });
});
