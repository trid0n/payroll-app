importScripts("remote.js", "official.js");

/* Three jobs. The toolbar button runs the whole week, from Jibble to Payroller. And it
   carries a week from Jibble to the timesheet app: opens Jibble in its own tab,
   lets jibble.js press Export there, then fetches the finished file and hands it to
   the app's tab. The file goes nowhere else and is not kept. Last, a paired phone can
   press the button from away, see how it goes and answer its questions. */
const FILES = "https://jibble-prod-storage.s3.amazonaws.com/";
const JOB_MS = 12 * 60 * 1000;

const getJob = async () => {
  const { job } = await chrome.storage.session.get("job");
  return job && (job.early || Date.now() - job.at < JOB_MS) ? job : null;
};
// One change at a time, as the early fetch and the app asking for it can cross.
let jobTurn = Promise.resolve();
const withJob = (fn) => (jobTurn = jobTurn.catch(() => {}).then(async () => fn(await getJob())));
const patchJob = (id, patch) => withJob((job) => job?.id === id && chrome.storage.session.set({ job: { ...job, ...patch } }));
const endJob = () => chrome.storage.session.remove("job");
const HIDDEN = "hidden"; // stands in for a tab's id when the app is in the unseen page
const toApp = (tab, msg) => (tab === HIDDEN ? toLive({ type: "app-msg", msg }) : chrome.tabs.sendMessage(tab, msg).catch(() => null)); // that tab may be gone
const tell = (job, msg) => toApp(job.appTab, { type: "jibble", ...msg });
const front = async (tab) => { if (tab !== HIDDEN) await chrome.tabs.update(tab, { active: true }).catch(() => {}); };
// Kept until the run ends, for a run that has to move from the unseen page to a tab.
const handOver = async (job, csv) => {
  if (job.appTab === HIDDEN) await chrome.storage.session.set({ csv });
  return tell(job, fileFor(job, csv));
};

const start = async (from, to, appTab) => {
  if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to)) return;
  if (await useEarly(from, to, appTab)) return;
  if (await getRun()) await report({ steps: { jibble: { s: "now", t: "Getting the week…" } } });
  // A second press starts over rather than running two at once.
  const old = await getJob();
  await endJob();
  if (old?.tab) await chrome.tabs.remove(old.tab).catch(() => {});
  // In front, because a login may be needed and Chrome slows down a hidden page.
  const pay = await chrome.tabs.get((await getRun())?.payTab || -1).catch(() => null);
  await openJibble({ from, to, appTab }, { active: true, ...(pay ? { windowId: pay.windowId } : {}) });
  if ((await getRun())?.page) await withJob((job) => job && chrome.storage.session.set({ job: { ...job, front: true } }));
};
const openJibble = async (job, where) => {
  const tab = await chrome.tabs.create({ url: "about:blank", ...where });
  await chrome.storage.session.set({ job: { ...job, id: Date.now(), tab: tab.id, at: Date.now(), steps: [] } });
  await keepTab(tab.id);
  await chrome.tabs.update(tab.id, { url: `https://web.jibble.io/timesheets/overview/${job.from}/week` });
};

/* A run gets its week from Jibble straight away, behind Payroller, so it is ready by the
   time somebody has signed in and answered. Only a head start: if it fails nothing is said,
   and the app's own request then does it the usual way, in front. */
const fetchEarly = async (run) => {
  if (await getJob()) return;
  const pay = await chrome.tabs.get((await getRun()).payTab);
  await openJibble({ from: run.from, to: run.to, early: true }, { active: false, windowId: pay.windowId });
};
const dropEarly = () => withJob(async (job) => {
  if (!job?.early) return;
  await endJob();
  if (job.tab) await chrome.tabs.remove(job.tab).catch(() => {});
});
const fileFor = (job, csv) => ({ state: "done", name: `Jibble ${job.from} to ${job.to}.csv`, csv });
// The app wants the week: hand over the early one, or let it finish as an ordinary one.
const useEarly = (from, to, appTab) => withJob(async (job) => {
  if (!job?.early || job.from !== from || job.to !== to) return false;
  if (job.csv) {
    await endJob();
    // The app asks as it is clearing the last week away; an answer before that is lost.
    setTimeout(() => handOver({ ...job, appTab }, job.csv), 500);
    return true;
  }
  await chrome.storage.session.set({ job: { ...job, early: false, appTab, at: Date.now() } });
  // Left behind the app if it was started there, unless it is taking too long to be working out of sight.
  if (job.tab) { if ((await getRun())?.page) setTimeout(() => patchJob(job.id, { front: true }), 20000); else await front(job.tab); }
  if (job.note) tell({ appTab }, { state: "busy", text: job.note });
  return true;
});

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

const finishEarly = async (job, id) => {
  await patchJob(job.id, { tab: null });
  await chrome.tabs.remove(job.tab).catch(() => {});
  const csv = await fetchFile(id);
  const good = csv !== null && /EntryType/.test(csv.split("\n")[0]);
  await withJob(async (now) => {
    if (now?.id !== job.id) return; // the run was stopped meanwhile
    await report({ steps: { jibble: good ? { s: "done", t: "Hours and notes are in" } : { s: "wait", t: "" } } });
    if (good && now.early) return chrome.storage.session.set({ job: { ...now, csv } });
    await endJob();
    if (now.early) return;
    if (good) await handOver(now, csv);
    else tell(now, { state: "failed", text: "Jibble made the export, but the file never arrived. Try again." });
  });
};
const finish = async (job, id) => {
  if (job.early) return finishEarly(job, id);
  await endJob();
  // Closed before Jibble's page gets to its own download of the same file.
  await chrome.tabs.remove(job.tab).catch(() => {});
  const run = await getRun();
  if (!run?.page) await front(run?.phase === "app" ? run.payTab : job.appTab);
  const text = await fetchFile(id);
  if (run && (await getRun())?.id !== run.id) return null; // cancelled while the file was on its way
  if (run && text !== null) await report({ steps: { jibble: { s: "done", t: "Hours and notes are in" } } });
  if (text === null) return tell(job, { state: "failed", text: "Jibble made the export, but the file never arrived. Try again." });
  if (!/EntryType/.test(text.split("\n")[0])) return tell(job, { state: "failed", text: "Jibble sent something that isn't a time entries list." });
  return handOver(job, text);
};

/* ---------- the toolbar button ---------- */
const APP = "https://payroll-app-trid0n1.vercel.app/";
const PAY_RUNS = "https://app.payroller.com.au/business/run/overview";
const getRun = async () => (await chrome.storage.session.get("run")).run || null;
const setRun = (run) => chrome.storage.session.set({ run });
const endRun = async () => {
  endMail();
  await chrome.storage.session.remove(["run", "csv"]);
  await letGo("run");
  await endLive();
  await dropEarly();
  chrome.power.releaseKeepAwake();
};
const showTab = async (id) => {
  const tab = await chrome.tabs.get(id).catch(() => null);
  if (!tab) return;
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  await chrome.windows.update(tab.windowId, { focused: true, ...(win?.state === "minimized" ? { state: "normal" } : {}) }).catch(() => {});
  await front(id);
};

/* In front of everything, other programs too. Windows refuses a window that only asks, and Chrome then
   says it is in front all the same, so that can't be checked. One that comes back from being
   minimised does get there. Both seen on Liam's PC, with another program on top. */
const toFront = async (id) => {
  const tab = await chrome.tabs.get(id).catch(() => null), win = tab && await chrome.windows.get(tab.windowId).catch(() => null);
  if (!win) return;
  await front(id);
  await chrome.windows.update(win.id, { state: "minimized" }).catch(() => {});
  await chrome.windows.update(win.id, { state: win.state === "minimized" ? "normal" : win.state }).catch(() => {});
  await chrome.windows.update(win.id, { focused: true }).catch(() => {});
};

/* ---------- the timesheet app, unseen ----------
   A run uses the app in live.html rather than a tab. A real tab is used instead if one is
   open already, if somebody at the PC has to see it, or if this doesn't load. */
let pageTurn = Promise.resolve();
const inPage = (fn) => { const p = pageTurn.then(fn); pageTurn = p.catch(() => {}); return p; };
const APP_FRESH_MS = 2 * 60 * 1000;
const pageIsOpen = async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;
const appIsHidden = async () => !!(await chrome.storage.session.get(HIDDEN))[HIDDEN];
const needPage = async () => {
  if (await pageIsOpen()) return;
  await chrome.offscreen.createDocument({ url: "live.html", reasons: ["IFRAME_SCRIPTING"],
    justification: "Runs the timesheet app during a pay run, and sends live video of it to the paired phone." });
};
// Shared with Watch live, so it only goes once neither needs it.
const dropPage = async () => { if (!live && !(await appIsHidden())) await chrome.offscreen.closeDocument().catch(() => {}); };
const openHidden = () => inPage(async () => {
  await needPage();
  await chrome.storage.session.set({ [HIDDEN]: true, appReadyAt: 0 });
  if (!(await toLive({ type: "app-open" }))) throw new Error("the page didn't answer");
});
/* The app's own pages on this PC, not the setup guide. They only show how a run is going, the same steps
   and questions as the phone, while the unseen one works on a fresh copy of the week (Liam). */
const appPages = async () => (await chrome.tabs.query({ url: `${APP}*` })).filter((t) => new URL(t.url || APP).pathname === "/").sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
const showPage = async () => {
  const [open] = await appPages();
  if (open) { await showTab(open.id); return open; }
  const { tab, go } = await openAppTab(true);
  await go();
  return tab;
};

/* Loaded as the run starts, while Payroller is being looked at, so it isn't waited for
   later. It does nothing until openApp tells it to. */
const loadAppEarly = async () => {
  await openHidden().catch(closeHidden);
};
const closeHidden = () => inPage(async () => {
  if (!(await appIsHidden())) return;
  await chrome.storage.session.remove(HIDDEN);
  await toLive({ type: "app-close" });
  await dropPage();
});
const openAppTab = async (active) => {
  const tab = await chrome.tabs.create({ url: "about:blank", active })
    .catch(async () => (await chrome.windows.create({ url: "about:blank" })).tabs[0]);
  return { tab, go: () => chrome.tabs.update(tab.id, { url: APP }) };
};
// The run carries on in a tab, with the week it already has from Jibble.
const moveToTab = async (run) => {
  await closeHidden();
  const { csv } = await chrome.storage.session.get("csv");
  await withJob(async (job) => {
    if (csv && !job) await chrome.storage.session.set({ job: { id: Date.now(), from: run.from, to: run.to, early: true, csv, at: Date.now(), steps: [] } });
    if (job?.appTab === HIDDEN) await chrome.storage.session.set({ job: { ...job, early: true, appTab: null } });
  });
  const { tab, go } = await openAppTab(false);
  await setRun({ ...run, appTab: tab.id, steps: [] });
  await go();
  return tab.id;
};
// Saved in Payroller but not here. A tab takes the week as it loads, and shows how it went.
const commitInTab = async () => {
  const { saved } = await chrome.storage.local.get("saved");
  await closeHidden();
  if (!saved) return;
  await chrome.storage.local.set({ saved: { ...saved, claimedAt: 0 } }); // an app that is open sees this and takes it
  if (!(await appPages()).length) await (await openAppTab(true)).go();
};
const CLAIM_MS = 60000; // then whoever took it must have gone, so it can be taken again
let claiming = Promise.resolve();
const claim = (tab) => (claiming = claiming.catch(() => {}).then(async () => {
  if (tab !== HIDDEN && await appIsHidden()) return null; // the one that did the work commits it
  const { saved } = await chrome.storage.local.get("saved");
  if (!saved || Date.now() - (saved.claimedAt || 0) < CLAIM_MS) return null;
  await chrome.storage.local.set({ saved: { ...saved, claimedAt: Date.now() } });
  return saved;
}));
const appAlarm = (name) => inTurn(async () => {
  if (!(await appIsHidden())) return;
  const run = await getRun();
  if (name === "app-loads" && run?.phase === "app" && run.appTab === HIDDEN && !run.steps.includes("app")) await moveToTab(run);
  if (name === "app-commits" && !run) await commitInTab();
});

/* ---------- the paired phone ---------- */
const ASK_MS = 60 * 1000; // a press older than this is thrown away: a PC that was off must not start it once it's on
const getPair = async () => (await chrome.storage.local.get("pair")).pair || null;
const getStatus = async () => (await chrome.storage.session.get("status")).status || {};
// One at a time, so an older line can never land on top of a newer one.
let reporting = Promise.resolve();
/* A notification on the phone the moment a sign-in here is done, so he knows to leave remote desktop
   (Liam). Sent straight to the phone's push service, signed with a key made here that never leaves
   this PC. The phone gets the public half with the check-in and leaves its address in a locked row. */
const PUSH_ROW = "remote-push";
const b64url = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
let pushKeys = null;
const pushKey = () => pushKeys = pushKeys || (async () => {
  let { push } = await chrome.storage.local.get("push");
  if (!push) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    push = { jwk: await crypto.subtle.exportKey("jwk", pair.privateKey), pub: b64url(await crypto.subtle.exportKey("raw", pair.publicKey)) };
    await chrome.storage.local.set({ push });
  }
  return push;
})().catch((e) => { pushKeys = null; throw e; });
// Payroller, Jibble or both waiting for him to sign in.
const wantsHim = (s) => !s.done && /sign in/i.test(`${s.text || ""} ${s.steps?.jibble?.t || ""}`);
let phoneSeen = 0, nudged = 0;
const nudge = async (test) => {
  // The phone asks every 2 seconds while the app is on its screen, and then it can see for itself.
  if (!test && (Date.now() - phoneSeen < 3500 || Date.now() - nudged < 5000)) return;
  nudged = Date.now();
  const pair = await getPair();
  if (!pair || (!test && !(await getRun())?.remote)) return;
  const [to, { jwk, pub }] = await Promise.all([sbRemote.get(pair.code, PUSH_ROW), pushKey()]);
  if (!to || to.key !== pub) return "the PC doesn't have this phone's address yet";
  const { origin } = new URL(to.endpoint);
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const utf8 = (s) => new TextEncoder().encode(s);
  const body = [{ typ: "JWT", alg: "ES256" }, { aud: origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: APP }].map((p) => b64url(utf8(JSON.stringify(p)))).join(".");
  const signed = b64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(body)));
  // Kept trying for two minutes, as it is no use later than that.
  // Chrome refuses the certificate on Apple's address, so the app's own site passes it on (vercel.json).
  const via = origin === "https://web.push.apple.com" ? to.endpoint.replace(origin, `${APP}apple-push`) : to.endpoint;
  // About one in three stalled on the way through the site, and never on the next go. The phone shows repeats as one.
  let res;
  for (let go = 1; !res; go++) {
    try { res = await fetch(via, { method: "POST", signal: AbortSignal.timeout(2500), headers: { Authorization: `vapid t=${body}.${signed}, k=${pub}`, TTL: "120", Urgency: "high" } }); }
    catch (e) { if (go === 6) throw e; }
  }
  return res.ok ? "" : `the phone's notification service said ${res.status} ${(await res.text()).slice(0, 100)}`;
};
// Asked for from the setup guide, with time to leave the app first. What came of it goes back in a row of its own.
const testNudge = async (m) => {
  const { code } = await getPair();
  await new Promise((r) => setTimeout(r, 5000));
  const wrong = await nudge(true).catch((e) => e.message);
  await sbRemote.put(code, "remote-push-said", { for: m.id, wrong });
};
const report = (patch) => (reporting = reporting.then(async () => {
  const old = await getStatus();
  const next = { ...old, ...patch, at: Date.now() };
  next.endedAt = !next.done ? 0 : old.done && old.endedAt ? old.endedAt : next.at; // later reports don't move it
  if (patch.steps) next.steps = typeof patch.steps === "function" ? patch.steps(old.steps || {}) : { ...old.steps, ...patch.steps };
  if (wantsHim(old) && !wantsHim(next) && !next.done) nudge().catch(() => {}); // not waited for
  // Marked unsent until it has gone, so poll can send it again after a dropped connection.
  await chrome.storage.session.set({ status: { ...next, unsent: true } });
  const pair = await getPair();
  if (pair) await sbRemote.put(pair.code, sbRemote.STATUS, { ...next, unsent: false });
  await chrome.storage.session.set({ status: { ...next, unsent: false } });
}).catch(() => {}));
/* The list of steps the phone draws. s is wait, now, done or skip; t is the line under it.
   Every change comes from something that has really happened here. Jibble is apart from the
   rest, as it goes on alongside them. */
const ORDER = ["pay", "app", "tpl", "fill", "save", "tax", "commit"];
const reach = (key, now = {}) => (steps) => {
  const next = { ...steps };
  for (const k of ORDER.slice(0, ORDER.indexOf(key))) if (next[k] && next[k].s !== "done") next[k] = { ...next[k], s: "done", t: "" };
  next[key] = { ...next[key], ...now, s: "now" };
  return next;
};
const stopped = async (text, detail = "") => { await endRun(); await closeHidden(); await report({ text, detail, question: null, done: true, ok: false }); };

/* Once the week is saved and committed, the Jibble and Payroller tabs the run opened are closed
   (Liam). How it went is on the app's page and the phone. Each page is asked
   first, and Payroller's says no if it has been used since. A run that went wrong keeps its tabs. */
const keepTab = async (id) => {
  if (!(await getRun())) return;
  const { runTabs = [] } = await chrome.storage.session.get("runTabs");
  await chrome.storage.session.set({ runTabs: [...runTabs, id] });
};
const closeSoon = async () => {
  const { done, ok, committed } = await getStatus();
  if (!done || !ok || !committed || await getRun()) return;
  const { runTabs = [], closing = [] } = await chrome.storage.session.get(["runTabs", "closing"]);
  if (!runTabs.length) return;
  await chrome.storage.session.set({ runTabs: [], closing: [...closing, ...runTabs] });
  setTimeout(() => inTurn(closeTabs), 2000);
  chrome.alarms.create("tabs-close", { delayInMinutes: 0.5 }); // in case this script is put to sleep first
};
const closeTabs = async () => {
  const { closing = [] } = await chrome.storage.session.get("closing");
  await chrome.storage.session.remove("closing");
  for (const id of closing) {
    if (!(await chrome.tabs.sendMessage(id, { type: "run-over" }).catch(() => false))) continue; // gone, or on another site by now
    if ((await chrome.tabs.query({})).length === 1) await chrome.tabs.create({}); // Chrome could close with its last tab
    await chrome.tabs.remove(id).catch(() => {});
  }
};

// One step at a time, so a cancel can't land half-way through the run moving on.
let turn = Promise.resolve();
const inTurn = (fn) => (turn = turn.catch(() => {}).then(fn));

/* Stops a run wherever it is up to. Leaving the page is what stops the filler, and
   nothing it typed is kept, as only Save does that. */
const cancelRun = async () => {
  const run = await getRun(), job = await getJob();
  await endRun();
  await closeHidden();
  if (!run) return;
  await chrome.tabs.update(run.payTab, { url: "about:blank" }).catch(() => {});
  if (run.phase !== "app") return;
  if (job?.appTab === run.appTab) { await endJob(); await chrome.tabs.remove(job.tab).catch(() => {}); }
  await toApp(run.appTab, { type: "autoStop" });
};
// page is the app's own tab on this PC, when that is where it was pressed. Otherwise it was the phone.
const act = async (m, page = null) => {
  if (m.type === "push-test") { testNudge(m).catch(() => {}); return; } // not waited for
  if (m.type === "start") {
    if (await liveTab()) return report({ seen: m.id });
    // The phone names the week it showed, so a clock that differs can't run another one.
    if (m.early && m.early !== thisWeek().to) return report({ seen: m.id, run: true, text: "Not started: the phone and the PC don't agree on the week.", detail: "", question: null, steps: null, done: true, ok: false });
    await report({ seen: m.id });
    return startRun(!page, m.at, m.early ? thisWeek() : lastWeek(), page);
  }
  if (m.type === "cancel" || m.type === "restart") {
    const run = await getRun();
    if (run?.saving) return report({ seen: m.id, text: "Too late to stop it: it was already saving." });
    if (!run && m.type === "cancel") {
      const { done, ok } = await getStatus(); // it may have saved just before this arrived
      return report({ seen: m.id, ...(done || ok ? {} : { text: "Nothing was running.", question: null, done: true }) });
    }
    await cancelRun();
    if (m.type === "cancel") {
      await report({ seen: m.id, text: "Cancelled. Nothing was saved.", detail: "", question: null, done: true, ok: false });
      if (run.page) return chrome.tabs.remove(run.payTab).catch(() => {});
      return chrome.tabs.update(run.payTab, { url: PAY_RUNS }).catch(() => {});
    }
    await report({ seen: m.id });
    await startRun(!page, m.at, run ? { from: run.from, to: run.to } : lastWeek(), page);
    return run && chrome.tabs.remove(run.payTab).catch(() => {}); // after the new one, or Chrome could close with its last tab
  }
  const { question } = await getStatus();
  if (m.type !== "answer" || !question || question.id !== m.for) return report({ seen: m.id });
  endMail();
  await report({ seen: m.id, question: null, text: "Carrying on…" });
  return toApp(question.tab, { type: "answer", id: question.id, value: m.value });
};
/* Every half minute, every 3 seconds during a run for a cancel, and every second while
   the phone has a question. Each message is
   used once and only if it is newer than the last, so an old one can't be replayed. */
let polling = false, askedAgain = false;
const poll = async () => {
  if (polling) { askedAgain = true; return; }
  polling = true; askedAgain = false;
  try {
    for (;;) {
      const pair = await getPair();
      if (!pair) return;
      if ((await getStatus()).unsent) await report({});
      const m = await sbRemote.take(pair.code, sbRemote.ASK);
      if (m && m.at > (pair.lastAt || 0) && Math.abs(Date.now() - m.at) < ASK_MS) {
        await chrome.storage.local.set({ pair: { ...pair, lastAt: m.at } });
        await inTurn(() => act(m));
      }
      if (!(await getRun())) return;
      watch(pair); // not waited for: nothing about the video may hold up a cancel
      await new Promise((r) => setTimeout(r, 1000));
      for (let n = 0; n < 2 && !(await getStatus()).question; n++) await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (e) { /* offline: the next alarm tries again */ } finally { polling = false; }
  if (askedAgain) poll(); // a press that came in as it was finishing
};
/* A line held open to the paired phone, so a press is seen at once and the phone can ask
   whether the PC is there and hear back straight away. If it can't be held, the half-minute
   alarm does the same jobs. */
const showWaiting = async () => {
  const run = await getRun(), tab = run && await liveTab();
  if (tab && tab !== HIDDEN) await (run.remote ? toFront : showTab)(tab);
};
let line = null;
const holdLine = async () => {
  const code = (await getPair())?.code;
  if (line && (line.code !== code || !line.check())) { line.close(); line = null; }
  if (line || !code) return;
  const mine = sbRemote.link(code, (word) => {
    if (word === "ping") { phoneSeen = Date.now(); mine.say("pong"); }
    if (word === "ask") poll();
    if (word === "show") inTurn(showWaiting); // Open remote desktop was tapped, so whatever it waits for has to be on top (Liam)
  });
  line = mine;
};
holdLine();
chrome.alarms.get("ask").then((a) => a || chrome.alarms.create("ask", { periodInMinutes: 0.5 }));
// So the phone can show whether the PC is on. A row of its own, as the status row's time
// says when a run last moved. Saying "off" is left to the silence.
const beat = async () => {
  const pair = await getPair();
  if (pair) await sbRemote.put(pair.code, sbRemote.ALIVE, { at: Date.now(), line: !!line?.up(), early: true, push: (await pushKey()).pub, weeks: (await chrome.storage.local.get("payWeeks")).payWeeks || {} });
};
chrome.alarms.onAlarm.addListener(({ name }) => { if (name.startsWith("app-")) { appAlarm(name); return; } if (name === "tabs-close") { inTurn(closeTabs); return; } holdLine(); beat().catch(() => {}); poll(); lookUp(); });

/* Public holidays and Fair Work's rates, once a day (official.js). Never during a run. If a
   look fails it tries again in an hour; the app keeps what it already has. */
let looking = null;
const lookUp = async (asked) => {
  if (looking) return looking;
  // A new version may read more than the last one did, so it looks straight away.
  const { lookedAt = 0, lookedWith } = await chrome.storage.local.get(["lookedAt", "lookedWith"]);
  const { version } = chrome.runtime.getManifest();
  if (looking || (!asked && lookedWith === version && Date.now() < lookedAt) || await getRun()) return looking;
  return looking = (async () => {
    await chrome.storage.local.set({ lookedAt: Date.now() + 60 * 60 * 1000, lookedWith: version });
    try {
      const found = await sbOfficial.look((await sbRemote.read("official"))?.data);
      await sbRemote.putOpen("official", found);
      if (!found.problems.length) await chrome.storage.local.set({ lookedAt: Date.now() + 24 * 60 * 60 * 1000 });
      return true;
    } catch (e) { return false; } finally { looking = null; }
  })();
};

/* ---------- the sign-in code, from the email ----------
   The codes go to a Gmail in another Chrome profile, which nothing here can see. So
   mail-extension runs in that one and is asked over a line of its own. It is asked first,
   and the phone only if it isn't there, can't help or takes too long. */
const MAIL_FIRST_MS = 20 * 1000, MAIL_MS = 90 * 1000;
const getMailPair = async () => (await chrome.storage.local.get("mailPair")).mailPair || null;
let mail = null;
const endMail = () => {
  if (!mail) return;
  const { link, timers } = mail;
  mail = null;
  timers.forEach(clearTimeout);
  link.say("stop"); link.close();
  sbRemote.drop(sbRemote.MAIL_ASK).catch(() => {});
};
/* The phone keeps asking for a sign-in for as long as the message says so, so it is changed the moment
   that is done (Liam: a long delay). Any other message is left alone. */
const signedIn = async (text) => {
  if (/sign in|^Password accepted|^Waiting for Payroller to open/i.test((await getStatus()).text)) await report({ text });
};
const askCode = async (q, run) => {
  endMail();
  await signedIn("Password accepted. Getting the code…");
  const askPhone = async () => { await report({ question: q }); poll(); };
  const code = q.mail && await getMailPair();
  if (!code) return askPhone();
  const mine = mail = { q, timers: [], answered: false, shown: false };
  const show = () => { if (mail === mine && !mine.shown) { mine.shown = true; askPhone(); } };
  const collect = async () => {
    const m = await sbRemote.take(code, sbRemote.MAIL);
    if (mail !== mine || m?.for !== q.id || !/^\d{6}$/.test(m.code)) return;
    endMail();
    await report({ question: null, steps: reach(run.phase === "check" ? "pay" : "fill", { t: "Entering the code from the email…" }) });
    await toApp(q.tab, { type: "answer", id: q.id, value: m.code });
  };
  const sent = sbRemote.put(code, sbRemote.MAIL_ASK, { id: q.id, at: Date.now(), since: Date.now() - 90 * 1000 });
  mine.link = sbRemote.link(code, (word) => {
    if (mail !== mine) return;
    if (word === "joined") sent.then(() => mine.link.say("ask"), show);
    if (word === "ok" && !mine.answered) { mine.answered = true; if (!mine.shown) report({ steps: reach(run.phase === "check" ? "pay" : "fill", { t: "Getting the code from the email…" }) }); }
    if (word === "mail") collect().catch(show);
    if (word === "none") show();
  });
  mine.timers.push(setTimeout(() => { if (!mine.answered) show(); }, 5000), setTimeout(show, MAIL_FIRST_MS), setTimeout(() => { if (mail === mine) endMail(); }, MAIL_MS));
};
// Whether the other profile answers, for the Options page.
const mailThere = async (code) => new Promise((done) => {
  const link = sbRemote.link(code, (word) => { if (word === "joined") link.say("ping"); if (word === "pong") end(true); });
  const timer = setTimeout(() => end(false), 5000);
  const end = (yes) => { clearTimeout(timer); link.close(); done(yes); };
});

const pairing = async (type) => {
  if (type.startsWith("pair-mail")) {
    if (type === "pair-mail-new") await chrome.storage.local.set({ mailPair: sbRemote.newCode() });
    if (type === "pair-mail-off") { endMail(); await chrome.storage.local.remove("mailPair"); }
    const code = await getMailPair();
    return type === "pair-mail-check" ? { there: !!code && await mailThere(code) } : { code };
  }
  if (type === "pair-new") {
    const code = sbRemote.newCode();
    // Written first, so the phone can tell a right code from a wrong one.
    try { await sbRemote.put(code, sbRemote.STATUS, { text: "Paired. Nothing has run yet.", done: true, at: Date.now() }); }
    catch (e) { return { code: (await getPair())?.code, error: "Couldn't reach the database. Check the internet, then try again." }; }
    await chrome.storage.session.remove("status");
    await chrome.storage.local.set({ pair: { code, lastAt: Date.now() } });
    await holdLine();
    beat().catch(() => {});
  }
  if (type === "pair-off") {
    await chrome.storage.local.remove("pair");
    await holdLine();
    await endLive();
    await Promise.all([sbRemote.drop(sbRemote.ASK), sbRemote.drop(sbRemote.STATUS), sbRemote.drop(sbRemote.ALIVE), sbRemote.drop(sbRemote.WATCH)]).catch(() => {});
  }
  return { code: (await getPair())?.code };
};

// The Saturday-to-Friday week that finished last. Fixed once, at the press, and every
// later step is checked against it.
const lastWeek = () => {
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const now = new Date(), back = ((now.getDay() - 5 + 7) % 7) || 7;
  const day = (n) => iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
  return { from: day(back + 6), to: day(back) };
};
// The week still going, for a run asked for early from the phone (Liam).
const thisWeek = () => {
  const [y, m, d] = lastWeek().to.split("-").map(Number);
  const day = (n) => { const x = new Date(y, m - 1, d + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
  return { from: day(1), to: day(7) };
};
const openPayRuns = async (run) => {
  // Started from the phone, there may be no Chrome window open at all.
  // Started at the PC, it goes in a tab behind the app (see mind), so the app never moves.
  const page = run.page && await chrome.tabs.get(run.page).catch(() => null);
  const pay = await chrome.tabs.create({ url: "about:blank", active: !page, ...(page ? { windowId: page.windowId, index: page.index + 1 } : {}) })
    .catch(async () => (await chrome.windows.create({ url: "about:blank" })).tabs[0]);
  await setRun({ ...run, payTab: pay.id });
  await keepTab(pay.id);
  await chrome.storage.session.set({ lastPay: pay.id });
  if (!page) await (run.remote ? toFront : showTab)(pay.id); // covered by another program, Payroller stops drawing
  await chrome.tabs.update(pay.id, { url: PAY_RUNS });
  mind();
};

/* Three phases. "check": Payroller is asked first whether the week is there already.
   "app": Jibble and the timesheet app. "fill": back to Payroller. */
const liveTab = async () => {
  const run = await getRun();
  if (!run) return null;
  const tab = run.phase === "app" ? (await getJob())?.tab || run.appTab : run.payTab;
  if (tab === HIDDEN ? await pageIsOpen() : tab && await chrome.tabs.get(tab).catch(() => null)) return tab;
  await endRun();
  await closeHidden();
  return null;
};
const startRun = async (remote, pressedAt = Date.now(), week = lastWeek(), page = null) => {
  await closeHidden(); // one may still be waiting to commit; the week is kept and offered again
  chrome.power.requestKeepAwake("display"); // Payroller only draws its page while the screen is on
  await report({ run: true, text: "Looking at Payroller…", detail: "", question: null, done: false, ok: false, uncommitted: false, committed: 0, same: false, result: "", startedAt: Math.min(pressedAt, Date.now()), weekEnd: week.to, live: true,
    steps: () => ({ pay: { s: "now", t: "Opening it on the PC…" }, jibble: { s: "now", t: "Opening it on the PC…" }, app: { s: "wait" }, fill: { s: "wait" }, save: { s: "wait" }, commit: { s: "wait" } }) });
  await chrome.storage.session.set({ runTabs: [] });
  const run = { id: Date.now(), ...week, phase: "check", steps: [], remote, page };
  // On its Import screen the app locks itself for the run. A rate changed part-way would be lost when the week commits.
  if (!remote) for (const t of await appPages()) toApp(t.id, { type: "showRun" });
  await openPayRuns(run);
  poll();
  await Promise.all([fetchEarly(run).catch(() => {}), loadAppEarly()]);
};
chrome.action.onClicked.addListener(() => inTurn(async () => {
  // Already going: show how it is going, never a second one alongside.
  const page = await showPage();
  if (!(await liveTab())) await startRun(false, Date.now(), lastWeek(), page.id);
}));

const openApp = async (run) => {
  const next = { ...run, phase: "app", appTab: HIDDEN, steps: [] };
  await setRun(next);
  chrome.alarms.create("app-loads", { delayInMinutes: 0.5 });
  const { appReadyAt } = await chrome.storage.session.get("appReadyAt");
  // Loaded long ago, its figures may have been changed somewhere else since.
  if (await appIsHidden() && await pageIsOpen() && (!appReadyAt || Date.now() - appReadyAt < APP_FRESH_MS)) {
    if (!appReadyAt) return undefined; // nearly there: it asks for the week once it has loaded
    if (await toApp(HIDDEN, { type: "auto", week: weekOf(next) })) return setRun({ ...next, steps: ["app"] });
  }
  return openHidden().catch(() => moveToTab(next));
};
const weekOf = (run) => ({ from: run.from, to: run.to, approved: !!run.approved });

/* The debugger permission's hold on Payroller's tab. Chrome allows one, and two things may want it at once: Watch
   live, and a run started at the PC. */
const grip = { tab: null, by: new Set() };
let gripTurn = Promise.resolve();
const inGrip = (fn) => { const p = gripTurn.then(fn); gripTurn = p.catch(() => {}); return p; };
const hold = (tabId, who) => inGrip(async () => {
  if (grip.tab && grip.tab !== tabId) { await chrome.debugger.detach({ tabId: grip.tab }).catch(() => {}); grip.tab = null; grip.by.clear(); }
  if (!grip.tab) {
    // Already ours if this script was restarted part-way; then a command still gets through.
    await chrome.debugger.attach({ tabId }, "1.3").catch(() => chrome.debugger.sendCommand({ tabId }, "Page.enable"));
    grip.tab = tabId;
  }
  grip.by.add(who);
});
const letGo = (who) => inGrip(async () => {
  const { tab } = grip;
  if (!grip.by.delete(who)) return;
  if (grip.by.size) { if (who === "live") await chrome.debugger.sendCommand({ tabId: tab }, "Page.stopScreencast").catch(() => {}); drawnAt = 0; return; }
  grip.tab = null;
  await chrome.debugger.detach({ tabId: tab }).catch(() => {});
});

/* A run started at the PC works in tabs behind the app, so nothing on his screen moves (Liam, who agreed
   to the debugger permission being used for it). Chrome stops drawing a tab that is behind, and the filler needs it
   drawn, so Payroller's is told to behave as if it were in front. Never on a sign-in page: that tab is
   brought forward instead for him to do, and the app again once it is done. */
// Acting as if in front isn't enough: real Chrome then draws it about a quarter of the time. Taking pictures of it
// makes it draw at full speed. They are tiny and thrown away. Watch live's do the same job while it is on.
let drawnAt = 0;
const keepDrawing = async (tabId) => {
  if (live?.tab || Date.now() - drawnAt < 1500) return;
  drawnAt = Date.now();
  await chrome.debugger.sendCommand({ tabId }, "Page.startScreencast", { format: "jpeg", quality: 1, maxWidth: 64, maxHeight: 64 });
};
let minding = false, forward = null;
const mindOnce = async () => {
  const run = await getRun();
  if (!run?.page) return false;
  const url = (await chrome.debugger.getTargets()).find((t) => t.tabId === run.payTab)?.url || "";
  const works = canShow(url), job = await getJob();
  if (works && !run.noGrip) {
    if (grip.tab !== run.payTab || !grip.by.has("run")) {
      await hold(run.payTab, "run");
      await chrome.debugger.sendCommand({ tabId: run.payTab }, "Page.enable");
      await chrome.debugger.sendCommand({ tabId: run.payTab }, "Emulation.setFocusEmulationEnabled", { enabled: true });
      drawnAt = 0;
      if (!(await getRun())) await letGo("run"); // it ended meanwhile
    }
    if (grip.by.has("run")) await keepDrawing(run.payTab);
  } else await letGo("run");
  const want = /^https?:/.test(url) && !works ? run.payTab : job?.tab && (job.front || /sign in/i.test(job.note || "")) ? job.tab
    : run.noGrip && (await getStatus()).question ? run.page : null; // Payroller is in front then, and the question is on the app
  if (want === forward) return true;
  const was = forward;
  forward = want;
  if (want) await showTab(want); else if (was) await showTab(run.noGrip ? run.payTab : run.page);
  return true;
};
const mind = async () => {
  if (minding) return;
  minding = true; forward = null;
  try { while (await mindOnce().catch(() => true)) await new Promise((r) => setTimeout(r, 300)); } finally { minding = false; }
};
chrome.debugger.onEvent.addListener((source, method, p) => {
  if (source.tabId === grip.tab && !live?.tab && method === "Page.screencastFrame") {
    drawnAt = Date.now();
    chrome.debugger.sendCommand(source, "Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {}); // or no more come
  }
  if (source.tabId === grip.tab && grip.by.has("run") && method === "Page.frameNavigated" && !p.frame.parentId && !canShow(p.frame.url)) letGo("run");
});
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId !== grip.tab) return;
  const ours = grip.by.has("run");
  grip.tab = null; grip.by.clear();
  // He pressed Cancel on Chrome's bar. The run carries on, but only while Payroller can be seen.
  if (ours && reason === "canceled_by_user") inTurn(async () => {
    const run = await getRun();
    if (!run?.page) return;
    await setRun({ ...run, noGrip: true });
    await showTab(run.payTab);
  });
});

/* One real click for the sign-in, as Chrome keeps a saved password from the page until
   somebody clicks it. Only on Payroller's sign-in page, only in a run from the phone, and
   never attached for longer than it takes. */
const LOGIN = "https://app.payroller.com.au/login";
let clicking = null;
const endClick = async () => {
  if (!clicking) return;
  const { target, timer } = clicking;
  clicking = null;
  clearTimeout(timer);
  await chrome.debugger.detach(target).catch(() => {});
};
const onLogin = async (tabId) => {
  const { origin, pathname } = new URL((await chrome.debugger.getTargets()).find((t) => t.tabId === tabId)?.url || "about:blank");
  return origin + pathname === LOGIN;
};
const realClick = async (msg, tabId) => {
  if (msg.type === "run-click-end") { await endClick(); return true; }
  try {
    if (!(await onLogin(tabId))) throw new Error("not the sign-in page");
    if (msg.type === "run-click-start") {
      await endClick();
      await unhook(); // only one thing can be attached
      const target = { tabId };
      await chrome.debugger.attach(target, "1.3");
      clicking = { target, timer: setTimeout(endClick, 15000) };
      return true;
    }
    if (clicking?.target.tabId !== tabId || !(msg.x > 0) || !(msg.y > 0)) return false;
    for (const type of ["mousePressed", "mouseReleased"]) {
      await chrome.debugger.sendCommand(clicking.target, "Input.dispatchMouseEvent", { type, x: msg.x, y: msg.y, button: "left", clickCount: 1 });
    }
    return true;
  } catch (e) { await endClick(); return false; }
};

/* Watch live: the run's Payroller tab as video on the paired phone, only while it is being
   watched. Chrome hands over a picture each time the page changes and live.html sends them.
   It only looks. It is never attached to a sign-in page, which the click above needs anyway. */
const PAY_SITE = "https://app.payroller.com.au";
const canShow = (url) => {
  try { const u = new URL(url); return u.origin === PAY_SITE && !/log-?in|sign|verify|password|factor|mfa/i.test(u.pathname); } catch (e) { return false; }
};
let live = null; // { tab, frame } while a phone is watching; tab is null until attached
let watchBusy = false;
const toLive = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
const unhook = async () => {
  const tabId = live?.tab;
  if (!tabId) return;
  live.tab = null;
  await letGo("live");
};
const endLive = async () => {
  if (!live) return;
  await unhook();
  live = null;
  await toLive({ type: "live-stop" });
  await inPage(dropPage);
};
const hook = async (tabId) => {
  if (!live || live.tab || clicking) return;
  const url = (await chrome.debugger.getTargets()).find((t) => t.tabId === tabId)?.url;
  if (!canShow(url)) { if (/^https:/.test(url || "")) await toLive({ type: "live-frame" }); return; } // a tab still opening isn't a sign-in page
  if (!live || clicking) return;
  live.tab = tabId;
  try {
    const target = { tabId };
    await hold(tabId, "live");
    const { frameTree } = await chrome.debugger.sendCommand(target, "Page.getFrameTree");
    if (!canShow(frameTree.frame.url)) return await unhook();
    if (live) live.frame = frameTree.frame.id;
    await chrome.debugger.sendCommand(target, "Page.enable");
    await chrome.debugger.sendCommand(target, "Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080 });
  } catch (e) { await unhook(); }
};
const watch = async (pair) => {
  if (watchBusy) return;
  watchBusy = true;
  try {
    const m = await sbRemote.take(pair.code, sbRemote.WATCH);
    if (m && Math.abs(Date.now() - m.at) < ASK_MS) {
      await endLive();
      await inPage(async () => { await needPage(); live = { tab: null }; });
      if (!(await toLive({ type: "live-start", code: pair.code }))) return await endLive();
    }
    const run = await getRun();
    if (!run) await endLive(); // it ended while this was being set up
    else await hook(run.payTab);
  } catch (e) { /* the run carries on without it */ } finally { watchBusy = false; }
};
chrome.debugger.onEvent.addListener((source, method, p) => {
  if (!live?.tab || source.tabId !== live.tab) return;
  const moved = method === "Page.frameNavigated" && !p.frame.parentId ? p.frame
    : method === "Page.navigatedWithinDocument" && p.frameId === live.frame ? { id: p.frameId, url: p.url } : null;
  if (moved) {
    live.frame = moved.id;
    if (!canShow(moved.url)) { unhook(); toLive({ type: "live-frame" }); }
  }
  if (method !== "Page.screencastFrame") return;
  toLive({ type: "live-frame", data: p.data });
  // The next picture only comes once this is answered, so this is what sets the pace.
  setTimeout(() => chrome.debugger.sendCommand(source, "Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {}), 20);
});
chrome.debugger.onDetach.addListener((source, reason) => {
  if (!live?.tab || source.tabId !== live.tab) return;
  live.tab = null;
  if (reason === "canceled_by_user") endLive(); // somebody pressed Cancel on Chrome's bar
});

/* The sign-in page made bigger for somebody on remote desktop. For that tab only, and Chrome drops it
   by itself when the tab goes to another page. fit is how many times bigger would still fit; 0 is back to normal. */
const zoomTo = async (tabId, fit) => {
  if (fit) {
    const now = await chrome.tabs.getZoom(tabId);
    await chrome.tabs.setZoomSettings(tabId, { scope: "per-tab" });
    await chrome.tabs.setZoom(tabId, Math.min(4, Math.max(1, now * fit)));
  } else {
    await chrome.tabs.setZoom(tabId, 0);
    await chrome.tabs.setZoomSettings(tabId, {});
  }
  return true;
};

const handleRun = async (msg, tab) => {
  const run = await getRun();
  if (msg.type === "run-zoom" && (!msg.fit || run?.remote && tab.id === run.payTab)) {
    if (msg.first) await toFront(tab.id);
    return zoomTo(tab.id, msg.fit).catch(() => false);
  }
  if (msg.type === "run-ready" && tab.id === HIDDEN) await chrome.storage.session.set({ appReadyAt: Date.now() });
  if (msg.type === "run-ready" && !run) {
    const { note } = await chrome.storage.session.get("note");
    await chrome.storage.session.remove("note");
    return note ? { stopped: note } : false;
  }
  if (!run) return false;
  if (tab.id === run.appTab && run.phase === "app") {
    if (tab.id === HIDDEN && msg.type === "run-look") { if (!run.remote) await showPage(); return true; } // asked on the app's page, or the phone
    if (tab.id === HIDDEN && msg.type === "run-end") {
      if (msg.chosen) { await stopped(msg.text); return true; }
      if (!run.remote) { await stopped(msg.text); await showPage(); return true; }
      // It has to be seen. With the week in hand, a tab goes over it again and stops at
      // the same place with the shifts on screen. Without it, a tab just says why.
      if ((await chrome.storage.session.get("csv")).csv) { await moveToTab(run); return true; }
      await chrome.storage.session.set({ note: msg.text });
      await stopped(msg.text);
      await (await openAppTab(true)).go();
      return true;
    }
    if (msg.type === "run-ready") {
      if (!run.steps.includes("app")) { await setRun({ ...run, steps: ["app"] }); return weekOf(run); }
      await stopped("The timesheet app was reloaded part-way, so the run ended. Start it again.");
      return false;
    }
    // A question to answer, or it stopped: now it is worth looking at.
    if (msg.type === "run-look" || msg.type === "run-end") {
      await showTab(tab.id);
      if (msg.type === "run-end") await stopped(msg.text || "The run stopped.");
      return true;
    }
    if (msg.type === "run-state") {
      const job = await getJob(), fetching = job && !job.early; // then what the app is saying is about Jibble
      await report({ text: msg.text, question: msg.question ? { ...msg.question, tab: tab.id } : null,
        steps: fetching ? { jibble: { s: "now", t: msg.text } } : reach("app", { t: msg.text }) });
      if (msg.question) poll();
      return true;
    }
    if (msg.type === "run-pay") {
      await dropEarly();
      const { week } = await chrome.storage.local.get("week");
      const working = (week?.people || []).filter((p) => p.works), taxed = working.find((p) => p.flatTax);
      await report({ text: "Opening the pay run…", question: null, steps: (old) => ({
        ...reach("fill", { t: "Opening the pay run…" })(old),
        app: { s: "done", t: working.length ? `${working.length} people worked` : "" },
        ...(taxed ? { tax: { s: "wait", name: taxed.names[0].split(" ")[0] } } : {}),
      }) });
      const next = { ...run, phase: "fill", steps: [] };
      if (!(await chrome.tabs.get(run.payTab).catch(() => null))) { await openPayRuns(next); return true; }
      await setRun(next);
      if (!run.page || run.noGrip) await (run.remote ? toFront : showTab)(run.payTab);
      // Usually the list it looked at a moment ago is still there to carry on from.
      if (!(await chrome.tabs.sendMessage(run.payTab, { type: "run-fill" }).catch(() => false))) await chrome.tabs.update(run.payTab, { url: PAY_RUNS });
      return true;
    }
  }
  if (tab.id === run.payTab && run.phase !== "app") {
    if (msg.type.startsWith("run-click")) return run.remote ? realClick(msg, tab.id) : false;
    // Asked by a page that has just loaded, so a question from the one before it is dead.
    if (msg.type === "run-mine" && (await getStatus()).question?.tab === tab.id) await report({ question: null });
    if (msg.type === "run-mine" && mail?.q.tab === tab.id) endMail();
    if (msg.type === "run-mine") return { phase: run.phase, steps: run.steps, remote: run.remote, ...weekOf(run) };
    if (msg.type === "run-in") { await signedIn(msg.text); return true; }
    // It has stopped being drawn all the same, so it has to be seen after all.
    if (msg.type === "run-front") {
      if (!run.page || run.noGrip) return false;
      await setRun({ ...run, noGrip: true });
      await showTab(tab.id);
      return true;
    }
    if (msg.type === "run-saving") { await setRun({ ...run, saving: true }); return true; } // past this, no cancelling
    if (msg.type === "run-note") {
      const { k = run.phase === "check" ? "pay" : "fill", n, of, who } = msg.stage || {};
      await report({ text: msg.text, steps: reach(k, { t: msg.text, n, of, who }) });
      return true;
    }
    // What a week done before turned out to need. Before the app hears of it, as it can commit first.
    if (msg.type === "run-result") {
      await report({ same: !!msg.same, result: msg.same ? "Checked. Payroller already had everything right, so nothing was changed." + (msg.text || "") : msg.text || "",
        ...(msg.same ? { steps: (old) => ({ ...reach("commit", { t: "" })(old), save: { s: "done", t: "Nothing needed changing" } }) } : {}) });
      return true;
    }
    if (msg.type === "run-ask" && msg.question.kind === "code") { await askCode({ ...msg.question, tab: tab.id }, run); return true; }
    if (msg.type === "run-ask") { await report({ question: { ...msg.question, tab: tab.id } }); poll(); return true; }
    if (msg.type === "run-answered") { endMail(); await signedIn("Carrying on…"); await report({ question: null }); return true; }
    if (msg.type === "run-step") {
      // Starting the filling over is only for a run that hasn't made or saved anything.
      if (run.steps.includes(msg.step) || (msg.step === "again" && (run.saving || run.phase !== "fill" || run.steps.includes("create")))) return false;
      await setRun({ ...run, steps: [...run.steps, msg.step] });
      return true;
    }
    if (msg.type === "run-checked" && run.phase === "check") {
      await report({ text: "Working out the hours…", steps: (old) => ({ ...reach("app", { t: "Opening the timesheet app…" })(old), pay: { s: "done", t: msg.approved ? "Already there, so it will be checked" : "No pay run for this week yet" } }) });
      await openApp({ ...run, approved: !!msg.approved });
      return true;
    }
    if (msg.type === "run-end") {
      if (!msg.ok) await stopped(msg.text, msg.detail);
      else {
        await endRun();
        if (await appIsHidden()) chrome.alarms.create("app-commits", { delayInMinutes: 1 }); // in case it never does
        const { committed, same } = await getStatus(); // the app can get there first
        await report({ ...(committed ? {} : { text: `${same ? "Payroller already had everything right." : "Saved in Payroller."} Committing the week in the timesheet app…`, steps: (old) => ({ ...reach("commit", { t: "Adding it to Km's History…" })(old), ...(same ? { save: old.save } : {}) }) }), detail: msg.detail, question: null, ok: true });
        await closeSoon();
      }
      return true;
    }
  }
  return false;
};

const handle = async (msg, tab, own) => {
  if (msg.type === "live-gone") { if (own) await endLive(); return null; }
  // The app's page on this PC, asking what the phone asks but without the database or a pairing code.
  if (msg.type === "page-run") {
    if (!tab || tab.id === HIDDEN || !tab.url?.startsWith(APP)) return null;
    if (msg.m) { inTurn(() => act(msg.m, tab.id)); return true; } // not waited for: how it goes is in the status
    return { status: { done: true, text: "", ...(await getStatus()) }, alive: { at: Date.now(), early: true, weeks: (await chrome.storage.local.get("payWeeks")).payWeeks || {} } };
  }
  if (msg.type === "page-show") {
    inTurn(async () => { if (await getRun()) return showWaiting(); const { lastPay } = await chrome.storage.session.get("lastPay"); if (lastPay) await showTab(lastPay); });
    return true;
  }
  if (msg.type.startsWith("pair-")) return own ? pairing(msg.type) : null;
  if (msg.type === "run-committed") {
    const s = await getStatus();
    if (s.uncommitted || !s.done && (s.ok || (await getRun())?.phase === "fill")) await report({ text: `${s.same ? "Payroller already had everything right." : "Saved in Payroller."} ${msg.text}`, done: true, ok: true, uncommitted: false, committed: Date.now(), steps: (old) => ({ ...reach("commit")(old), ...(s.same ? { save: old.save } : {}), commit: { s: "done", t: "" } }) });
    // The week went in behind any app that is open, and an edit there would undo it.
    if (tab?.id === HIDDEN) for (const t of await chrome.tabs.query({ url: `${APP}*` })) await toApp(t.id, { type: "refresh" });
    await closeSoon();
    const now = await getRun();
    if (tab?.id === HIDDEN && (!now || now.phase === "fill")) await closeHidden();
    return true;
  }
  if (msg.type === "run-commit-failed") {
    const s = await getStatus();
    if (!s.done) await report({ text: msg.text, done: true, ok: false, uncommitted: true, question: null });
    if (tab?.id === HIDDEN) await commitInTab();
    return true;
  }
  // What the pay runs list on screen says about each week. "" is there, but not finished.
  if (msg.type === "pay-weeks") {
    const { payWeeks = {} } = await chrome.storage.local.get("payWeeks");
    const next = Object.fromEntries(Object.entries({ ...payWeeks, ...msg.weeks }).filter(([, s]) => s).sort().slice(-8));
    if (JSON.stringify(next) !== JSON.stringify(payWeeks)) { await chrome.storage.local.set({ payWeeks: next }); beat().catch(() => {}); }
    return true;
  }
  if (msg.type === "app-claim") return claim(tab?.id);
  if (msg.type === "open-chrome") {
    const url = { extensions: `chrome://extensions/?id=${chrome.runtime.id}`, system: "chrome://settings/system" }[msg.page];
    return !!url && !!(await chrome.tabs.create({ url }));
  }
  if (msg.type === "official-look") return !!(await lookUp(true));
  if (msg.type.startsWith("run-")) return inTurn(() => handleRun(msg, tab));
  if (msg.type === "jibble-start") return start(msg.from, msg.to, tab.id);
  const job = await getJob();
  if (!job || job.tab !== tab.id) return null;
  if (msg.type === "jibble-job") return { from: job.from, to: job.to };
  if (msg.type === "jibble-step") {
    if (job.steps.includes(msg.step)) return false;
    await patchJob(job.id, { steps: [...job.steps, msg.step] });
    return true;
  }
  if (job.early && msg.type === "jibble-note") {
    await patchJob(job.id, { note: msg.text });
    await report({ steps: { jibble: { s: "now", t: /sign in/i.test(msg.text) ? "Waiting for you to sign in" : "Getting the week…" } } });
    const signIn = /sign in/i.test(msg.text);
    if (signIn || (await getStatus()).detail) await report({ detail: signIn ? "Jibble is signed out too. Its tab is next to Payroller's, so sign in there as well." : "" });
    return null;
  }
  if (job.early && msg.type === "jibble-failed") { await dropEarly(); await report({ steps: { jibble: { s: "wait", t: "Will try again in a moment" } } }); return null; }
  if (msg.type === "jibble-note") await patchJob(job.id, { note: msg.text });
  if (msg.type === "jibble-note") await tell(job, { state: "busy", text: msg.text });
  if (msg.type === "jibble-failed") { await endJob(); await tell(job, { state: "failed", text: `${msg.text[0].toUpperCase()}${msg.text.slice(1)}.` }); await front(job.appTab); }
  if (msg.type === "jibble-exported") await finish(job, msg.id);
  return null;
};
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender.tab || (sender.url?.startsWith(APP) ? { id: HIDDEN } : undefined), !!sender.url?.startsWith(chrome.runtime.getURL(""))).then(reply, () => reply(null));
  return true; // the answer comes later
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const run = await getRun();
  if (run && tabId === (run.phase === "app" ? run.appTab : run.payTab)) await stopped("Its tab was closed on the PC, so the run ended.");
  const job = await getJob();
  if (job?.tab !== tabId) return;
  await endJob();
  if (job.early) return;
  tell(job, { state: "failed", text: "The Jibble tab was closed before it finished." });
});
