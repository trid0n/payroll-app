/* Runs on the timesheet calculator. Takes the week the app posts and keeps it in
   the extension's own storage, where payroller.js picks it up. Nothing leaves
   this browser. */
document.documentElement.dataset.sbFiller = "1";

window.addEventListener("message", async (ev) => {
  if (ev.source !== window || ev.origin !== location.origin) return;
  const d = ev.data;
  if (!d || d.source !== "sb-timesheet" || d.type !== "week") return;
  let ok = false;
  try {
    await chrome.storage.local.set({ week: d.week });
    ok = true;
  } catch (e) { /* the extension was reloaded under this page; the app says so */ }
  window.postMessage({ source: "sb-filler", ok }, location.origin);
});
