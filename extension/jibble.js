/* Runs on Jibble, and does nothing unless the timesheet app asked for a week: the
   tab has to be the one background.js opened for it. Then it does what Liam does by
   hand: the red Support Beyond, that week's timesheets, Export, Time entries list
   only. It only ever exports. Signing in is left to the person. */
(async () => {
  /* Three organisations are all called Support Beyond. This is the id of the one
     payroll uses, the red one in the middle of Jibble's list. */
  const ORG = "49e03220-3d03-4132-8fc0-5ecdf9698818";
  const ORG_BADGE = ".bg-red-4";

  // The run is done, and there is nothing in here to lose.
  chrome.runtime.onMessage.addListener((msg, sender, reply) => { if (msg.type === "run-over") reply(true); });

  const ask = (msg) => chrome.runtime.sendMessage(msg);
  const job = await ask({ type: "jibble-job" });
  if (!job) return;

  const fail = (msg) => { throw new Error(msg); };
  const until = async (test, ms) => {
    const start = performance.now();
    for (;;) {
      const v = test();
      if (v) return v;
      if (performance.now() - start > ms) return null;
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const button = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const org = () => localStorage.getItem("jibble.authorizedOrganizationId");
  const weekPath = `/timesheets/overview/${job.from}/week`;
  // Remembered by background.js, as each of these reloads the page and this script.
  const once = async (step, msg) => { if (!(await ask({ type: "jibble-step", step }))) fail(msg); };

  const switchOrg = async () => {
    await once("org", "couldn't switch Jibble to the right Support Beyond. Pick the red one yourself, then try again");
    const person = () => document.querySelector('[data-testid="authorized-person"]');
    if (!(await until(() => person() || document.querySelector(".navigation--switcher"), 20000))) fail("couldn't find Jibble's menu");
    const shown = () => person() && person().getBoundingClientRect().width && person().getBoundingClientRect().left >= 0;
    if (!shown()) document.querySelector(".navigation--switcher")?.click();
    if (!(await until(shown, 5000))) fail("couldn't open Jibble's menu");
    person().click();
    const entry = await until(() => [...document.querySelectorAll('.q-item[role="button"]')]
      .find((e) => e.querySelector(ORG_BADGE) && /Support Beyond$/.test(e.textContent.trim())), 5000);
    if (!entry) fail("couldn't find the red Support Beyond in Jibble's list");
    entry.click();
    if (!(await until(() => org() === ORG, 20000))) fail("Jibble didn't change to the right Support Beyond");
    location.assign(weekPath);
  };

  const exportWeek = async () => {
    const panel = () => [...document.querySelectorAll('[data-testid="right-sidebar-title"]')]
      .find((e) => /^Export/.test(e.textContent.trim()))?.closest(".q-card");
    const opener = await until(() => button(document, "Export"), 30000);
    if (!opener) fail("couldn't find Jibble's Export button");
    if (!panel()) opener.click();
    if (!(await until(() => panel()?.querySelector('[data-testid="right-sidebar-confirm-btn"]'), 8000))) fail("Jibble's Export panel didn't open");

    // It opens on "Timesheets list" every time, which has no shift notes in it.
    const tick = (name) => panel().querySelector(`[role="checkbox"][aria-label="${name}"]`) || fail(`couldn't find "${name}" in Jibble's Export panel`);
    const on = (el) => el.getAttribute("aria-checked") === "true";
    for (const [name, want] of [["Time entries list", true], ["Timesheets list", false]]) {
      if (on(tick(name)) !== want) tick(name).click();
      if (!(await until(() => on(tick(name)) === want, 2000))) fail(`couldn't set "${name}" in Jibble's Export panel`);
    }
    const csv = () => panel().querySelectorAll('[role="radio"]')[1] || fail("couldn't find CSV in Jibble's Export panel");
    if (!on(csv())) csv().click();
    if (!(await until(() => on(csv()), 2000))) fail("couldn't choose CSV in Jibble's Export panel");

    const answer = new Promise((done) => {
      window.addEventListener("message", (ev) => {
        if (ev.source === window && ev.origin === location.origin && ev.data?.source === "sb-jibble-hook") done(ev.data);
      });
      setTimeout(() => done(null), 30000);
    });
    const go = panel().querySelector('[data-testid="right-sidebar-confirm-btn"]');
    if (go.textContent.trim() !== "Export") fail("couldn't find the Export button in Jibble's Export panel");
    go.click();
    const got = await answer;
    if (!got) fail("Jibble didn't answer the export");
    if (got.status !== 200 || !got.id) fail(`Jibble refused the export (${got.status})`);

    /* What was really asked for, read off the request itself. Anything extra is a
       filter left on in Jibble, which would quietly leave people or shifts out. */
    const q = Object.fromEntries(new URL(got.url, location.href).searchParams);
    const want = { doIncludeRawTimeEntries: "true", doIncludeRawTimesheets: "false", doIncludeIndividualTimesheets: "false", fileFormat: "Csv", from: job.from, to: job.to };
    const wrong = Object.keys(want).find((k) => q[k] !== want[k]);
    if (wrong) fail(`Jibble exported the wrong thing (${wrong} was ${q[wrong]})`);
    if (got.org !== ORG) fail("that export came from a different Support Beyond");
    const extra = Object.keys(q).find((k) => !(k in want) && k !== "timeFormat" && k !== "durationFormat");
    if (extra) fail(`a filter is switched on in Jibble (${extra}). Clear it, then try again`);
    await ask({ type: "jibble-exported", id: got.id });
  };

  try {
    /* A signed-out visitor is sent to the login page a moment after loading, so that
       is watched for the whole time. Signing in is theirs to do; it may reload the
       page, which starts this again. */
    let told = false;
    const ready = await until(() => {
      const login = /^\/login/.test(location.pathname);
      if (login && !told) { told = true; ask({ type: "jibble-note", text: "Sign in to Jibble and it carries on by itself." }); }
      return !login && org() && document.querySelector(".navigation--switcher, [data-testid='navigation-menu']");
    }, 10 * 60 * 1000);
    if (!ready) fail("nobody signed in, or it didn't finish loading");
    await ask({ type: "jibble-note", text: "Getting the week from Jibble…" });
    if (org() !== ORG) return await switchOrg();
    if (location.pathname !== weekPath) {
      await once("week", "Jibble wouldn't open that week");
      return location.assign(weekPath);
    }
    await exportWeek();
  } catch (e) {
    await ask({ type: "jibble-failed", text: e.message });
  }
})();
