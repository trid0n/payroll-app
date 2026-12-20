/* Runs on Payroller. Fills the people on the current page of an Edit pay run
   from the week the timesheet calculator sent.

   It never presses Review, and never touches a person who already has figures
   unless "Replace" is pressed for that person. Anything it isn't sure of is
   listed rather than guessed. */
(() => {
  const MAX_AGE_MS = 24 * 60 * 60 * 1000;
  const BREAK_TAX = "Subject to tax and super";
  const BREAK_TYPE = "Other - General";
  const KM_TYPE = "Cents per KM";
  const KM_TAXED = "Subject to tax, Exempt from super";
  const KM_EXEMPT = "Exempt from tax and super";
  // An old break rate still within this much of the new one is the same break
  // after a rate change. Wider and one break would be mistaken for the other.
  const RATE_DRIFT = 0.12;

  const num = (v) => parseFloat(v) || 0;
  const cents = (v) => Math.round(num(v) * 100);
  const sameRate = (a, b) => cents(a) === cents(b);
  const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

  /* ---------- waiting and typing ---------- */
  // Polled rather than a fixed sleep: Payroller redraws in its own time.
  const until = async (test, ms = 4000) => {
    const start = performance.now();
    for (;;) {
      const v = test();
      if (v) return v;
      if (performance.now() - start > ms) return null;
      await new Promise((r) => setTimeout(r, 40));
    }
  };
  // Payroller is a React app: assigning .value directly is ignored, so the
  // browser's own setter is used and the events React listens for are fired.
  const nativeSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const type = (input, value) => {
    input.focus({ preventScroll: true });
    nativeSet.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.blur();
  };
  const leaf = (root, text) =>
    [...root.querySelectorAll("*")].filter((e) => !e.children.length && e.textContent.trim() === text).pop() || null;

  /* ---------- reading a card ---------- */
  const cards = () => [...document.querySelectorAll('[data-testid^="employee-payrun-card-"]')];
  const cardName = (c) => (c.querySelector('[data-testid^="employee-name-"]')?.textContent || "").trim();
  const fields = (c) => [...c().querySelectorAll('input[name^="selectedPayRun.psl."]')];
  const field = (c, re) => fields(c).find((i) => re.test(i.name)) || null;
  const hourInput = (c) => field(c, /\.psl\.\d+\.h$/);
  const rateInput = (c) => field(c, /\.psl\.\d+\.r$/);
  const extraRows = (c) => fields(c).filter((i) => /\.eh\.\d+\.n$/.test(i.name)).map((name) => {
    const at = (k) => fields(c).find((i) => i.name === name.name.replace(/\.n$/, "." + k));
    return { name, hours: at("h"), rate: at("r") };
  });
  const allowanceRows = (c) => fields(c).filter((i) => /\.alw\.\d+\.u$/.test(i.name)).map((units) => {
    const box = units.closest('[data-testid="allowance-form"]');
    const trig = (kind) => box && box.querySelector(`[data-testid^="allowance-${kind}-"][role="combobox"]`);
    return {
      box, units, key: units.name,
      rate: fields(c).find((i) => i.name === units.name.replace(/\.u$/, ".r")),
      optionBox: trig("option"), typeBox: trig("type"),
      option: (trig("option")?.textContent || "").trim(), type: (trig("type")?.textContent || "").trim(),
    };
  });
  const hasFigures = (c) =>
    num(hourInput(c).value) !== 0 || extraRows(c).length > 0 || allowanceRows(c).some((r) => num(r.units.value) !== 0);

  /* ---------- acting on a card ---------- */
  /* Payroller takes cards out of the page when they are scrolled away, and closes
     any open menu the moment the page scrolls. So a card is always looked up
     afresh (c is a function, never an element), typing never scrolls, and a menu
     is only opened once its button is in view and has stopped moving. */
  const fail = (msg) => { throw new Error(msg); };
  const liveCard = (name) => () => cards().find((x) => cardName(x) === name) || fail("their card left the page while filling");

  const scroller = () => {
    let el = cards()[0];
    while (el && !(el.scrollHeight > el.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    return el || document.scrollingElement;
  };
  // Steps down the list, calling visit at each stop until it returns something.
  // Chrome stops drawing a page that is not on screen, so cards would never
  // appear: switching tabs pauses the fill instead of breaking it.
  const onScreen = () => until(() => !document.hidden, Infinity);
  const sweep = async (visit) => {
    const box = scroller();
    if (!box) return null;
    box.scrollTop = 0;
    for (let guard = 0; guard < 80; guard++) {
      await onScreen();
      await new Promise((r) => setTimeout(r, 120)); // Payroller draws the cards that came into view
      const v = visit();
      if (v) return v;
      const before = box.scrollTop;
      box.scrollTop = before + box.clientHeight * 0.6;
      if (box.scrollTop <= before + 1) return null;
    }
    return null;
  };
  const intoView = async (get) => {
    await onScreen();
    get().scrollIntoView({ block: "center", behavior: "instant" });
    let last = null, still = 0;
    await until(() => {
      const top = get().getBoundingClientRect().top;
      still = top === last ? still + 1 : 0;
      last = top;
      return still >= 3;
    }, 2000);
  };

  const addItem = async (c, item, count) => {
    const before = count();
    const opener = () => c().querySelector('[data-testid^="pay-item-button-"]') || fail("couldn't find the Pay item button");
    const menu = () => document.querySelector('[data-testid^="pay-item-dropdown-"]');
    for (let tries = 0; tries < 5; tries++) {
      if (count() > before) break; // the last try landed late
      if (!menu()) { await intoView(opener); opener().click(); }
      const choice = await until(() => menu() && [...document.querySelectorAll('[data-testid^="pay-item-dropdown-"][data-testid*="-item-"]')]
        .map((e) => leaf(e, item)).find(Boolean), 1000);
      if (!choice) continue;
      choice.click();
      if (await until(() => count() > before, 2000)) break;
    }
    if (count() !== before + 1) fail(`adding "${item}" didn't work`);
  };

  // The bin sits beside the row's heading. Finding it through the heading matters:
  // the dropdown arrow in the same row is also a button.
  const removeRow = async (box, heading, count) => {
    const before = count();
    const h = leaf(box, heading);
    const bin = h && h.parentElement.querySelector("button");
    if (!bin || bin.getAttribute("aria-label") === "Toggle options") fail(`couldn't find the bin for a "${heading}" row`);
    bin.click();
    if (!(await until(() => count() === before - 1))) fail(`removing a "${heading}" row didn't work`);
  };

  // trigger is a function for the same reason c is.
  const pick = async (trigger, wanted) => {
    const get = () => trigger() || fail(`couldn't find the dropdown for "${wanted}"`);
    const now = () => get().textContent.trim();
    for (let tries = 0; tries < 4 && now() !== wanted; tries++) {
      const list = () => document.getElementById(get().getAttribute("aria-controls"));
      if (!list()) { await intoView(get); get().click(); }
      const option = await until(() => list() && leaf(list(), wanted), 1000);
      if (!option) continue;
      option.click();
      await until(() => now() === wanted, 1500);
    }
    if (now() !== wanted) fail(`couldn't set a dropdown to "${wanted}"`);
  };

  const clearCard = async (c) => {
    while (extraRows(c).length) {
      let box = extraRows(c)[0].name;
      while (box !== c() && !leaf(box, "Extra hours")) box = box.parentElement;
      if (box === c()) fail("couldn't find the Extra hours row to clear");
      await removeRow(box, "Extra hours", () => extraRows(c).length);
    }
    type(hourInput(c), 0);
    allowanceRows(c).forEach((r) => { if (num(r.units.value) !== 0) type(r.units, 0); });
  };

  /* Km is only ever filled into rows that are already exactly right. The rows
     carry the tax treatment, so a wrong set is a decision for a person. */
  const planKm = (c, person, kmRates) => {
    const { under, over } = person.km;
    if (!under && !over) return { set: [] };
    if (under && over) return { note: `crosses 5,000km this week: enter ${under}km at the under rates and ${over}km at $${kmRates.over} yourself` };
    const wanted = over
      ? [{ rate: kmRates.over, option: KM_TAXED }]
      : [{ rate: kmRates.underTaxable, option: KM_TAXED }, { rate: kmRates.underExempt, option: KM_EXEMPT }];
    const rows = allowanceRows(c).filter((r) => r.type === KM_TYPE);
    const set = wanted.map((w) => rows.find((r) => sameRate(r.rate.value, w.rate) && r.option === w.option));
    if (rows.length !== wanted.length || set.some((r) => !r)) {
      return { note: `${under + over}km not entered: expected km rows at ${wanted.map((w) => "$" + w.rate).join(" and ")}, Payroller has ${rows.map((r) => "$" + r.rate.value).join(" and ") || "none"}` };
    }
    return { set: set.map((r) => ({ key: r.key, units: under || over })) };
  };

  const fillBreaks = async (c, person, notes) => {
    const general = () => allowanceRows(c).filter((r) => r.type === BREAK_TYPE);
    const count = () => allowanceRows(c).length;
    const wanted = person.breaks.filter((b) => num(b.rate) > 0);
    const known = [...wanted.map((b) => b.rate), person.sleepovers.rate];

    // A row left at last year's rate is re-rated rather than joined by a second one.
    for (const b of wanted) {
      if (general().some((r) => sameRate(r.rate.value, b.rate))) continue;
      const stale = general()
        .filter((r) => r.option === BREAK_TAX && num(r.units.value) === 0 && !known.some((k) => sameRate(k, r.rate.value)))
        .filter((r) => Math.abs(num(r.rate.value) - b.rate) / b.rate <= RATE_DRIFT)
        .sort((x, y) => Math.abs(num(x.rate.value) - b.rate) - Math.abs(num(y.rate.value) - b.rate))[0];
      if (!stale) continue;
      notes.push(`break rate changed from $${stale.rate.value} to $${b.rate}`);
      type(stale.rate, b.rate);
    }
    for (const b of wanted) {
      const mine = () => general().filter((r) => sameRate(r.rate.value, b.rate) && r.option === BREAK_TAX);
      // Spare copies of a break row, usually left over from an earlier fill.
      while (mine().length > 1) {
        const spare = mine().pop();
        if (num(spare.units.value) !== 0) fail(`two $${b.rate} break rows both have units`);
        await removeRow(spare.box, "Allowance", count);
      }
      if (!b.units) continue;
      if (!mine().length) {
        const had = new Set(allowanceRows(c).map((r) => r.key));
        await addItem(c, "Allowance", count);
        const fresh = () => allowanceRows(c).find((r) => !had.has(r.key)) || fail("couldn't find the new break row");
        await pick(() => fresh().typeBox, BREAK_TYPE);
        await pick(() => fresh().optionBox, BREAK_TAX);
        type(fresh().rate, b.rate);
        notes.push(`added a $${b.rate} break row`);
      }
      type((await until(() => mine()[0])) .units, b.units);
    }
  };

  const fillCard = async (c, person, week, replace) => {
    const notes = [];
    const bad = [person.hourly, ...person.extra].find((r) => r.hours && !(num(r.rate) > 0));
    if (bad) return { state: "skipped", notes: [`no rate for ${bad.name || "Hourly"} in the app`] };
    if (hasFigures(c)) {
      if (!replace) return { state: "has-figures", notes: ["already has figures, left alone"] };
      await clearCard(c);
    }
    const km = planKm(c, person, week.kmRates);

    type(hourInput(c), person.hourly.hours);
    if (!sameRate(rateInput(c).value, person.hourly.rate)) {
      notes.push(`ordinary rate is $${rateInput(c).value} here and $${person.hourly.rate} in the app: not changed`);
    }
    if (person.hourly.standing) notes.push(`includes the standing ${person.hourly.standing}h`);

    for (const x of person.extra) {
      await addItem(c, "Extra hours", () => extraRows(c).length);
      const row = extraRows(c).pop();
      const opt = [...c().querySelectorAll('[data-testid^="extra-hours-option-"][role="combobox"]')].pop();
      if (!opt || opt.textContent.trim() !== "Ordinary hours") fail("the new row isn't set to Ordinary hours");
      type(row.name, x.name);
      type(row.hours, x.hours);
      type(row.rate, x.rate);
    }
    if (km.note) notes.push(km.note);
    for (const s of km.set || []) type(fields(c).find((i) => i.name === s.key), s.units);
    await fillBreaks(c, person, notes);

    const sleep = person.sleepovers;
    if (sleep.units) {
      const row = allowanceRows(c).find((r) => r.type === BREAK_TYPE && sameRate(r.rate.value, sleep.rate));
      if (row) type(row.units, sleep.units);
      else notes.push(`${sleep.units} sleepover${sleep.units > 1 ? "s" : ""} at $${sleep.rate} to add yourself`);
    }

    // Read everything back off the page: a figure that didn't stick must not
    // be reported as done.
    const wrong = () => {
      if (cents(hourInput(c).value) !== cents(person.hourly.hours)) return "ordinary hours";
      const ex = extraRows(c);
      if (ex.length !== person.extra.length) return "the number of extra hours rows";
      const off = person.extra.find((x, i) =>
        ex[i].name.value !== x.name || cents(ex[i].hours.value) !== cents(x.hours) || !sameRate(ex[i].rate.value, x.rate));
      if (off) return off.name;
      if ((km.set || []).some((s) => num(fields(c).find((i) => i.name === s.key)?.value) !== s.units)) return "km";
      const b = person.breaks.find((k) => k.units &&
        allowanceRows(c).filter((r) => r.type === BREAK_TYPE && r.option === BREAK_TAX && sameRate(r.rate.value, k.rate))
          .reduce((a, r) => a + num(r.units.value), 0) !== k.units);
      return b ? "breaks" : null;
    };
    if (!(await until(() => !wrong(), 1500))) fail(`${wrong()} didn't come out right`);
    const attention = !!km.note || notes.some((n) => /yourself|not changed/.test(n));
    return { state: attention ? "attention" : "done", notes };
  };

  /* The app's own order: full name or alias first, then a lone first name that is
     an alias ("tristen"). Two people matching is treated as nobody matching. */
  const matchPerson = (name, people) => {
    const s = slug(name);
    const full = people.filter((p) => p.names.some((n) => slug(n) === s));
    if (full.length) return full.length === 1 ? full[0] : null;
    const first = s.split("-")[0];
    const byFirst = people.filter((p) => p.names.some((n) => slug(n) === first));
    return byFirst.length === 1 ? byFirst[0] : null;
  };

  /* ---------- the panel ---------- */
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:16px;bottom:16px;z-index:2147483000;display:none";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      .p { width: 330px; max-height: 70vh; overflow: auto; box-sizing: border-box; background: #fff; color: #111827;
           border: 1px solid #d1d5db; border-radius: 14px; padding: 14px; font: 13px/1.45 system-ui, sans-serif; box-shadow: 0 8px 28px #0002 }
      .w { color: #4b5563; margin: 2px 0 10px }
      button { font: inherit; font-weight: 600; cursor: pointer; border-radius: 9px; border: 1px solid #2a5fa8; background: #2a5fa8; color: #fff; padding: 8px 14px }
      button:disabled { opacity: .5; cursor: default }
      .s { padding: 2px 8px; background: #fff; color: #2a5fa8; font-size: 12px; margin-top: 4px }
      .r { border-top: 1px solid #e5e7eb; padding: 7px 0 } .r:first-child { margin-top: 12px }
      .n { color: #4b5563; font-size: 12px } .ok { color: #1e7a4a } .warn { color: #b5502e }
    </style>
    <div class="p"><b>Fill from timesheet</b><div class="w"></div><button class="go">Fill this page</button><div class="n" style="margin-top:6px">Keep this tab open and don't scroll while it fills.</div><div class="out"></div></div>`;
  const $ = (q) => root.querySelector(q);
  let week = null, busy = false;

  const LABEL = {
    done: ["ok", "filled"], attention: ["warn", "filled, needs a look"], "has-figures": ["warn", "skipped"],
    skipped: ["warn", "skipped"], failed: ["warn", "stopped part-way: check this person"],
  };
  const show = (line, name, res, again) => {
    const [cls, text] = LABEL[res.state];
    line.className = "r";
    line.replaceChildren();
    const head = document.createElement("div");
    const b = document.createElement("b"); b.textContent = name + " ";
    const st = document.createElement("span"); st.className = cls; st.textContent = text;
    head.append(b, st); line.append(head);
    for (const n of res.notes) {
      const d = document.createElement("div"); d.className = "n"; d.textContent = n; line.append(d);
    }
    if (again) {
      const btn = document.createElement("button"); btn.className = "s"; btn.textContent = "Replace figures";
      btn.onclick = again; line.append(btn);
    }
  };

  const runOne = async (name, line, replace) => {
    const c = liveCard(name);
    const here = (await until(() => cards().some((x) => cardName(x) === name), 300)) ||
      (await sweep(() => cards().some((x) => cardName(x) === name)));
    const person = matchPerson(name, week.people);
    let res;
    if (!here) res = { state: "skipped", notes: ["no longer on this page"] };
    else if (!person) res = { state: "skipped", notes: ["no hours for this name in the week you sent"] };
    else if (!hourInput(c) || !rateInput(c)) res = { state: "skipped", notes: ["open their card first, it is collapsed"] };
    else {
      try { res = await fillCard(c, person, week, replace); }
      catch (e) { res = { state: "failed", notes: [e.message] }; }
    }
    const canReplace = person && (res.state === "has-figures" || res.state === "failed");
    show(line, name, res, canReplace ? () => guarded(() => runOne(name, line, true)) : null);
  };
  // One run at a time: two fills interleaving on the same card would be a mess.
  const guarded = async (job) => {
    if (busy) return;
    busy = true; root.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try { await job(); } finally {
      busy = false; root.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    }
  };
  $(".go").onclick = () => guarded(async () => {
    const out = $(".out"); out.replaceChildren();
    const names = [];
    // By test id, so a card seen at two stops is counted once and two people
    // who share a name are still two.
    const found = new Map();
    await sweep(() => { cards().forEach((c) => found.set(c.dataset.testid, cardName(c))); });
    names.push(...found.values());
    for (const name of names) {
      const line = document.createElement("div"); out.append(line);
      if (names.filter((n) => n === name).length > 1) { show(line, name, { state: "skipped", notes: ["two people here have this name"] }); continue; }
      await runOne(name, line, false);
    }
  });

  const refresh = async () => {
    if (busy) return;
    let stored;
    try { stored = (await chrome.storage.local.get("week")).week; }
    catch (e) { clearInterval(timer); host.remove(); return; } // extension reloaded
    // Last week's figures must never be one click away from this week's pay run.
    if (stored && Date.now() - stored.sentAt > MAX_AGE_MS) { await chrome.storage.local.remove("week"); stored = null; }
    if (stored?.sentAt !== week?.sentAt) $(".out").replaceChildren();
    week = stored || null;
    host.style.display = week && cards().length ? "block" : "none";
    if (week) $(".w").textContent = `Week ${week.label}, ${week.people.length} people`;
  };
  document.documentElement.append(host);
  const timer = setInterval(refresh, 1000);
  refresh();
})();
