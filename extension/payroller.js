/* Runs on Payroller. Fills the people on the current page of an Edit pay run
   from the week the timesheet calculator sent.

   It never presses Review. Cards are changed to match the app, people with no
   shifts are excluded and missing people are included. Anything it isn't sure of
   is listed rather than guessed. */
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
  /* Every click goes through here. The cards sit in one big form, and Payroller's
     bins have no type, so to the browser they are submit buttons like Review: a
     plain .click() on one also submits the pay run. Cancelling at the window, after
     Payroller's own handlers have run, keeps the click and drops the submit. */
  const press = (el) => {
    const cancel = (ev) => ev.preventDefault();
    window.addEventListener("click", cancel, { once: true });
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    window.removeEventListener("click", cancel);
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
    let box = name;
    while (box && !box.querySelector('[data-testid^="extra-hours-option-"]')) box = box.parentElement;
    const opt = box && box.querySelector('[data-testid^="extra-hours-option-"][role="combobox"]');
    return { name, hours: at("h"), rate: at("r"), option: (opt?.textContent || "").trim() };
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
  const GONE = "their card left the page while filling";
  const liveCard = (name) => () => cards().find((x) => cardName(x) === name) || fail(GONE);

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
      if (!menu()) { await intoView(opener); press(opener()); }
      const choice = await until(() => menu() && [...document.querySelectorAll('[data-testid^="pay-item-dropdown-"][data-testid*="-item-"]')]
        .map((e) => leaf(e, item)).find(Boolean), 1000);
      if (!choice) continue;
      press(choice);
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
    press(bin);
    if (!(await until(() => count() === before - 1))) fail(`removing a "${heading}" row didn't work`);
  };

  // trigger is a function for the same reason c is.
  const pick = async (trigger, wanted) => {
    const get = () => trigger() || fail(`couldn't find the dropdown for "${wanted}"`);
    const now = () => get().textContent.trim();
    for (let tries = 0; tries < 4 && now() !== wanted; tries++) {
      const list = () => document.getElementById(get().getAttribute("aria-controls"));
      if (!list()) { await intoView(get); press(get()); }
      const option = await until(() => list() && leaf(list(), wanted), 1000);
      if (!option) continue;
      press(option);
      await until(() => now() === wanted, 1500);
    }
    if (now() !== wanted) fail(`couldn't set a dropdown to "${wanted}"`);
  };

  const allowanceCount = (c) => () => allowanceRows(c).length;

  const addAllowance = async (c, kind, option, rate) => {
    const had = new Set(allowanceRows(c).map((r) => r.key));
    await addItem(c, "Allowance", allowanceCount(c));
    const fresh = () => allowanceRows(c).find((r) => !had.has(r.key)) || fail("couldn't find the new allowance row");
    await pick(() => fresh().typeBox, kind);
    await pick(() => fresh().optionBox, option);
    type(fresh().rate, rate);
  };

  /* ---------- making a card match the app ---------- */
  const extraMatches = (c, person) => {
    const ex = extraRows(c);
    return ex.length === person.extra.length && person.extra.every((x, i) =>
      ex[i].name.value === x.name && cents(ex[i].hours.value) === cents(x.hours) &&
      sameRate(ex[i].rate.value, x.rate) && ex[i].option === "Ordinary hours");
  };
  const fixExtra = async (c, person) => {
    if (extraMatches(c, person)) return;
    const count = () => extraRows(c).length;
    while (count()) {
      let box = extraRows(c)[0].name;
      while (box !== c() && !leaf(box, "Extra hours")) box = box.parentElement;
      if (box === c()) fail("couldn't find the Extra hours row to clear");
      await removeRow(box, "Extra hours", count);
    }
    for (const x of person.extra) {
      await addItem(c, "Extra hours", count);
      const row = extraRows(c).pop();
      if (row.option !== "Ordinary hours") fail("the new row isn't set to Ordinary hours");
      type(row.name, x.name);
      type(row.hours, x.hours);
      type(row.rate, x.rate);
    }
  };

  const crossing = (person) => person.km.under > 0 && person.km.over > 0;
  const kmWanted = (person, rates) => {
    const { under, over } = person.km;
    if (crossing(person) || (!under && !over)) return [];
    return over
      ? [{ rate: rates.over, option: KM_TAXED, units: over }]
      : [{ rate: rates.underTaxable, option: KM_TAXED, units: under }, { rate: rates.underExempt, option: KM_EXEMPT, units: under }];
  };
  const kmRows = (c) => allowanceRows(c).filter((r) => r.type === KM_TYPE);
  const isRow = (r, w) => sameRate(r.rate.value, w.rate) && r.option === w.option;
  /* A crossing week needs both halves at once, and no real payslip of one has been
     seen, so its km rows are left exactly as they are. */
  const fixKm = async (c, person, rates, notes) => {
    if (crossing(person)) {
      notes.push(`crosses 5,000km this week: enter ${person.km.under}km at the under rates and ${person.km.over}km at $${rates.over} yourself`);
      return;
    }
    const wanted = kmWanted(person, rates);
    if (!wanted.length) { kmRows(c).forEach((r) => type(r.units, 0)); return; }
    const wrongRow = () => {
      const left = [...wanted];
      return kmRows(c).find((r) => {
        const i = left.findIndex((w) => isRow(r, w));
        if (i < 0) return true;
        left.splice(i, 1);
        return false;
      });
    };
    for (let r = wrongRow(); r; r = wrongRow()) {
      notes.push(`removed a $${r.rate.value} km row that isn't right for them this week`);
      await removeRow(r.box, "Allowance", allowanceCount(c));
    }
    for (const w of wanted) {
      if (!kmRows(c).some((r) => isRow(r, w))) {
        await addAllowance(c, KM_TYPE, w.option, w.rate);
        notes.push(`added a $${w.rate} km row`);
      }
      type((await until(() => kmRows(c).find((r) => isRow(r, w)))).units, w.units);
    }
  };

  const generalRows = (c) => allowanceRows(c).filter((r) => r.type === BREAK_TYPE);
  const fixBreaks = async (c, person, notes) => {
    const wanted = person.breaks.filter((b) => num(b.rate) > 0);
    const sleep = person.sleepovers;
    const drift = (r, b) => Math.abs(num(r.rate.value) - b.rate) / b.rate;
    const known = (r) => [...wanted, sleep].some((k) => sameRate(k.rate, r.rate.value));
    const isOldBreak = (r) => r.option === BREAK_TAX && !known(r) && wanted.some((b) => drift(r, b) <= RATE_DRIFT);

    // Everything recognised starts from 0, so a stale count can't survive. An
    // allowance this doesn't recognise was put there by a person and is kept.
    for (const r of generalRows(c)) {
      if (known(r) || isOldBreak(r)) { if (num(r.units.value) !== 0) type(r.units, 0); }
      else if (num(r.units.value) !== 0) notes.push(`left a $${r.rate.value} allowance alone: check it yourself`);
    }
    for (const b of wanted.filter((k) => k.units)) {
      const mine = () => generalRows(c).find((r) => isRow(r, { rate: b.rate, option: BREAK_TAX }));
      if (!mine()) {
        // A row left at last year's rate is re-rated rather than joined by a second one.
        const old = generalRows(c).filter((r) => isOldBreak(r) && drift(r, b) <= RATE_DRIFT).sort((x, y) => drift(x, b) - drift(y, b))[0];
        if (old) {
          notes.push(`break rate changed from $${old.rate.value} to $${b.rate}`);
          type(old.rate, b.rate);
        } else {
          await addAllowance(c, BREAK_TYPE, BREAK_TAX, b.rate);
          notes.push(`added a $${b.rate} break row`);
        }
      }
      type((await until(mine)).units, b.units);
    }
    if (sleep.units) {
      const row = generalRows(c).find((r) => sameRate(r.rate.value, sleep.rate));
      if (row) type(row.units, sleep.units);
      else notes.push(`${sleep.units} sleepover${sleep.units > 1 ? "s" : ""} at $${sleep.rate} to add yourself`);
    }
  };

  // Rows still at 0 are binned. A crossing person's km rows are the exception:
  // they are waiting to be filled in by hand.
  const emptyRows = (c, person) =>
    allowanceRows(c).filter((r) => num(r.units.value) === 0 && !(r.type === KM_TYPE && crossing(person)));

  /* What, if anything, on the card doesn't match the app. Used both to skip a card
     that is already right and to prove a finished one really is: a figure that
     didn't stick must not be reported as done. */
  const mismatch = (c, person, rates) => {
    if (cents(hourInput(c).value) !== cents(person.hourly.hours)) return "ordinary hours";
    if (!extraMatches(c, person)) return "the extra hours rows";
    if (!crossing(person)) {
      const wanted = kmWanted(person, rates), rows = kmRows(c);
      if (rows.length !== wanted.length || wanted.some((w) => !rows.some((r) => isRow(r, w) && num(r.units.value) === w.units))) return "km";
    }
    const total = (rate, option) => generalRows(c)
      .filter((r) => sameRate(r.rate.value, rate) && (!option || r.option === option))
      .reduce((a, r) => a + num(r.units.value), 0);
    if (person.breaks.some((b) => num(b.rate) > 0 && total(b.rate, BREAK_TAX) !== b.units)) return "breaks";
    if (emptyRows(c, person).length) return "a row left at 0";
    return null;
  };

  const fillCard = async (c, person, rates) => {
    const notes = [];
    const bad = [person.hourly, ...person.extra].find((r) => r.hours && !(num(r.rate) > 0));
    if (bad) return { state: "skipped", notes: [`no rate for ${bad.name || "Hourly"} in the app`] };
    const had = hasFigures(c);
    const right = !mismatch(c, person, rates);
    if (!right) {
      if (cents(hourInput(c).value) !== cents(person.hourly.hours)) type(hourInput(c), person.hourly.hours);
      await fixExtra(c, person);
    }
    // These two also carry the notes about what is left to do by hand, so they
    // run on a card that is already right too, where they change nothing.
    await fixKm(c, person, rates, notes);
    await fixBreaks(c, person, notes);
    for (let r = emptyRows(c, person)[0]; r; r = emptyRows(c, person)[0]) await removeRow(r.box, "Allowance", allowanceCount(c));

    if (!sameRate(rateInput(c).value, person.hourly.rate)) {
      notes.push(`ordinary rate is $${rateInput(c).value} here and $${person.hourly.rate} in the app: not changed`);
    }
    if (person.hourly.standing) notes.push(`includes the standing ${person.hourly.standing}h`);
    if (!(await until(() => !mismatch(c, person, rates), 1500))) fail(`${mismatch(c, person, rates)} didn't come out right`);
    const attention = notes.some((n) => /yourself|not changed/.test(n));
    return { state: attention ? "attention" : right ? "right" : had ? "corrected" : "done", notes };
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

  /* ---------- who is in the pay run ---------- */
  const onPage = (name) => cards().some((x) => cardName(x) === name);
  // By test id, so a card seen at two stops is counted once and two people who
  // share a name are still two.
  const everyone = async () => {
    const found = new Map();
    await sweep(() => { cards().forEach((c) => found.set(c.dataset.testid, cardName(c))); });
    return [...found.values()];
  };

  /* The box that asks "Exclude this employee?". It doesn't say who, so one left
     open from before is cancelled, never confirmed: it could be about anyone. */
  const seen = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const excludeBox = () => {
    const title = [...document.querySelectorAll("*")].find((e) => !e.children.length && e.textContent.trim() === "Exclude this employee" && seen(e));
    let box = title;
    const button = (text) => [...box.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
    while (box && !(button("Proceed") && button("Cancel"))) box = box.parentElement;
    return box ? { proceed: button("Proceed"), cancel: button("Cancel") } : null;
  };

  const exclude = async (name) => {
    const c = liveCard(name);
    const stale = excludeBox();
    if (stale) {
      press(stale.cancel);
      if (!(await until(() => !excludeBox(), 2000))) fail("an Exclude question was already open: press Cancel on it and try again");
    }
    const button = () => c().querySelector('[data-testid^="employee-dropdown-menu-button-"]') || fail("couldn't find their ⋮ menu");
    // Payroller listens on the icon itself, so a click on the box around it does
    // nothing. An svg has no .click().
    const dots = () => button().querySelector("svg") || button();
    /* The menu is drawn outside the card, in a hidden and a visible copy. It is
       found by this card's own number so it can only ever be this person's, and
       the number is read afresh because excluding someone renumbers the rest. */
    const choice = () => {
      const n = button().dataset.testid.split("-").pop();
      return [...document.querySelectorAll(`[data-testid="employee-dropdown-menu-${n}"]`)]
        .map((m) => leaf(m, "Exclude from this pay run"))
        .find((e) => e && seen(e)) || null;
    };
    for (let tries = 0; tries < 4 && !choice(); tries++) {
      await intoView(dots);
      if (choice()) break;
      press(dots());
      await until(choice, 1000);
    }
    press(choice() || fail("their menu didn't offer Exclude from this pay run"));
    const box = await until(excludeBox, 3000);
    if (!box) fail("Payroller didn't ask to confirm excluding them");
    press(box.proceed);
    if (!(await until(() => !excludeBox() && !onPage(name), 6000))) fail("excluding them didn't work");
    // Everyone below moves up and is redrawn; the next person is looked for after that.
    const layout = () => cards().map((x) => cardName(x) + Math.round(x.getBoundingClientRect().top)).join();
    let last = null, still = 0;
    await until(() => { const now = layout(); still = now === last ? still + 1 : 0; last = now; return still >= 4; }, 2000);
  };

  const includeList = () => document.querySelector('[data-testid="employee-dropdown-list"]');
  const toggleInclude = async (open) => {
    if (!!includeList() === open) return;
    press(document.querySelector('[data-testid="include-employees-button"]') || fail("couldn't find Include employee(s)"));
    if (!(await until(() => !!includeList() === open, 2500))) fail("the Include employee(s) list didn't respond");
  };
  // Only ever picks a name already in Payroller's own list. "+ Add a new employee"
  // sits outside that list and is never touched.
  const include = async (person) => {
    await toggleInclude(true);
    const entry = await until(() => [...includeList().querySelectorAll("*")]
      .find((e) => !e.children.length && matchPerson(e.textContent.trim(), week.people) === person), 1500);
    if (!entry) { await toggleInclude(false); return null; }
    const name = entry.textContent.trim();
    press(entry);
    await until(() => onPage(name), 1500);
    await toggleInclude(false);
    if (!onPage(name) && !(await sweep(() => onPage(name)))) fail("adding them to the pay run didn't work");
    return name;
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
    <div class="p"><b>Fill from timesheet</b><div class="w"></div><button class="go">Fill this pay run</button><div class="n" style="margin-top:6px">Keep this tab open and don't scroll while it fills.</div><div class="out"></div></div>`;
  const $ = (q) => root.querySelector(q);
  let week = null, busy = false;

  const LABEL = {
    done: ["ok", "filled"], right: ["ok", "already right"], corrected: ["ok", "corrected to match the app"],
    excluded: ["ok", "excluded, no shifts"], attention: ["warn", "filled, needs a look"],
    skipped: ["warn", "left alone"], failed: ["warn", "stopped part-way: check this person"],
  };
  const newLine = () => { const d = document.createElement("div"); $(".out").append(d); return d; };
  const show = (line, name, res, action) => {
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
    if (action) {
      const btn = document.createElement("button"); btn.className = "s"; btn.textContent = action.label;
      btn.onclick = () => guarded(action.run); line.append(btn);
    }
  };
  // A card can drop out while the list redraws. Every step leaves a right card
  // alone, so finding the person again and starting over can't double anything.
  const attempt = async (job, name) => {
    for (let tries = 0; ; tries++) {
      try { return await job(); } catch (e) {
        if (e.message === GONE && name && tries < 2 && (await sweep(() => onPage(name)))) continue;
        return { state: "failed", notes: [e.message] };
      }
    }
  };

  const works = (p) => p.works !== false;
  const runOne = async (name, line, { mayExclude = true, force = false, added = false } = {}) => {
    const person = matchPerson(name, week.people);
    const again = { label: "Try again", run: () => runOne(name, line, { mayExclude, force, added }) };
    if (!person) return show(line, name, { state: "skipped", notes: ["the timesheet app doesn't know this name"] });
    const c = liveCard(name);
    if (!onPage(name) && !(await sweep(() => onPage(name)))) return show(line, name, { state: "skipped", notes: ["no longer in this pay run"] });
    if (!hourInput(c) || !rateInput(c)) return show(line, name, { state: "skipped", notes: ["open their card first, it is collapsed"] }, again);
    if (!works(person)) {
      // Figures on someone with no shifts may be leave or a payment made on
      // purpose, so taking them out needs a click.
      const other = fields(c).some((i) => !/\.psl\.\d+\.(h|r|eh\.\d+\.\w+|alw\.\d+\.\w+)$/.test(i.name));
      const anyway = { label: "Exclude anyway", run: () => runOne(name, line, { force: true }) };
      if (!force && (hasFigures(c) || other)) return show(line, name, { state: "skipped", notes: ["no shifts this week, but their card has figures on it"] }, anyway);
      if (!force && !mayExclude) return show(line, name, { state: "skipped", notes: ["no shifts this week"] }, anyway);
      const res = await attempt(async () => { await exclude(name); return { state: "excluded", notes: [] }; }, name);
      return show(line, name, res, res.state === "failed" ? anyway : null);
    }
    const res = await attempt(() => fillCard(c, person, week.kmRates), name);
    if (added) res.notes.unshift("added to this pay run");
    show(line, name, res, res.state === "failed" ? again : null);
  };
  // Second lock on the same door: while a fill runs, nothing can submit the pay
  // run, whatever set it off. Review works normally again once it ends.
  window.addEventListener("submit", (ev) => {
    if (!busy) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  const reviewing = () => !!document.querySelector('[data-testid="savePayrun"]');
  // One run at a time: two fills interleaving on the same card would be a mess.
  const guarded = async (job) => {
    if (busy || reviewing()) return;
    busy = true; root.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try { await job(); } finally {
      busy = false; root.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    }
  };
  $(".go").onclick = () => guarded(async () => {
    $(".out").replaceChildren();
    const start = await everyone();
    const there = new Set(start.map((n) => matchPerson(n, week.people)).filter(Boolean));
    const added = new Set();
    for (const p of week.people.filter((x) => works(x) && !there.has(x))) {
      const res = await attempt(async () => {
        const name = await include(p);
        if (!name) return { state: "skipped", notes: ["has shifts, but Payroller has nobody by this name to include"] };
        added.add(name);
        return null;
      });
      if (res) show(newLine(), p.names[0], res);
    }
    const names = added.size ? await everyone() : start;
    // A half-imported week looks like most people not working. Better to ask
    // than to empty the pay run.
    const idle = names.filter((n) => { const p = matchPerson(n, week.people); return p && !works(p); }).length;
    const mayExclude = idle <= names.length / 2;
    for (const name of names) {
      if (reviewing()) { show(newLine(), "Stopped", { state: "failed", notes: ["Payroller moved to the Review screen"] }); break; }
      const line = newLine();
      if (names.filter((n) => n === name).length > 1) { show(line, name, { state: "skipped", notes: ["two people here have this name"] }); continue; }
      await runOne(name, line, { mayExclude, added: added.has(name) });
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
    // The edit cards stay in the page underneath the Review screen, which is
    // told apart by its Save button. Nothing may be changed from there.
    // Payroller's app owns the whole document, so nothing is added to it until an
    // open pay run is on screen: never on the login page or while a page loads.
    const wanted = !!week && cards().length > 0 && !reviewing();
    host.style.display = wanted ? "block" : "none";
    if (wanted && !host.isConnected) document.documentElement.append(host);
    else if (!wanted && host.isConnected) host.remove();
    if (week) $(".w").textContent = `Week ${week.label}, ${week.people.filter(works).length} people worked`;
  };
  const timer = setInterval(refresh, 1000);
  refresh();
})();
