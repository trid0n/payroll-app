/* Runs on the timesheet calculator. Takes the week the app posts and keeps it in
   the extension's own storage, where payroller.js picks it up, and hands back a
   week Payroller has saved so the app can commit it. Nothing leaves this browser. */
(() => {
// In a frame it only works inside the extension's own unseen page (live.js), never on
// some other site that has put the app in a frame.
const HOME = `chrome-extension://${chrome.runtime.id}`;
if (window !== window.top && location.ancestorOrigins[0] !== HOME) return;
document.documentElement.dataset.sbFiller = "1";
document.documentElement.dataset.sbJibble = "1";
if (window === window.top) document.documentElement.dataset.sbRun = "1"; // the run screen, not wanted in the unseen page
document.documentElement.dataset.sbVersion = chrome.runtime.getManifest().version;

const toPage = (msg) => window.postMessage({ source: "sb-filler", ...msg }, location.origin);

// With the app open twice both would commit the week, and its km would be counted twice.
// background.js gives it to whichever asks first.
let pageReady = false;
const deliver = async () => {
  const saved = pageReady && await chrome.runtime.sendMessage({ type: "app-claim" }).catch(() => null);
  if (saved) toPage({ type: "saved", sentAt: saved.sentAt, record: saved.record });
};
chrome.storage.onChanged.addListener((changes) => {
  if (changes.saved?.newValue && !changes.saved.newValue.claimedAt) deliver();
});

// The week on its way back from Jibble, and how it is going.
const take = (msg, reply) => {
  if (["jibble", "answer", "autoStop", "refresh", "showRun"].includes(msg.type)) toPage(msg);
  if (msg.type === "holding") reply(document.documentElement.dataset.sbHolds === "1");
  // The toolbar button. An app still loading asks for itself once it is ready.
  if (msg.type === "auto") { if (pageReady) toPage({ type: "auto", week: msg.week }); reply(pageReady); }
};
chrome.runtime.onMessage.addListener((msg, sender, reply) => take(msg, reply));
window.addEventListener("message", (ev) => {
  if (window !== window.top && ev.source === window.parent && ev.origin === HOME && ev.data?.source === "sb-hidden") take(ev.data.msg, () => {});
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
  // The run screen on this PC: how it is going, a press or an answer.
  if (d.type === "pageRun") toPage({ type: "pageRun", id: d.id, got: await chrome.runtime.sendMessage(d.show ? { type: "page-show" } : { type: "page-run", m: d.m }).catch(() => null) });
  if (d.type === "autoState") chrome.runtime.sendMessage({ type: "run-state", text: d.text, question: d.question }).catch(() => {});
  if (d.type === "autoLook") chrome.runtime.sendMessage({ type: "run-look" }).catch(() => {});
  if (d.type === "autoEnd") chrome.runtime.sendMessage({ type: "run-end", text: d.text, chosen: d.chosen }).catch(() => {});
  if (d.type === "committed") {
    const { saved } = await chrome.storage.local.get("saved");
    if (saved?.sentAt === d.sentAt) await chrome.storage.local.remove("saved");
    // Last, as it closes the unseen page.
    chrome.runtime.sendMessage({ type: "run-committed", text: d.text }).catch(() => {});
  }
  if (d.type === "commitFailed") chrome.runtime.sendMessage({ type: "run-commit-failed", text: d.text }).catch(() => {});
  if (d.type === "jibbleFetch") {
    try { await chrome.runtime.sendMessage({ type: "jibble-start", from: d.from, to: d.to }); }
    catch (e) { toPage({ type: "jibble", state: "failed", text: "The extension was updated. Reload this page, then try again." }); }
  }
  // For the setup guide: a web page may not open these itself.
  if (d.type === "openChrome") toPage({ type: "openedChrome", ok: !!(await chrome.runtime.sendMessage({ type: "open-chrome", page: d.page }).catch(() => false)) });
  if (d.type === "officialLook") toPage({ type: "official", ok: !!(await chrome.runtime.sendMessage({ type: "official-look" }).catch(() => false)) });
  if (d.type !== "week") return;
  let ok = false;
  try {
    await chrome.storage.local.set({ week: d.week });
    ok = d.go ? await chrome.runtime.sendMessage({ type: "run-pay" }) : true;
  } catch (e) { /* the extension was reloaded under this page; the app says so */ }
  toPage({ ok: !!ok });
});
})();
