/* Two jobs. The toolbar button runs the whole week, from Jibble to Payroller. And it
   carries a week from Jibble to the timesheet app: opens Jibble in its own tab,
   lets jibble.js press Export there, then fetches the finished file and hands it to
   the app's tab. The file goes nowhere else and is not kept. */
const FILES = "https://jibble-prod-storage.s3.amazonaws.com/";
const JOB_MS = 12 * 60 * 1000;

const getJob = async () => {
  const { job } = await chrome.storage.session.get("job");
  return job && Date.now() - job.at < JOB_MS ? job : null;
};
const endJob = () => chrome.storage.session.remove("job");
const tell = (job, msg) => chrome.tabs.sendMessage(job.appTab, { type: "jibble", ...msg }).catch(() => {}); // that tab may be gone
const front = (tab) => chrome.tabs.update(tab, { active: true }).catch(() => {});

const start = async (from, to, appTab) => {
  if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to)) return;
  // A second press starts over rather than running two at once.
  const old = await getJob();
  await endJob();
  if (old) await chrome.tabs.remove(old.tab).catch(() => {});
  // In front, because a login may be needed and Chrome slows down a hidden page.
  const tab = await chrome.tabs.create({ url: "about:blank", active: true });
  await chrome.storage.session.set({ job: { from, to, appTab, tab: tab.id, at: Date.now(), steps: [] } });
  await chrome.tabs.update(tab.id, { url: `https://web.jibble.io/timesheets/overview/${from}/week` });
};

// Jibble takes a moment to write the file, and until then the address is an error.
const fetchFile = async (id) => {
  for (let tries = 0; tries < 30; tries++) {
    const res = await fetch(FILES + encodeURIComponent(id), { cache: "no-store", credentials: "omit" }).catch(() => null);
    if (res?.ok) return res.text();
    await new Promise((r) => setTimeout(r, 2000));
    await chrome.storage.session.get("job"); // any Chrome call stops it putting this script to sleep mid-wait
  }
  return null;
};

const finish = async (job, id) => {
  await endJob();
  // Closed before Jibble's page gets to its own download of the same file.
  await chrome.tabs.remove(job.tab).catch(() => {});
  const run = await getRun();
  await front(run?.phase === "app" ? run.payTab : job.appTab);
  const text = await fetchFile(id);
  if (text === null) return tell(job, { state: "failed", text: "Jibble made the export, but the file never arrived. Try again." });
  if (!/EntryType/.test(text.split("\n")[0])) return tell(job, { state: "failed", text: "Jibble sent something that isn't a time entries list." });
  return tell(job, { state: "done", name: `Jibble ${job.from} to ${job.to}.csv`, csv: text });
};

/* ---------- the toolbar button ---------- */
const APP = "https://payroll-app-trid0n1.vercel.app/";
const PAY_RUNS = "https://app.payroller.com.au/business/run/overview";
const getRun = async () => (await chrome.storage.session.get("run")).run || null;
const setRun = (run) => chrome.storage.session.set({ run });
const endRun = () => chrome.storage.session.remove("run");

// The Saturday-to-Friday week that finished last. Fixed once, at the press, and every
// later step is checked against it.
const lastWeek = () => {
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const now = new Date(), back = ((now.getDay() - 5 + 7) % 7) || 7;
  const day = (n) => iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
  return { from: day(back + 6), to: day(back) };
};
const openPayRuns = async (run) => {
  const pay = await chrome.tabs.create({ url: "about:blank", active: true });
  await setRun({ ...run, payTab: pay.id });
  await chrome.tabs.update(pay.id, { url: PAY_RUNS });
};

/* Three phases. "check": Payroller is asked first whether the week is there already.
   "app": Jibble and the timesheet app. "fill": back to Payroller. */
chrome.action.onClicked.addListener(async () => {
  // Already going: show the tab it is up to, never a second one alongside.
  const run = await getRun();
  if (run) {
    const tab = run.phase === "app" ? (await getJob())?.tab || run.appTab : run.payTab;
    if (tab && await chrome.tabs.get(tab).catch(() => null)) return front(tab);
    await endRun();
  }
  await openPayRuns({ ...lastWeek(), phase: "check", steps: [] });
});

const openApp = async (run) => {
  // An app tab that is already open is used, so two copies never save over each other.
  const [open] = await chrome.tabs.query({ url: `${APP}*` });
  // It stays in the background: nobody has to look at it unless it asks something.
  const tab = open || await chrome.tabs.create({ url: "about:blank", active: false });
  const next = { ...run, phase: "app", appTab: tab.id, steps: [] };
  await setRun(next);
  if (!open) return chrome.tabs.update(tab.id, { url: APP });
  // No answer at all is a tab from before the extension was last updated.
  const started = await chrome.tabs.sendMessage(tab.id, { type: "auto", week: weekOf(next) }).catch(() => null);
  if (started === null) return chrome.tabs.reload(tab.id);
  if (started) await setRun({ ...next, steps: ["app"] });
};
const weekOf = (run) => ({ from: run.from, to: run.to, approved: !!run.approved });

const handleRun = async (msg, tab) => {
  const run = await getRun();
  if (!run) return false;
  if (tab.id === run.appTab && run.phase === "app") {
    if (msg.type === "run-ready") {
      if (!run.steps.includes("app")) { await setRun({ ...run, steps: ["app"] }); return weekOf(run); }
      await endRun(); // reloaded part-way, so its half of the run is gone
      return false;
    }
    // A question to answer, or it stopped: now it is worth looking at.
    if (msg.type === "run-look" || msg.type === "run-end") {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      await front(tab.id);
      if (msg.type === "run-end") await endRun();
      return true;
    }
    if (msg.type === "run-pay") {
      const next = { ...run, phase: "fill", steps: [] };
      if (!(await chrome.tabs.get(run.payTab).catch(() => null))) { await openPayRuns(next); return true; }
      await setRun(next);
      await front(run.payTab);
      await chrome.tabs.update(run.payTab, { url: PAY_RUNS }); // loads it afresh
      return true;
    }
  }
  if (tab.id === run.payTab && run.phase !== "app") {
    if (msg.type === "run-mine") return { phase: run.phase, steps: run.steps, ...weekOf(run) };
    if (msg.type === "run-step") {
      if (run.steps.includes(msg.step)) return false;
      await setRun({ ...run, steps: [...run.steps, msg.step] });
      return true;
    }
    if (msg.type === "run-checked" && run.phase === "check") { await openApp({ ...run, approved: !!msg.approved }); return true; }
    if (msg.type === "run-end") { await endRun(); return true; }
  }
  return false;
};

const handle = async (msg, tab) => {
  if (msg.type.startsWith("run-")) return handleRun(msg, tab);
  if (msg.type === "jibble-start") return start(msg.from, msg.to, tab.id);
  const job = await getJob();
  if (!job || job.tab !== tab.id) return null;
  if (msg.type === "jibble-job") return { from: job.from, to: job.to };
  if (msg.type === "jibble-step") {
    if (job.steps.includes(msg.step)) return false;
    await chrome.storage.session.set({ job: { ...job, steps: [...job.steps, msg.step] } });
    return true;
  }
  if (msg.type === "jibble-note") await tell(job, { state: "busy", text: msg.text });
  if (msg.type === "jibble-failed") { await endJob(); await tell(job, { state: "failed", text: `${msg.text[0].toUpperCase()}${msg.text.slice(1)}.` }); await front(job.appTab); }
  if (msg.type === "jibble-exported") await finish(job, msg.id);
  return null;
};
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender.tab).then(reply, () => reply(null));
  return true; // the answer comes later
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const run = await getRun();
  if (run && tabId === (run.phase === "app" ? run.appTab : run.payTab)) await endRun();
  const job = await getJob();
  if (job?.tab !== tabId) return;
  await endJob();
  tell(job, { state: "failed", text: "The Jibble tab was closed before it finished." });
});
