/* Runs on Payroller. Fills the people on the current page of an Edit pay run
   from the week the timesheet calculator sent.

   Cards are changed to match the app, people with no shifts are excluded and
   missing people are included. Only problems and unusual changes are listed. With
   no problems it presses Review, then Save. Never "Save and send payslips". */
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
  // Exact, to the five decimals Payroller holds: 21.80998 is not 21.81 (Liam).
  const five = (v) => Math.round(num(v) * 1e5);
  const sameRate = (a, b) => five(a) === five(b);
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

  /* ---------- going easy on Payroller ---------- */
  /* Payroller has blocked this connection once, answering with status 430. So the
     requests its page makes are watched: when they bunch up the fill waits, and at
     the first refusal it stops for good rather than pushing on. */
  const CALM = { requests: 15, per: 10000 };
  const PERSON_GAP_MS = 600;
  const EASE_MS = 60000;
  let sent = [], refused = 0, total = 0, where = "", lastMinute = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const u = new URL(e.name);
      if (!/(^|\.)payroller\.com\.au$/.test(u.hostname) || /^\/(_next\/)?static\//.test(u.pathname)) continue;
      const now = performance.now();
      total++; sent.push(now);
      lastMinute = [...lastMinute.filter((t) => now - t < 60000), now];
      if (!refused && (e.responseStatus === 429 || e.responseStatus === 430)) {
        refused = e.responseStatus;
        // To learn what the limit really is. Anything that could identify somebody is left out.
        const page = u.pathname.split("/").map((p) => (/\d|.{25}/.test(p) && !/^v\d$/.test(p) ? "…" : p)).join("/");
        where = `Refused: ${u.hostname.split(".")[0]}${page}, after ${lastMinute.filter((t) => now - t < 10000).length} requests in 10 seconds and ${lastMinute.length} in a minute.`;
      }
    }
  }).observe({ type: "resource" });
  const stopIfRefused = () => {
    if (refused) throw Object.assign(new Error(`Payroller started refusing requests (${refused}). Leave it alone for a while before trying again`), { halt: true });
  };
  const pace = async () => {
    await until(() => {
      sent = sent.filter((t) => performance.now() - t < CALM.per);
      return refused || sent.length < CALM.requests;
    }, 60000);
    stopIfRefused();
  };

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
  // Not hidden isn't enough: behind the app on the PC it can say so and still draw only now and then,
  // which once left 7 people out. So it waits for the page to have really been drawn.
  const painted = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const onScreen = async () => {
    const stuck = setTimeout(() => ask({ type: "run-front" }), 4000);
    try { await untilShown(); await painted(); } finally { clearTimeout(stuck); }
  };
  const untilShown = async () => {
    if (!document.hidden) return;
    const slow = setTimeout(() => note("Paused: Payroller's page isn't showing on the PC. It may be locked, or have another window on top."), 15000);
    await until(() => !document.hidden, Infinity);
    clearTimeout(slow);
  };
  // Payroller draws the cards that came into view in its own time, and on a slow
  // moment a fixed wait skipped people. So: until a card is across the middle of the
  // list and the set of cards has stopped changing.
  const drawn = async (box) => {
    const r = box === document.scrollingElement ? { top: 0, bottom: innerHeight } : box.getBoundingClientRect();
    const mid = (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2;
    let last = null, since = 0;
    await until(() => {
      const now = cards().map((c) => c.dataset.testid + cardName(c)).join();
      if (now !== last) { last = now; since = performance.now(); }
      const there = cards().some((c) => { const b = c.getBoundingClientRect(); return b.top <= mid && b.bottom >= mid; });
      return there && performance.now() - since > 120;
    }, 2000);
  };
  const sweep = async (visit) => {
    await onScreen();
    // The list can't be scrolled until Payroller has measured it, and picked too early the search ends at the first few people.
    await until(() => scroller() && scroller() !== document.scrollingElement, 1500);
    const box = scroller();
    if (!box) return null;
    box.scrollTop = 0;
    for (let guard = 0; guard < 80; guard++) {
      await onScreen();
      await drawn(box);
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
    await pace();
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
    await pace();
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

  // What a card pays that the app keeps track of, and anything else on it that isn't 0, in words.
  const TRACKED = /\.psl\.\d+\.(h|r|eh\.\d+\.\w+|alw\.\d+\.\w+)$/;
  const paysTracked = (c) => [
    ...(num(hourInput(c).value) ? [`${hourInput(c).value} ordinary hours`] : []),
    ...extraRows(c).filter((r) => num(r.hours.value)).map((r) => `${r.hours.value}h ${r.name.value}`),
    ...allowanceRows(c).filter((r) => num(r.units.value) && (r.type === BREAK_TYPE || r.type === KM_TYPE)).map((r) => `${r.units.value} x $${r.rate.value}`),
  ];
  const paysOther = (c) => [
    ...untracked(c).map((r) => `${r.type} ${r.units.value} x $${r.rate.value}`),
    ...fields(c).filter((i) => !TRACKED.test(i.name) && num(i.value)).map((i) => `"${i.name.replace(/^.*?\.psl\.\d+\./, "")}" ${i.value}`),
  ];

  const crossing = (person) => person.km.under > 0 && person.km.over > 0;
  const kmWanted = (person, rates) => {
    const { under, over } = person.km;
    // A week that crosses 5,000km has both halves, so all three rows.
    return [
      { rate: rates.underTaxable, option: KM_TAXED, units: under },
      { rate: rates.underExempt, option: KM_EXEMPT, units: under },
      { rate: rates.over, option: KM_TAXED, units: over },
    ].filter((w) => w.units > 0);
  };
  const kmRows = (c) => allowanceRows(c).filter((r) => r.type === KM_TYPE);
  const isRow = (r, w) => sameRate(r.rate.value, w.rate) && r.option === w.option;
  const fixKm = async (c, person, rates, notes) => {
    // Said, not asked: the app's split is to be trusted (Liam).
    if (crossing(person)) notes.push(`crosses 5,000km this week, so ${person.km.under}km at the under rates and ${person.km.over}km at $${rates.over}`);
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
      await removeRow(r.box, "Allowance", allowanceCount(c));
    }
    for (const w of wanted) {
      if (!kmRows(c).some((r) => isRow(r, w))) await addAllowance(c, KM_TYPE, w.option, w.rate);
      type((await until(() => kmRows(c).find((r) => isRow(r, w)))).units, w.units);
    }
  };

  const generalRows = (c) => allowanceRows(c).filter((r) => r.type === BREAK_TYPE);
  const untracked = (c) => allowanceRows(c).filter((r) => r.type !== BREAK_TYPE && r.type !== KM_TYPE && num(r.units.value) !== 0);
  const fixBreaks = async (c, person, notes) => {
    const wanted = person.breaks.filter((b) => num(b.rate) > 0);
    const sleep = person.sleepovers;
    const drift = (r, b) => Math.abs(num(r.rate.value) - b.rate) / b.rate;
    const nearSleep = (r) => Math.abs(num(r.rate.value) - sleep.rate) < 0.01; // the same rate, held oddly
    const known = (r) => nearSleep(r) || wanted.some((k) => sameRate(k.rate, r.rate.value));
    const isOldBreak = (r) => r.option === BREAK_TAX && !known(r) && wanted.some((b) => drift(r, b) <= RATE_DRIFT);

    const stranger = () => generalRows(c).find((r) => num(r.units.value) !== 0 && !known(r) && !isOldBreak(r));
    for (let r = stranger(); r; r = stranger()) {
      notes.push(`removed ${r.units.value} x $${r.rate.value} allowance the app doesn't have`);
      await removeRow(r.box, "Allowance", allowanceCount(c));
    }
    // Types the app has no figure for (laundry and so on) can't differ from it.
    for (const r of untracked(c)) notes.push(`left ${r.units.value} x $${r.rate.value} "${r.type}" alone, the app doesn't track those: check it`);
    // Everything recognised starts from 0, so a stale count can't survive.
    for (const r of generalRows(c)) if (num(r.units.value) !== 0) type(r.units, 0);
    for (const b of wanted.filter((k) => k.units)) {
      const mine = () => generalRows(c).find((r) => isRow(r, { rate: b.rate, option: BREAK_TAX }));
      if (!mine()) {
        // A row left at last year's rate is re-rated rather than joined by a second one.
        const old = generalRows(c).filter((r) => isOldBreak(r) && drift(r, b) <= RATE_DRIFT).sort((x, y) => drift(x, b) - drift(y, b))[0];
        if (old) type(old.rate, b.rate);
        else await addAllowance(c, BREAK_TYPE, BREAK_TAX, b.rate);
      }
      type((await until(mine)).units, b.units);
    }
    if (sleep.units) {
      const mine = () => generalRows(c).find((r) => sameRate(r.rate.value, sleep.rate));
      const odd = !mine() && generalRows(c).find(nearSleep);
      if (odd) type(odd.rate, sleep.rate);
      else if (!mine()) {
        // Taxed the way breaks are. Nobody has confirmed that for sleepovers, so it
        // is agreed to before saving.
        await addAllowance(c, BREAK_TYPE, BREAK_TAX, sleep.rate);
        notes.push(`added ${sleep.units} x $${sleep.rate} sleepover as "${BREAK_TAX}", is that right?`);
      }
      type((await until(mine)).units, sleep.units);
    }
  };

  const emptyRows = (c) => allowanceRows(c).filter((r) => num(r.units.value) === 0);

  // A missing rate in the app is not a rate of $0 to copy across.
  const rateDiffers = (c, person) => num(person.hourly.rate) > 0 && !sameRate(rateInput(c).value, person.hourly.rate);

  /* What, if anything, on the card doesn't match the app. Used both to skip a card
     that is already right and to prove a finished one really is: a figure that
     didn't stick must not be reported as done. */
  const mismatch = (c, person, rates) => {
    if (cents(hourInput(c).value) !== cents(person.hourly.hours)) return "ordinary hours";
    if (rateDiffers(c, person)) return "the ordinary rate";
    if (!extraMatches(c, person)) return "the extra hours rows";
    const wanted = kmWanted(person, rates), rows = kmRows(c);
    if (rows.length !== wanted.length || wanted.some((w) => !rows.some((r) => isRow(r, w) && num(r.units.value) === w.units))) return "km";
    const total = (rate, option) => generalRows(c)
      .filter((r) => sameRate(r.rate.value, rate) && (!option || r.option === option))
      .reduce((a, r) => a + num(r.units.value), 0);
    if (person.breaks.some((b) => num(b.rate) > 0 && total(b.rate, BREAK_TAX) !== b.units)) return "breaks";
    if (person.sleepovers.units && total(person.sleepovers.rate) !== person.sleepovers.units) return "sleepovers";
    const all = generalRows(c).reduce((a, r) => a + num(r.units.value), 0);
    if (all !== person.breaks.reduce((a, b) => a + b.units, person.sleepovers.units)) return "the allowances";
    if (emptyRows(c).length) return "a row left at 0";
    return null;
  };

  /* The same comparison in words, for a pay run that is already there: every figure that
     differs, with what it is and what it should be. Rows at 0 pay nothing, and the order of
     the rows makes no odds, so neither is worth saving a finished pay run again for. */
  const differences = (c, person, rates) => {
    const have = new Map(), want = new Map();
    const add = (to, label, units) => { if (units) to.set(label, Math.round(((to.get(label) || 0) + units) * 100) / 100); };
    const usd = (r) => (sameRate(r, cents(r) / 100) ? `$${(cents(r) / 100).toFixed(2)}` : `$${five(r) / 1e5}`);
    const allowed = [...person.breaks, person.sleepovers].map((a) => a.rate);
    const rate = (r, list) => usd(list.find((x) => sameRate(x, r)) ?? r);
    add(have, "ordinary hours", num(hourInput(c).value)); add(want, "ordinary hours", num(person.hourly.hours));
    const extraRates = person.extra.map((x) => x.rate), kmRates = [rates.underTaxable, rates.underExempt, rates.over];
    for (const r of extraRows(c)) add(have, `${r.name.value || "unnamed"} hours at ${rate(r.rate.value, extraRates)}${r.option === "Ordinary hours" ? "" : ` (${r.option})`}`, num(r.hours.value));
    for (const x of person.extra) add(want, `${x.name} hours at ${rate(x.rate, extraRates)}`, num(x.hours));
    for (const r of kmRows(c)) add(have, `km at ${rate(r.rate.value, kmRates)}${r.option === (sameRate(r.rate.value, rates.underExempt) ? KM_EXEMPT : KM_TAXED) ? "" : ` (${r.option})`}`, num(r.units.value));
    for (const w of kmWanted(person, rates)) add(want, `km at ${rate(w.rate, kmRates)}`, w.units);
    for (const r of generalRows(c)) {
      const sleep = person.sleepovers.units && sameRate(r.rate.value, person.sleepovers.rate); // its tax option isn't known for sure
      add(have, `allowance at ${rate(r.rate.value, allowed)}${sleep || r.option === BREAK_TAX ? "" : ` (${r.option})`}`, num(r.units.value));
    }
    for (const a of [...person.breaks, person.sleepovers]) add(want, `allowance at ${rate(a.rate, allowed)}`, a.units);
    const out = [...new Set([...want.keys(), ...have.keys()])].filter((k) => have.get(k) !== want.get(k)).map((k) => `${k} from ${have.get(k) || 0} to ${want.get(k) || 0}`);
    if (rateDiffers(c, person)) out.push(`ordinary rate from ${usd(rateInput(c).value)} to ${usd(person.hourly.rate)}`);
    return out;
  };

  // In a week the ATO already has, a few hundredths of an hour isn't worth lodging again for (Liam):
  // hours only, under 0.05 all up for the person. Anything else about them still counts.
  const closeEnough = (off) => {
    const gaps = off.map((d) => d.match(/^(?!km |allowance ).*\bhours\b.* from ([\d.]+) to ([\d.]+)$/));
    return lodged && off.length > 0 && gaps.every(Boolean) && gaps.reduce((a, m) => a + Math.abs(cents(m[1]) - cents(m[2])), 0) < 5;
  };

  const fillCard = async (c, person, rates) => {
    const notes = [];
    const allowances = [...person.breaks, person.sleepovers].map((a) => ({ name: "a break or sleepover", hours: a.units, rate: a.rate }));
    const bad = [person.hourly, ...person.extra, ...allowances].find((r) => r.hours && !(num(r.rate) > 0));
    if (bad) return { state: "skipped", stuck: true, notes: [`no rate for ${bad.name || "Hourly"} in the app. Set it on the Edit Rates tab, then start again`] };
    if (mismatch(c, person, rates)) {
      if (cents(hourInput(c).value) !== cents(person.hourly.hours)) type(hourInput(c), person.hourly.hours);
      await fixExtra(c, person);
    }
    const newRate = rateDiffers(c, person);
    if (newRate) {
      notes.push(`ordinary rate changed from $${rateInput(c).value} to $${person.hourly.rate}`);
      type(rateInput(c), person.hourly.rate);
    }
    // These two also carry the notes about what to look at, so they run on a card
    // that is already right too, where they change nothing.
    await fixKm(c, person, rates, notes);
    await fixBreaks(c, person, notes);
    for (let r = emptyRows(c)[0]; r; r = emptyRows(c)[0]) await removeRow(r.box, "Allowance", allowanceCount(c));

    // Sent by an app page from before flatTax: settleTax can't do it, so a person must.
    if (person.taxByHand && !person.flatTax) notes.push("worked this week, so her 40% tax has to be set before saving: check it");
    if (!(await until(() => !mismatch(c, person, rates), 1500))) fail(`${mismatch(c, person, rates)} didn't come out right`);
    const attention = notes.some((n) => /check it$/.test(n));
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
  const includeButton = () => document.querySelector('[data-testid="include-employees-button"]') || fail("couldn't find Include employee(s)");
  // Payroller switches the button off while it is adding somebody, and a press then does nothing at all.
  const addingDone = async () => { if (!(await until(() => !includeButton().disabled, 20000))) fail("Payroller took too long adding somebody"); };
  const toggleInclude = async (open) => {
    for (let tries = 0; tries < 3; tries++) {
      await addingDone();
      if (!!includeList() === open) return;
      press(includeButton());
      if (await until(() => !!includeList() === open, 2500)) return;
    }
    fail("the Include employee(s) list didn't respond");
  };
  // Only ever picks a name already in Payroller's own list. "+ Add a new employee"
  // sits outside that list and is never touched.
  const include = async (person) => {
    // Pressing a name that is already in takes them out again, so a second try looks for them first.
    const already = (await everyone()).find((n) => matchPerson(n, week.people) === person);
    if (already) return already;
    await toggleInclude(true);
    const entry = await until(() => [...includeList().querySelectorAll("*")]
      .find((e) => !e.children.length && matchPerson(e.textContent.trim(), week.people) === person), 1500);
    if (!entry) { await toggleInclude(false); return null; }
    const name = entry.textContent.trim();
    press(entry);
    await until(() => includeButton().disabled || onPage(name), 1500);
    await toggleInclude(false); // waits for them to have been added
    if (!onPage(name) && !(await sweep(() => onPage(name)))) fail("adding them to the pay run didn't work");
    return name;
  };

  /* ---------- checking, then saving ---------- */
  const PERIOD = /^(\d{1,2} [A-Z][a-z]{2} \d{4}) - (\d{1,2} [A-Z][a-z]{2} \d{4})$/;
  const iso = (text) => {
    const [d, m, y] = text.split(" ");
    const month = "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(m) / 3 + 1;
    return `${y}-${String(month).padStart(2, "0")}-${d.padStart(2, "0")}`;
  };
  // The periods ("12 Dec 2026 - 18 Dec 2026") shown anywhere inside root.
  const periods = (root) => [...root.querySelectorAll("*")].filter((e) => !e.children.length)
    .map((e) => PERIOD.exec(e.textContent.trim())).filter(Boolean).map((m) => ({ text: m[0], from: iso(m[1]), to: iso(m[2]) }));
  const coversWeek = (p) => p.from <= week.dateFrom && week.dateTo <= p.to && (!week.payWeekEnd || p.to === week.payWeekEnd);
  let reviewGross = null; // "$11,767.52", as the Review screen had it

  /* The pay runs list. A row is "Ending 18 Dec 2026", the payment date, the money and a
     status: "Saved" once it is finished with here, "STP Reported" once lodged. */
  const payRows = () => [...document.querySelectorAll('[data-testid^="payroll-row-"]')].map((row) => {
    const cells = [...row.querySelectorAll("td")].map((c) => c.textContent.trim());
    const m = /Ending (\d{1,2} [A-Z][a-z]{2} \d{4})/.exec(cells[0]);
    return { row, cells, ending: m && iso(m[1]), status: cells.filter(Boolean).pop() || "" };
  });

  // Read once more, top to bottom, after everything has been typed: correcting a
  // later person must not have disturbed an earlier one.
  const recheck = async () => {
    const read = new Map();
    await sweep(() => { cards().forEach((card) => {
      const id = card.dataset.testid, name = cardName(card);
      if (read.has(id)) return;
      const person = matchPerson(name, week.people);
      let wrong = null;
      if (person && !works(person) && leaveIdle && !idlePaid(() => card)) wrong = null;
      else if (!person || !works(person)) wrong = "shouldn't be in this pay run";
      else try { const off = mismatch(() => card, person, week.kmRates); if (off && !closeEnough(differences(() => card, person, week.kmRates))) wrong = `${off} didn't stay right`; } catch (e) { wrong = "couldn't be read back"; }
      read.set(id, { name, person, wrong });
    }); });
    const all = [...read.values()];
    for (const p of week.people.filter(works)) {
      const n = all.filter((r) => r.person === p).length;
      if (n !== 1) all.push({ name: p.names[0], person: p, twice: n > 1, missing: !n, wrong: n ? "is in this pay run twice" : "is missing from this pay run" });
    }
    return all.filter((r) => r.wrong);
  };

  /* Reads a pay run that is already there against the app, changing nothing. One line per
     person who differs. pay is what the View screen says the flat-tax person was paid. */
  const checkExisting = async (pay) => {
    const read = new Map(), asides = [];
    await sweep(() => { cards().forEach((card) => {
      const id = card.dataset.testid, name = cardName(card);
      if (read.has(id)) return;
      const person = matchPerson(name, week.people);
      let off;
      if (!person) off = ["the timesheet app doesn't know this name"];
      else if (!works(person)) {
        // Being on the list at nothing pays nothing. A payment the app doesn't track was put there by a person.
        try {
          const paid = paysTracked(() => card), other = paysOther(() => card);
          off = paid.length ? [`no shifts, but paid ${paid.join(", ")}`] : [];
          if (!paid.length && other.length) asides.push(`${name}: no shifts, but their card has ${other.join(", ")}`);
        } catch (e) { off = ["couldn't be read"]; }
      }
      else try {
        off = differences(() => card, person, week.kmRates);
        if (closeEnough(off)) { asides.push(`${name}: close enough, ${off.map((d) => d.replace(/ from (\S+) to (\S+)$/, " $1 and Jibble has $2")).join(", ")}`); off = []; }
      } catch (e) { off = ["couldn't be read"]; }
      read.set(id, { name, person, off });
    }); });
    const all = [...read.values()];
    for (const p of week.people.filter(works)) {
      const n = all.filter((r) => r.person === p).length;
      if (n !== 1) all.push({ name: p.names[0], person: p, off: [n ? "in the pay run twice" : "has shifts, but isn't in the pay run"] });
    }
    const taxed = week.people.find((x) => x.flatTax && works(x)), hers = taxed && all.find((r) => r.person === taxed);
    // Only once her pay is right, as the tax follows from it.
    if (hers && !hers.off.length) {
      const target = pay && Math.round(pay.gross * taxed.flatTax);
      if (!pay) hers.off.push("tax couldn't be read");
      else if (cents(pay.tax) !== cents(target)) hers.off.push(`tax from ${money(pay.tax)} to ${money(target)}`);
    }
    return { off: all.filter((r) => r.off.length).map((r) => `${r.name}: ${r.off.join(", ")}`), asides };
  };

  /* The STP declaration: its "Report" button signs it and lodges with the ATO, so
     the only thing ever pressed here is the X, known by having no words and sitting
     on the title's own line, to its right. */
  const stpTitle = () => [...document.querySelectorAll("*")].find((e) => !e.children.length && e.textContent.trim() === "STP Lodgement declaration" && seen(e));
  const stpClose = () => {
    const t = stpTitle().getBoundingClientRect(), mid = (t.top + t.bottom) / 2;
    let box = stpTitle().parentElement;
    while (box && ![...box.querySelectorAll("button")].some((b) => b.textContent.trim() === "Report")) box = box.parentElement;
    return box && [...box.querySelectorAll("svg")].find((s) => {
      const r = s.getBoundingClientRect();
      return r.width && r.left > t.right && r.top < mid && r.bottom > mid && !(s.closest("button, a")?.textContent.trim());
    });
  };

  // The only clicks allowed to submit or save anything, and each is made once: a
  // second Save could make a second pay run.
  const reviewAndSave = async () => {
    const form = cards()[0]?.closest("form");
    const review = [...(form || document).querySelectorAll('button[type="submit"]')].filter((b) => b.textContent.trim() === "Review" && seen(b));
    if (review.length !== 1) fail("couldn't find the Review button");
    stopIfRefused();
    maySubmit = true;
    try { review[0].click(); } finally { maySubmit = false; }
    const save = () => document.querySelector('[data-testid="savePayrun"]');
    if (!(await until(save, 20000))) fail("Payroller didn't open its Review screen");
    const modal = () => document.querySelector('[data-testid="cy-review-payrun-modal"]');
    const shown = await until(() => modal() && periods(modal()).length && periods(modal()), 10000);
    if (!shown) fail("couldn't read the pay period on the Review screen");
    if (!shown.every(coversWeek)) fail(`this pay run is for ${shown[0].text}, not the week that was sent`);
    const grossBox = leaf(modal(), "Gross earnings")?.parentElement;
    reviewGross = /-?\$[\d,]+\.\d\d/.exec(grossBox?.textContent || "")?.[0] || null;
    const ready = await until(() => save() && !save().disabled && seen(save()), 10000);
    // "Save and send payslips" sits right beside it.
    if (!ready || save().textContent.trim() !== "Save") fail("couldn't find the Save button");
    stopIfRefused();
    if (running && !(await ask({ type: "run-saving" }))) fail("it was cancelled");
    if (running) await ask({ type: "run-step", step: "saved" });
    save().click();
    /* Save is followed by a "Send payslips" box (Save only / Send payslips), then the
       STP declaration. The first can be switched off for 30 days, so neither is
       relied on: it is over once Review has closed and no box has come for a while. */
    const saveOnly = () => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save only" && !b.disabled && seen(b));
    let saidSaveOnly = false, closedStp = false, clearSince = 0;
    const over = await until(() => {
      if (stpTitle()) {
        clearSince = 0;
        if (closedStp) return null;
        closedStp = true;
        const x = stpClose();
        if (!x) return "stp left open";
        press(x);
        return null;
      }
      if (saveOnly()) {
        clearSince = 0;
        if (!saidSaveOnly) { saidSaveOnly = true; saveOnly().click(); }
        return null;
      }
      if (save()) { clearSince = 0; return null; }
      clearSince = clearSince || performance.now();
      return performance.now() - clearSince > 5000 && "closed";
    }, 60000);
    if (over === "closed") return "";
    if (stpTitle()) return " Close the STP box yourself.";
    fail("Save was pressed, but Payroller is still on this screen: see what it's asking before pressing Save again");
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
      .r { border-top: 1px solid #e5e7eb; padding: 7px 0 } .r:empty { display: none } .out { margin-top: 10px }
      .msg { white-space: pre-line } .n { color: #4b5563; font-size: 12px } .ok { color: #1e7a4a } .warn { color: #b5502e }
    </style>
    <div class="p"><b>Fill from timesheet</b><div class="w"></div><button class="go">Fill and save this pay run</button><div class="msg" style="margin-top:8px"></div><div class="out"></div><button class="s close" style="display:none">Close</button></div>`;
  const $ = (q) => root.querySelector(q);
  const HINT = "Keep this tab open and don't scroll while it fills. It saves by itself if nothing needs a look. Payslips are not sent.";
  let week = null, busy = false, maySubmit = false, finished = false, asking = false;
  // What a paired phone is shown: only the newest line, at most every 1.5 seconds.
  let running = false, savedWeek = false, lodged = false, noteText = "", noteTimer = null;
  // Which of the phone's steps this is, and how far through. The tax is set by filling and
  // saving a second time, and that all belongs to its own step.
  let stage = null, taxing = false;
  const at = (k, more = {}) => { stage = { k: taxing ? "tax" : k, ...more }; };
  const note = (text) => {
    if (!running) return;
    noteText = text;
    noteTimer = noteTimer || setTimeout(() => { noteTimer = null; if (running) ask({ type: "run-note", text: noteText, stage }).catch(() => {}); }, 1500);
  };
  const say = (text, cls = "n") => {
    $(".msg").textContent = text; $(".msg").className = `msg ${cls}`;
    if (text !== HINT) note(text);
  };
  say(HINT);

  const LABEL = {
    done: ["ok", "corrected to match the app"], excluded: ["ok", "excluded, no shifts"],
    attention: ["warn", "filled, needs a look"], skipped: ["warn", "left alone"], failed: ["warn", "stopped part-way: check this person"],
  };
  const newLine = () => { const d = document.createElement("div"); $(".out").append(d); return d; };
  /* actions are what can be done about it: { label, run }. The first is a button here, and
     settle offers all of them, on the phone too. "stuck" has none, as only a fix elsewhere will do. */
  const show = (line, name, res, ...actions) => {
    const [cls, text] = LABEL[res.state], action = cls === "warn" && actions.find((a) => a.button);
    line.className = cls === "warn" ? "r bad" : "r";
    line.ask = { text: `${name}: ${res.notes.join(", ")}`, actions: res.stuck ? [] : actions };
    line.replaceChildren();
    if (cls === "ok" && !res.notes.length) return; // nothing to say about a clean one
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
        if (e.halt) throw e;
        if (e.message === GONE && name && tries < 2 && (await sweep(() => onPage(name)))) continue;
        return { state: "failed", notes: [e.message] };
      }
    }
  };

  const works = (p) => p.works !== false;
  // In a pay run finished before, somebody with no shifts stays as they are unless they are
  // paid hours, breaks or km: excluding them now would change a week that is already right.
  let leaveIdle = false;
  // Right as far as the app knows, but he has to say so before it is saved. Stopping for these
  // instead never ended, as running it again came to the same place. Asked once, as a week
  // with a flat tax in it is filled twice.
  const toAgree = new Set(), agreed = new Set();
  // Left as they are, because he said so. For that week only.
  const passed = new Set();
  const passKey = (name) => `${week.sentAt}|${name}`;
  const pass = (line, name, label = "Leave as they are") => ({ label, run: () => { passed.add(passKey(name)); show(line, name, { state: "done", notes: [] }); } });
  const idlePaid = (c) => { try { return paysTracked(c).length > 0; } catch (e) { return true; } };
  const runOne = async (name, line, { mayExclude = true, force = false } = {}) => {
    const person = matchPerson(name, week.people);
    const again = { button: true, label: "Try again", run: () => runOne(name, line, { mayExclude, force }) };
    if (passed.has(passKey(name))) return show(line, name, { state: "done", notes: [] });
    if (!person) return show(line, name, { state: "skipped", notes: ["the timesheet app doesn't know this name"] }, pass(line, name));
    const c = liveCard(name);
    if (!onPage(name) && !(await sweep(() => onPage(name)))) return show(line, name, { state: "skipped", notes: ["no longer in this pay run"] }, again);
    if (!hourInput(c) || !rateInput(c)) return show(line, name, { state: "skipped", notes: ["open their card first, it is collapsed"] }, again);
    if (!works(person)) {
      if (leaveIdle && !idlePaid(c)) return show(line, name, { state: "excluded", notes: [] }); // says nothing
      // Leftover hours, breaks and km go with them, and are listed. Leave, or a kind
      // of payment the app doesn't track, may be on purpose, so that needs a click.
      const other = untracked(c).length || fields(c).some((i) => !TRACKED.test(i.name));
      const had = [
        ...(num(hourInput(c).value) ? [`${hourInput(c).value} ordinary hours`] : []),
        ...extraRows(c).map((r) => `${r.hours.value || 0}h ${r.name.value}`),
        ...allowanceRows(c).filter((r) => num(r.units.value)).map((r) => `${r.units.value} x $${r.rate.value}`),
      ];
      const anyway = { button: true, label: "Exclude anyway", run: () => runOne(name, line, { force: true }) };
      const keep = pass(line, name, "Leave them in");
      if (!force && other) return show(line, name, { state: "skipped", notes: [`no shifts this week, but their card has leave or another payment on it${paysOther(c).length ? `: ${paysOther(c).join(", ")}` : ""}`] }, anyway, keep);
      if (!force && !mayExclude) return show(line, name, { state: "skipped", notes: ["no shifts this week"] }, anyway, keep);
      const res = await attempt(async () => { await exclude(name); return { state: "excluded", notes: had.length ? [`their card had ${had.join(", ")}`] : [] }; }, name);
      return show(line, name, res, anyway, keep);
    }
    const near = (() => { try { return closeEnough(differences(c, person, week.kmRates)); } catch (e) { return false; } })();
    if (near) return show(line, name, { state: "done", notes: [] });
    const res = await attempt(() => fillCard(c, person, week.kmRates), name);
    res.notes = res.notes.map((n) => {
      const plain = n.replace(/, is that right\?$/, "");
      if (plain !== n) toAgree.add(`${name}: ${plain}`);
      return plain;
    });
    if (res.state !== "attention") return show(line, name, res, again);
    // Filled right, but with something on the card the app has no figure for.
    const known = `${passKey(name)}|${res.notes.join()}`;
    if (agreed.has(known)) return show(line, name, { state: "done", notes: res.notes });
    show(line, name, res, { label: "That's fine", run: () => { agreed.add(known); show(line, name, { state: "done", notes: res.notes }); } }, again);
  };
  const tryInclude = async (person, line, added) => {
    const name = person.names[0];
    const res = await attempt(async () => {
      const there = await include(person);
      if (!there) return { state: "skipped", notes: ["has shifts, but Payroller has nobody by this name to include"] };
      if (added) { added.add(there); return null; }
      await runOne(there, line);
      return null;
    });
    if (res) show(line, name, res, { button: true, label: "Try again", run: () => tryInclude(person, line) }, pass(line, name, "Carry on without them, unpaid"));
    else if (added) line.remove();
  };
  /* Everything that needs his say, in one go, here and on the phone (Liam: without going back
     to the PC). Answers in order, or null for Stop. */
  const askAll = async (items) => {
    asking = true;
    const kept = [...$(".out").children], picks = items.map(() => null);
    say("Not saved yet. These need your OK:", "warn");
    const answers = await new Promise((done) => {
      const all = document.createElement("div");
      items.forEach((item, i) => {
        const row = document.createElement("div"); row.className = "r"; row.textContent = item.text;
        const buttons = document.createElement("div");
        item.options.forEach((label, n) => {
          const b = document.createElement("button"); b.className = "s"; b.style.marginRight = "8px"; b.textContent = label;
          b.onclick = () => {
            picks[i] = n;
            for (const x of buttons.children) x.className = x === b ? "" : "s";
            if (picks.every((p) => p !== null)) { ask({ type: "run-answered" }); done(picks); }
          };
          buttons.append(b);
        });
        row.append(buttons); all.append(row);
      });
      const halt = document.createElement("button"); halt.className = "s"; halt.textContent = "Stop, save nothing";
      halt.onclick = () => { ask({ type: "run-answered" }); done(null); };
      all.append(halt); $(".out").replaceChildren(all);
      const round = Date.now();
      askPhone({ text: "Everything is filled in, but not saved yet. These need your OK:",
        items: items.map((item, i) => ({ id: `${round}-${i}`, text: item.text, options: item.options.map((label, n) => ({ label, value: String(n) })) })), options: [] },
      (v) => done(items.map((_, i) => Number(v[`${round}-${i}`]))));
    });
    asking = false;
    $(".out").replaceChildren(...kept);
    return answers;
  };
  // "ok" once nothing is left to sort out, "stop" if he said so, "stuck" if no answer would fix it.
  const settle = async () => {
    for (;;) {
      const lines = [...$(".out").querySelectorAll(".bad")], asks = [...toAgree].filter((t) => !agreed.has(t));
      if (!lines.length && !asks.length) return "ok";
      if (lines.some((l) => !l.ask?.actions.length)) return "stuck";
      const got = await askAll([...lines.map((l) => ({ text: l.ask.text, options: l.ask.actions.map((a) => a.label) })),
        ...asks.map((text) => ({ text: `${text}. Is that right?`, options: ["Yes", "No, stop"] }))]);
      if (!got || asks.some((_, i) => got[lines.length + i] !== 0)) return "stop";
      asks.forEach((t) => agreed.add(t));
      at("fill"); say("Carrying on…");
      for (const [i, l] of lines.entries()) { await pace(); await l.ask.actions[got[i]].run(); }
    }
  };
  // Second lock on the same door: while a fill runs, nothing can submit the pay
  // run, whatever set it off, except the one Review click in reviewAndSave.
  window.addEventListener("submit", (ev) => {
    if (!busy || maySubmit) return;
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
  $(".close").onclick = () => { finished = false; $(".out").replaceChildren(); say(HINT); refresh(); };
  $(".go").onclick = () => guarded(async () => {
    $(".out").replaceChildren();
    try { await fillAndSave(); } catch (e) { finished = true; say(`Not finished: ${e.message}`, "warn"); }
  });
  const fillAndSave = async () => {
    const done = await fillOnce();
    if (!done) return;
    let tax = "", left = done.left;
    const taxed = week.people.find((p) => p.flatTax && works(p));
    if (taxed) {
      taxing = true; at("tax");
      try { const r = await settleTax(taxed); tax = ` ${r.text}`; left = r.left || left; } catch (e) {
        return say(`The week is saved in Payroller, but ${taxed.names[0]}'s tax isn't settled: ${e.message}. Once it's right, commit the week in the timesheet app yourself.`, "warn");
      } finally { taxing = false; }
    }
    // bridge.js hands this to the timesheet app, which commits the week.
    savedWeek = !!week.record;
    if (week.record) await chrome.storage.local.set({ saved: { sentAt: week.sentAt, record: week.record } });
    const commit = week.record ? "The timesheet app commits the week, next time it is open if it is closed now." : "Commit the week in the timesheet app yourself.";
    say(`Saved, no problems.${tax} ${commit} Payslips not sent${lodged ? ". Report STP again in Payroller, so the ATO gets the corrections." : " and STP not reported yet."}${left} (${total - done.before} requests to Payroller)`, "ok");
  };
  // Null unless the list shows the week as saved. Whatever stopped it has been said.
  const fillOnce = async () => {
    const stop = (text) => { say(text, "warn"); return null; };
    if (!week.dateFrom || !week.dateTo) return stop("This week was sent by an older version of the timesheet app. Reload the app, then press Send to Payroller again.");
    const other = periods(document).filter((p) => !coversWeek(p));
    if (other.length && !periods(document).some(coversWeek)) return stop(`Nothing changed: this pay run is for ${other[0].text}, not ${week.label}.`);
    const before = total;
    refused = 0;
    toAgree.clear();
    at("fill");
    say("Reading the pay run…");
    let start = await everyone();
    const inRun = () => new Set(start.map((n) => matchPerson(n, week.people)).filter(Boolean));
    // Looked for twice before anybody is called missing.
    if (week.people.some((x) => works(x) && !inRun().has(x) && !passed.has(passKey(x.names[0])))) { const more = await everyone(); if (more.length > start.length) start = more; }
    const there = inRun();
    const added = new Set();
    for (const p of week.people.filter((x) => works(x) && !there.has(x) && !passed.has(passKey(x.names[0])))) await tryInclude(p, newLine(), added);
    const names = added.size ? await everyone() : start;
    // A half-imported week looks like most people not working. Better to ask
    // than to empty the pay run.
    const idle = names.filter((n) => { const p = matchPerson(n, week.people); return p && !works(p); }).length;
    const mayExclude = idle <= names.length / 2;
    for (const [i, name] of names.entries()) {
      if (reviewing()) fail("Payroller moved to the Review screen on its own, so nothing was saved");
      at("fill", { n: i + 1, of: names.length, who: name });
      say(`Filling ${name} (${i + 1} of ${names.length})…`);
      await new Promise((r) => setTimeout(r, PERSON_GAP_MS));
      await pace();
      const line = newLine();
      if (names.filter((n) => n === name).length > 1) {
        if (!passed.has(passKey(name))) show(line, name, { state: "skipped", notes: ["two people here have this name"] }, pass(line, name));
        continue;
      }
      await runOne(name, line, { mayExclude });
    }
    let how;
    while ((how = await settle()) === "ok") {
      at("save");
      say("Checking everyone once more…");
      const wrong = (await recheck()).filter((r) => !passed.has(passKey(r.name)));
      if (!wrong.length) break;
      for (const r of wrong) {
        const line = newLine(), missing = !!r.missing;
        show(line, r.name, { state: "failed", stuck: r.twice, notes: [r.wrong] },
          { button: true, label: "Try again", run: () => (missing ? tryInclude(r.person, line) : runOne(r.name, line)) },
          ...(missing ? [pass(line, r.name, "Carry on without them, unpaid")] : []));
      }
    }
    if (how === "stop") return stop("You chose Stop, so nothing was saved.");
    if (how === "stuck") return stop(running ? "Not saved, as these need a look. Sort them out in Payroller on the PC, then run it again." : "Not saved. Sort these out, then press Fill again, or press Review yourself if they're fine.");
    say("No problems. Saving…");
    await pace();
    const left = await reviewAndSave();
    finished = true; // keeps the panel up, as the cards are gone from here on
    // Saved is only believed once the list says so, for this week and this total.
    const end = week.payWeekEnd || week.dateTo;
    const listed = await until(() => payRows().find((r) => r.ending === end && (lodged ? reviewGross : r.status === "Saved") && (!reviewGross || r.cells.includes(reviewGross))), 20000);
    if (!listed) return stop(`Save was pressed, but the pay runs list doesn't show ${week.label} as Saved${reviewGross ? ` at ${reviewGross}` : ""}. Check it there, then commit the week in the timesheet app yourself.${left}`);
    return { left, before };
  };

  /* ---------- a flat tax set from the week's pay ---------- */
  /* Brytnie's tax is 40% of her pay for the week, which Payroller only knows once the
     week is saved. So: read it off the saved pay run, put the figure in the Template tab
     of her details, save the pay run again so it picks that up, and read the tax back. */
  const money = (n) => `$${n.toFixed(2)}`;
  const goTo = async (item, ready, what) => {
    await pace();
    const box = document.querySelector(`[data-testid="navbar-sidebar-item-${item}"]`);
    const words = box && [...box.querySelectorAll("span")].find((s) => s.textContent.trim());
    if (!words) fail(`couldn't find ${what} in Payroller's side menu`);
    press(words);
    if (!(await until(ready, 20000))) fail(`${what} didn't open`);
  };
  const goToList = () => goTo("payroll-stp", () => location.pathname === LIST && payRows().length && payRows().every((r) => r.ending), "Payroll & STP");
  const goToPeople = () => goTo("people", () => peopleRows().length, "People");
  const peopleRows = () => [...document.querySelectorAll('tr[data-testid^="employee-list-row-"]')];
  const isFor = (root, person) => [...root.querySelectorAll("span")].some((s) => !s.children.length && matchPerson(s.textContent.trim(), week.people) === person);

  // Their earnings and tax on the View screen, which shows its dates as well.
  const readPay = async (person, run) => {
    const rows = payRows().filter((r) => r.ending === run.to);
    if (rows.length !== 1) fail("couldn't find this week in the pay runs list");
    await openView(rows[0], run);
    return (await payShown(person)) || fail("couldn't read their pay on the saved pay run");
  };
  const payShown = (person) => {
    const read = () => {
      for (const t of document.querySelectorAll("table")) {
        const heads = [...t.querySelectorAll("th")].map((h) => h.textContent.trim());
        const at = ["Earnings", "Tax"].map((h) => heads.indexOf(h));
        if (at.includes(-1)) continue;
        const mine = [...t.querySelectorAll("tr")].filter((r) => r.querySelector("td") && isFor(r, person));
        if (mine.length !== 1) continue;
        const [gross, tax] = at.map((i) => /^\$([\d,]+\.\d\d)$/.exec(mine[0].children[i]?.textContent.trim())?.[1].replace(/,/g, ""));
        if (gross && tax) return { gross: num(gross), tax: num(tax) };
      }
      return null;
    };
    return until(read, 15000);
  };

  const modal = () => document.querySelector('[data-testid="edit-employment-details-modal"]');
  // Opens somebody's details at the Template tab.
  const openTemplate = async (person) => {
    const rows = peopleRows().filter((r) => isFor(r, person));
    if (rows.length !== 1) fail(`couldn't find exactly one ${person.names[0]} under People`);
    press([...rows[0].querySelectorAll("span")].find((s) => matchPerson(s.textContent.trim(), week.people) === person));
    // The bin that deletes a person sits right beside this pencil.
    const pencil = () => document.querySelector('[data-testid="employee-summary-edit-button"]');
    const name = () => document.querySelector('[data-testid="employee-summary-full-name"]')?.textContent.trim();
    // Somebody else's can still be up from a moment ago.
    await until(() => pencil() && name() && matchPerson(name(), week.people) === person, 10000);
    if (!pencil() || !name()) fail("their details didn't open");
    if (matchPerson(name(), week.people) !== person) fail(`${name()}'s details opened instead`);
    await pace();
    press(pencil().querySelector("img, svg") || pencil());
    const tab = () => modal() && [...modal().querySelectorAll('button[type="button"]')].find((b) => b.textContent.trim() === "Template");
    if (!(await until(tab, 15000))) fail("couldn't find the Template tab");
    press(tab());
  };
  const setTemplateTax = async (person, target) => {
    await openTemplate(person);
    // Only there while the Fixed tax amount switch is on.
    const input = () => modal()?.querySelector('input[name="taxAmount"]');
    if (!(await until(input, 10000))) fail("the Template tab has no Fixed tax amount box, so its switch may be off");
    await new Promise((r) => setTimeout(r, 800)); // their saved figures can land after the box does
    if (cents(input().value) === cents(target)) return;
    type(input(), target);
    await new Promise((r) => setTimeout(r, 400));
    const save = [...modal().querySelectorAll('button[type="submit"]')].filter((b) => b.getAttribute("form") === input()?.form?.id && b.textContent.trim() === "Save" && !b.disabled);
    if (cents(input()?.value) !== cents(target) || save.length !== 1) fail(`couldn't change the Fixed tax amount to $${target}`);
    stopIfRefused();
    const asked = total;
    maySubmit = true;
    try { save[0].click(); } finally { maySubmit = false; }
    // Closed, or at least sent and gone quiet. The tax is read back at the end anyway.
    if (!(await until(() => !modal() || total > asked, 15000))) fail("Payroller didn't take the new Fixed tax amount");
    await until(() => !sent.some((t) => performance.now() - t < 1500), 10000);
  };

  /* ---------- the rates each person starts a new pay run with ---------- */
  /* A new pay run copies them from the Template and Pay rates tabs of each person's details,
     so a rate that changed has to be changed there as well, before the pay run is made (Liam).
     Rates only: units, deductions, super and tax are never touched. tplDone remembers the rates
     each person was last checked against, so nobody is opened again until theirs change. */
  const TPL_KM = "Cents per km", TPL_OTHER = "Other - general";
  const TPL_TAXED = "Subject to tax, exempt from super", TPL_EXEMPT = "Exempt from tax and super";
  const tplKm = (person) => (person.kmPast ? [[week.kmRates.over, TPL_TAXED]] : [[week.kmRates.underTaxable, TPL_TAXED], [week.kmRates.underExempt, TPL_EXEMPT]])
    .filter(([rate]) => num(rate) > 0).map(([rate, option]) => ({ rate, option }));
  const tplAllowances = (person) => [...person.breaks, person.sleepovers].map((b) => b.rate).filter((r) => num(r) > 0);
  const tplSign = (person) => JSON.stringify([person.hourly.rate, tplKm(person), tplAllowances(person)]);
  const tplRows = () => [...(modal()?.querySelectorAll('#employeeTamplateForm input[name^="allowances."][name$=".rate"]') || [])].map((rate) => {
    let box = rate.parentElement;
    while (box && box.querySelectorAll('[role="combobox"]').length < 2) box = box.parentElement;
    if (!box || box.querySelectorAll('[role="combobox"]').length !== 2) fail("couldn't read their allowances");
    const [optionBox, typeBox] = box.querySelectorAll('[role="combobox"]');
    return { box, rate, units: box.querySelector('input[name$=".unit"]'), optionBox, option: optionBox.textContent.trim(), type: typeBox.textContent.trim() };
  });
  const TAKEN = "Employee details have been updated";
  const saveDetails = async (form) => {
    const taken = () => [...document.querySelectorAll("*")].some((e) => !e.children.length && e.textContent.trim() === TAKEN);
    await until(() => !taken(), 12000); // the message from the save before this one
    if (taken()) fail("couldn't tell whether it would save");
    await pace();
    const save = [...modal().querySelectorAll('button[type="submit"]')].filter((b) => b.getAttribute("form") === form && b.textContent.trim() === "Save" && !b.disabled);
    if (save.length !== 1) fail("couldn't find the Save button on their details");
    maySubmit = true;
    try { save[0].click(); } finally { maySubmit = false; }
    if (!(await until(() => taken() || refused, 15000))) fail("Payroller didn't say their details were saved");
    stopIfRefused();
  };
  const fixTemplateRows = async (person, touch) => {
    const did = [], set = (row, rate) => {
      if (sameRate(row().rate.value, rate)) return;
      did.push(`$${row().rate.value} to $${rate}`);
      touch(); type(row().rate, rate);
    };
    const at = (name) => () => tplRows().find((r) => r.rate.name === name) || fail("their allowances moved while being read");
    // Breaks and sleepovers: only the ones already there. The pay run adds any that are missing.
    for (const r of tplRows().filter((x) => x.type === TPL_OTHER)) {
      const near = tplAllowances(person).map((rate) => ({ rate, gap: Math.abs(num(r.rate.value) - rate) / rate })).sort((a, b) => a.gap - b.gap)[0];
      if (near && near.gap <= RATE_DRIFT) set(at(r.rate.name), near.rate);
    }
    // Km: one row either side of 5,000km, two rows below it.
    const km = () => tplRows().filter((r) => r.type === TPL_KM);
    if (!km().length) return did;
    if (km().some((r) => num(r.units.value))) fail("their template has km standing on it, so its km rates were left alone");
    const spare = () => {
      const want = [...tplKm(person)], left = [];
      for (const r of km()) { const i = want.findIndex((w) => sameRate(w.rate, r.rate.value) && w.option === r.option); if (i < 0) left.push(r); else want.splice(i, 1); }
      return { want, left };
    };
    for (let guard = 0; guard < 8; guard++) {
      const { want, left } = spare();
      if (!want.length && !left.length) return did;
      const w = want[0], r = w && (left.find((x) => x.option === w.option) || left[0]);
      touch();
      if (w && r) { const row = at(r.rate.name); if (row().option !== w.option) await pick(() => row().optionBox, w.option); set(row, w.rate); }
      else if (left.length) {
        const n = tplRows().length, bin = leaf(left[0].box, "Delete");
        if (!bin) fail("couldn't find Delete for an old km rate");
        did.push(`$${left[0].rate.value} km rate removed`);
        press(bin);
        if (!(await until(() => tplRows().length === n - 1))) fail("removing an old km rate didn't work");
      } else {
        const n = tplRows().length, add = [...modal().querySelectorAll("#employeeTamplateForm button")].filter((b) => b.textContent.trim() === "Add allowances");
        if (add.length !== 1) fail("couldn't find Add allowances");
        press(add[0]);
        const fresh = await until(() => tplRows().length === n + 1 && tplRows().pop());
        if (!fresh || fresh.type !== TPL_KM) fail("adding a km rate didn't work");
        await pick(() => at(fresh.rate.name)().optionBox, w.option);
        did.push(`$${w.rate} km rate added`);
        type(at(fresh.rate.name)().rate, w.rate);
      }
      await new Promise((r2) => setTimeout(r2, 150));
    }
    return fail("their km rates didn't come out right");
  };
  const fixOneTemplate = async (person, touch) => {
    await openTemplate(person);
    const form = () => modal()?.querySelector("#employeeTamplateForm");
    if (!(await until(form, 10000))) fail("their Template tab didn't open");
    await new Promise((r) => setTimeout(r, 800));
    const did = await fixTemplateRows(person, () => touch(true));
    if (did.length) { await saveDetails("employeeTamplateForm"); touch(false); }
    const want = person.hourly.rate;
    if (!(num(want) > 0)) return did;
    // Shown on this tab with any casual loading in it, as it lands in a pay run.
    const shown = /Ordinary time earnings.*?hours, \$([\d,]+(?:\.\d+)?)/.exec(form().textContent)?.[1].replace(/,/g, "");
    if (shown && sameRate(shown, want)) return did;
    // Their base rate and loading are on other tabs. Only read here.
    press(modal().querySelector('[data-testid="edit-employment-details-employment-tab"]') || fail("couldn't find their Employment tab"));
    const val = (sel) => modal()?.querySelector(sel);
    const PAY = 'input[data-testid="edit-employment-details-pay-rate-input"], [data-testid="edit-employment-details-pay-rate-input"] input, input[name="payRate"]';
    const LOAD = 'input[data-testid="casual-loading"], [data-testid="casual-loading"] input, input[name="casualLoading"]';
    if (!(await until(() => val(PAY), 10000))) fail("couldn't read their ordinary rate");
    await new Promise((r) => setTimeout(r, 500));
    const base = val(PAY).value, load = 1 + num(val(LOAD)?.value) / 100, full = (b) => five(num(b) * load) / 1e5;
    if (shown && !sameRate(full(base), shown)) fail(`couldn't work out how their ordinary rate comes to $${shown}`);
    if (sameRate(full(base), want)) return did;
    const next = five(want / load) / 1e5;
    if (!sameRate(full(next), want)) fail(`their ordinary rate can't come to exactly $${want} with ${val(LOAD)?.value}% loading`);
    press(modal().querySelector('[data-testid="edit-employment-details-payrate-tab"]') || fail("couldn't find their Pay rates tab"));
    const input = () => val('#employeePayrateSettingForm input[name="baseRate"]');
    if (!(await until(input, 10000))) fail("couldn't find their base rate");
    await new Promise((r) => setTimeout(r, 500));
    const unit = val('#employeePayrateSettingForm [role="combobox"]')?.textContent.trim();
    if (!/^per hour$/i.test(unit) || !sameRate(input().value, base)) fail("their base rate isn't one this can change");
    touch(true);
    type(input(), next);
    await new Promise((r) => setTimeout(r, 300));
    if (!sameRate(input()?.value, next)) fail("their new base rate didn't stick");
    await saveDetails("employeePayrateSettingForm");
    touch(false);
    did.push(`ordinary rate $${full(base)} to $${want}`);
    return did;
  };
  const closeDetails = async () => {
    const x = modal()?.querySelector('[data-testid="edit-employment-details-modal-header-close-button"]');
    if (x) press(x.querySelector("svg") || x);
    return until(() => !modal(), 3000);
  };
  /* Before the pay run is opened. Never stops the run: the week's own cards are put right
     whatever the templates say, so a person who couldn't be done is only named, and gets
     another go next run. False if the page is being loaded again to drop a half-made change. */
  const fixTemplates = async () => {
    const { tplDone = {} } = await chrome.storage.local.get("tplDone");
    const due = week.people.filter((p) => p.id && "kmPast" in p && tplDone[p.id] !== tplSign(p))
      .sort((a, b) => (tplDone[a.id] === "failed") - (tplDone[b.id] === "failed"));
    if (!due.length || !(await ask({ type: "run-step", step: "templates" }))) return true;
    const told = async (text) => { const { tplTold = [] } = await chrome.storage.local.get("tplTold"); await chrome.storage.local.set({ tplTold: [...tplTold, text] }); };
    await chrome.storage.local.set({ tplTold: [] });
    at("tpl");
    say("Opening People to check everyone's saved rates…");
    await goToPeople();
    let last = 0, since = performance.now();
    await until(() => { const n = peopleRows().length; if (n !== last) { last = n; since = performance.now(); } return performance.now() - since > 1000; }, 15000);
    for (const [i, person] of due.entries()) {
      const name = person.names[0];
      let dirty = false, end = tplSign(person);
      at("tpl", { n: i + 1, of: due.length, who: name });
      say(`Checking ${name}'s saved rates (${i + 1} of ${due.length})…`);
      await new Promise((r) => setTimeout(r, PERSON_GAP_MS));
      await pace();
      try {
        const did = await fixOneTemplate(person, (v) => { dirty = v; });
        if (did.length) await told(`${name}: ${did.join(", ")}`);
      } catch (e) {
        if (e.halt) throw e;
        end = "failed";
        await told(`${name}: not updated, ${e.message}`);
      }
      tplDone[person.id] = end;
      await chrome.storage.local.set({ tplDone });
      if (dirty || !(await closeDetails())) {
        if (i + 1 < due.length) await told(`the other ${due.length - i - 1} will be checked next run`);
        location.assign(LIST);
        return false;
      }
    }
    await goToList();
    return true;
  };
  // Said once, at the end of the run, here and on the phone.
  const templatesTold = async () => {
    const { tplTold } = await chrome.storage.local.get("tplTold");
    await chrome.storage.local.remove("tplTold");
    for (const text of tplTold || []) {
      const line = newLine(), d = document.createElement("div");
      line.className = "r"; d.className = "n"; d.textContent = `Saved rates, ${text}`; line.append(d);
    }
  };

  const settleTax = async (person) => {
    const who = person.names[0];
    if (!week.payWeekEnd) fail("the timesheet app didn't say which week this is");
    const start = new Date(`${week.payWeekEnd}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 6);
    const run = { from: start.toISOString().slice(0, 10), to: week.payWeekEnd };
    say(`Working out ${who}'s tax…`);
    await pace();
    const pay = await readPay(person, run);
    if (!(pay.gross > 0)) fail("their pay reads as nothing");
    const target = Math.round(pay.gross * person.flatTax);
    const right = `${who}'s tax is ${money(target)}, ${Math.round(person.flatTax * 100)}% of ${money(pay.gross)}.`;
    if (cents(pay.tax) === cents(target)) return { text: right };
    say(`Setting ${who}'s tax to ${money(target)}…`);
    await goToPeople();
    await setTemplateTax(person, target);
    await goToList();
    say(`Saving the pay run again with ${who}'s tax…`);
    await pace();
    const rows = payRows().filter((r) => r.ending === run.to);
    if (rows.length !== 1 || !(lodged || rows[0].status === "Saved")) fail("the pay run isn't in the list as Saved any more");
    await openExisting(rows[0], run);
    await staffSettled();
    const lines = [...$(".out").childNodes];
    const again = await fillOnce();
    if (!again) fail(`saving it again stopped. ${$(".msg").textContent.replace(/\.$/, "")}`);
    $(".out").replaceChildren(...lines);
    // Round by another page, so the figures aren't the ones from before.
    at("tax");
    say(`Checking ${who}'s tax…`);
    await goToPeople();
    await goToList();
    const now = await readPay(person, run);
    if (cents(now.tax) !== cents(target)) fail(`it should be ${money(target)} but the saved pay run still has ${money(now.tax)}. The new figure is on the Template tab of their details`);
    return { text: right, left: again.left };
  };
  // The staff arrive in pieces, so wait for them to stop changing.
  const staffSettled = async () => {
    let last = "", since = performance.now();
    await until(() => {
      const now = cards().map(cardName).join();
      if (now !== last) { last = now; since = performance.now(); }
      return now && performance.now() - since > 1500;
    }, 20000);
  };

  const refresh = async () => {
    if (busy) return;
    let stored;
    try { stored = (await chrome.storage.local.get("week")).week; }
    catch (e) { clearInterval(timer); host.remove(); return; } // extension reloaded
    // Last week's figures must never be one click away from this week's pay run.
    if (stored && Date.now() - stored.sentAt > MAX_AGE_MS) { await chrome.storage.local.remove("week"); stored = null; }
    if (stored && stored.sentAt !== week?.sentAt) { $(".out").replaceChildren(); finished = false; say(HINT); }
    week = stored || null;
    // The edit cards stay in the page underneath the Review screen, which is
    // told apart by its Save button. Nothing may be changed from there.
    // Payroller's app owns the whole document, so nothing is added to it until an
    // open pay run is on screen: never on the login page or while a page loads.
    // The one exception is the result of a save, which stays until it is closed.
    const canFill = !!week && cards().length > 0 && !reviewing();
    const wanted = canFill || finished || asking;
    $(".go").style.display = canFill && !finished ? "" : "none";
    $(".close").style.display = finished ? "" : "none";
    host.style.display = wanted ? "block" : "none";
    if (wanted && !host.isConnected) document.documentElement.append(host);
    else if (!wanted && host.isConnected) host.remove();
    if (asking) $(".w").textContent = "";
    else if (week) $(".w").textContent = `Week ${week.label}, ${week.people.filter(works).length} people worked`;
  };
  const timer = setInterval(refresh, 1000);
  refresh();

  /* ---------- the whole run, from the toolbar button ---------- */
  /* Only in the tab background.js opened for it, and twice: first just to see whether
     the week is already there, later to fill it. The edit screen shows no dates at all,
     so they are checked on the screen before it, and again on Review after it. */
  const LIST = "/business/run/overview";
  const ask = (msg) => chrome.runtime.sendMessage(msg);
  // A question that can be answered here or on the phone, whichever comes first.
  const waiting = new Map();
  chrome.runtime.onMessage.addListener((msg) => { if (msg.type === "answer") waiting.get(msg.id)?.(msg.value); });
  const askPhone = (question, done) => {
    const id = `pay-${Date.now()}`;
    waiting.set(id, (v) => { waiting.delete(id); done(v); });
    ask({ type: "run-ask", question: { ...question, id } });
  };
  const okToGoOn = async (text) => {
    asking = true;
    $(".out").replaceChildren();
    say(text, "warn");
    const answer = new Promise((done) => {
      for (const [label, value] of [["OK, carry on", true], ["Stop", false]]) {
        const b = document.createElement("button");
        b.textContent = label; b.style.marginRight = "8px"; b.className = value ? "" : "s";
        b.onclick = () => { ask({ type: "run-answered" }); done(value); };
        $(".out").append(b);
      }
      askPhone({ text, options: [{ label: "OK, carry on", value: "yes" }, { label: "Stop", value: "no" }] }, (v) => done(v === "yes"));
    });
    await refresh();
    const ok = await answer;
    asking = false;
    $(".out").replaceChildren(); say(HINT);
    await refresh();
    return ok;
  };
  /* Signing in, when the phone started it and nobody is at the PC. Chrome fills in the
     email and password it has saved; this only sees that it did, never what they are,
     and presses each button once. Chrome keeps what it filled in from the page until
     there is a real click in it, so background.js makes one first. The code is asked for on the
     phone. Anything unexpected is left for a person. */
  const CODE_PAGE = "/verify-two-factor-authentication";
  const STEPS = [["/login", "emailAddress", "Continue"], ["/login", "password", "Log in"], [CODE_PAGE, "code", "Verify"]];
  const signIn = async (run, over) => {
    const found = ([path, name, label]) => {
      if (location.pathname !== path) return null;
      const input = [...document.querySelectorAll(`form input[name="${name}"]`)].find(seen);
      const button = input && [...input.form.querySelectorAll("button")].find((b) => b.textContent.trim() === label && seen(b));
      return button ? { input, button } : null;
    };
    const leave = (why) => note(`${why} Sign in to Payroller on the PC, through remote desktop if you're away, and it carries on.`);
    // A person has it from here, but a later step, like the code, can still be asked for.
    const passed = (step) => until(() => over() || !found(step), 30 * 60 * 1000);
    // Only whether something is there, never what it is.
    const filled = (step) => found(step)?.input.value !== "";
    const realClick = async (step) => {
      if (filled(step)) return true;
      if (!(await ask({ type: "run-click-start" }))) return false;
      try {
        // Chrome's "started debugging" bar pushes the page down, so wait for the box to stop.
        let last = "", since = performance.now();
        await until(() => {
          const r = found(step)?.input.getBoundingClientRect(), now = r && `${innerHeight} ${r.left} ${r.top}`;
          if (now !== last) { last = now; since = performance.now(); }
          return performance.now() - since > 600;
        }, 5000);
        const input = found(step)?.input;
        if (!input) return false;
        const r = input.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        if (document.elementFromPoint(x, y) !== input) return false;
        await ask({ type: "run-click", x, y });
        return !!(await until(() => found(step) && filled(step), 3000));
      } finally { await ask({ type: "run-click-end" }); }
    };
    for (let codes = 0; !over();) {
      const step = await until(() => over() ? "over" : STEPS.find(found), 30 * 60 * 1000);
      if (!step || step === "over") return;
      if (!run.remote) return note("Payroller needs you to sign in. Do that, and this carries on by itself.");
      const [path, name] = step;
      if (name !== "code") {
        if (!(await until(() => found(step)?.input.matches(":autofill"), 8000))) { leave("Chrome didn't fill in the Payroller sign-in."); await passed(step); continue; }
        if (!(await ask({ type: "run-step", step: `login-${name}` }))) { leave("Payroller didn't take the sign-in."); await passed(step); continue; }
        note("Signing in to Payroller…");
        if (!(await realClick(step))) { leave("Chrome wouldn't hand over the saved sign-in."); await passed(step); continue; }
        // The email usually leads to auth.bookipi.com, which runs a bot check on the password,
        // so a person does that part. Sent now and not through note, as this page is about to go.
        if (name === "emailAddress") {
          clearTimeout(noteTimer); noteTimer = null;
          await ask({ type: "run-note", text: "Payroller needs its password. Sign in on the PC, through remote desktop if you're away. If it wants a code after that, you can send it from here." });
        }
        found(step)?.button.click();
        if (!(await until(() => !found(step), 15000))) { leave("Payroller didn't take the sign-in."); await passed(step); }
        continue;
      }
      if (++codes > 3) return leave("Three codes didn't work.");
      const code = await new Promise((done) => {
        askPhone({ kind: "code", mail: true, text: codes === 1 ? "Payroller wants the sign-in code it sent you." : "That code didn't work. Payroller wants the newest one." }, done);
        until(() => over() || location.pathname !== path, 30 * 60 * 1000).then(() => done(null)); // signed in at the PC instead
      });
      if (!code || !found(step)) { ask({ type: "run-answered" }); continue; }
      const wrong = () => /Incorrect authentication code/.test(found(step)?.input.form.textContent);
      type(found(step).input, String(code).replace(/\s/g, ""));
      await until(() => !wrong(), 1000);
      found(step)?.button.click();
      await until(() => location.pathname !== path || wrong(), 15000);
    }
  };

  const sameWeek = (p, run) => p.from === run.from && p.to === run.to;
  // The box around a button that also shows the period it is for.
  const periodBy = (button) => {
    let box = button();
    while (box && !periods(box).length) box = box.parentElement;
    return box && periods(box)[0];
  };
  // "Send all payslips" and "Report STP" sit beside this one.
  const editButton = () => [document.querySelector('[data-testid="edit-payrun-button"]')].find((b) => b && seen(b) && b.textContent.trim() === "Edit");
  const openView = async (found, run) => {
    press(found.row.querySelector("td span") || found.row);
    const p = await until(() => periodBy(editButton), 15000);
    if (!p) fail("couldn't read the dates on the pay run that's already there");
    if (!sameWeek(p, run)) fail(`the pay run that opened is for ${p.text}, not ${week.label}. Nothing was changed`);
  };
  const openExisting = async (found, run, taxed) => {
    await openView(found, run);
    const pay = taxed ? await payShown(taxed) : null;
    await pace(); // opening it can be a burst of its own
    if (!editButton()) fail("the Edit button went away before it could be pressed");
    press(editButton());
    if (!(await until(() => cards().length, 45000))) fail("Edit was pressed, but the pay run didn't open");
    return pay;
  };
  /* A week done before is checked, and only what is wrong is put right (Liam). True once
     there is something to correct and it may go ahead. One already reported to the ATO is
     asked about first, as correcting it means reporting it again, which is his to do. */
  const isLodged = (r) => /STP|report|lodg/i.test(r.status);
  const wantsFixing = async (pay, finishedRun) => {
    say("Checking the pay run that's already there…");
    const { off, asides } = await checkExisting(pay);
    const also = asides.length ? `\n\nLeft as they are:\n${asides.join("\n")}` : "";
    if (!off.length && finishedRun) {
      await ask({ type: "run-result", same: true, text: also });
      savedWeek = !!week.record;
      // The app still takes the week in, in case its own copy is older.
      if (week.record) await chrome.storage.local.set({ saved: { sentAt: week.sentAt, record: week.record } });
      finished = true;
      say(`Checked. Payroller already has everything right, so nothing was changed.${also}`, "ok");
      await goToList().catch(() => {}); // nothing was typed, so there is nothing to lose
      return false;
    }
    const list = off.join("\n");
    if (lodged && !(await okToGoOn(`This week is already reported to the ATO, and it doesn't match Jibble:\n\n${list}\n\nCorrect it? You'd then need to report STP again in Payroller.`))) fail("the week is already reported to the ATO, and nothing was changed");
    await ask({ type: "run-result", same: false, text: list && `Corrected:\n${list}${also}${lodged ? "\n\nNow report STP again in Payroller, so the ATO gets the corrections." : ""}` });
    return true;
  };
  const openNew = async (run) => {
    const buttons = () => [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "New pay run" && seen(b));
    const fresh = (await until(() => buttons().length && buttons(), 10000)) || [];
    if (fresh.length !== 1) fail("couldn't find the New pay run button");
    press(fresh[0]);
    const create = () => document.querySelector('[data-testid="createPayrun"]');
    const p = await until(() => periodBy(create), 10000);
    if (!p) fail("couldn't read the dates on the new pay run");
    // Payroller offers the week after the last one. Any other week means one is
    // missing or extra, which is for a person to sort out.
    if (!sameWeek(p, run)) fail(`Payroller offered a pay run for ${p.text}, not ${week.label}. Nothing was created`);
    if (create().textContent.trim() !== "Create" || create().disabled) fail("couldn't find the Create button");
    if (!(await ask({ type: "run-step", step: "create" }))) fail("it had already pressed Create once");
    press(create());
    if (!(await until(() => cards().length && !create(), 45000))) fail("Create was pressed, but the pay run didn't open. Check the list before making another");
  };
  /* Told to fill while the list from the check is still up: carry on from it, rather than
     load the page again. Left too long, somebody may have changed the list since. */
  let parkedAt = 0;
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type !== "run-fill") return;
    const ok = parkedAt > 0 && performance.now() - parkedAt < 120000 && !running && !busy && location.pathname === LIST && payRows().length > 0;
    parkedAt = 0;
    reply(ok);
    if (ok) createRun().catch(() => {});
  });
  // The run is over and its tab can go, unless somebody has been using it since.
  let overAt = 0, usedAt = 0;
  for (const e of ["pointerdown", "keydown"]) window.addEventListener(e, (ev) => { if (ev.isTrusted) usedAt = Date.now(); }, true);
  chrome.runtime.onMessage.addListener((msg, sender, reply) => { if (msg.type === "run-over") reply(!!overAt && usedAt < overAt && !running && !busy); });
  const createRun = async () => {
    const run = await ask({ type: "run-mine" });
    if (!run) return;
    running = true; savedWeek = false;
    let landed = false;
    signIn(run, () => landed).catch(() => {});
    try {
      if (run.steps.includes("saved")) fail("the page was reloaded after the week was saved, so check it there and commit the week in the timesheet app yourself");
      if (run.steps.includes("create")) fail("the page was reloaded part-way. Open that pay run and press Fill there");
      // Signing in is theirs to do, and can land somewhere other than the list.
      let told = false;
      const at = await until(() => {
        if (!location.pathname.startsWith("/business/")) return null;
        if (!told) { told = true; ask({ type: "run-in", text: "Signed in. Opening the pay runs list…" }).catch(() => {}); }
        return location.pathname !== LIST ? "elsewhere" : payRows().length ? "list" : null;
      }, 30 * 60 * 1000);
      landed = true;
      if (!at) fail("nobody signed in, or the pay runs list never appeared");
      if (at === "elsewhere") {
        if (!(await ask({ type: "run-step", step: "list" }))) fail("Payroller wouldn't open the pay runs list");
        location.assign(LIST);
        return;
      }
      if (!(await until(() => payRows().every((r) => r.ending), 10000))) fail("couldn't read the pay runs list");
      const there = () => payRows().filter((r) => r.ending === run.to);
      const nice = there()[0]?.cells[0].replace(/^.*Ending /, "");
      if (there().length > 1) fail(`there are two pay runs ending ${nice}. Nothing was changed`);
      if (run.phase === "check") { running = false; parkedAt = performance.now(); await ask({ type: "run-checked", approved: there().length > 0 }); return; }

      await refresh();
      if (!week || week.payWeekEnd !== run.to) fail("the week from the timesheet app isn't the one this run is for");
      // Busy keeps the week from being read afresh under it, and stray submits out.
      let ready = false;
      await guarded(async () => { ready = await fixTemplates(); });
      if (!ready) return;
      // Loading the list uses up the allowance, and Edit on top of that got it refused
      // (20 Dec 2026). Most of the wait has gone by while the hours were worked out.
      if (sent.filter((t) => performance.now() - t < CALM.per).length >= CALM.requests) note("Giving Payroller a few seconds…");
      await pace();
      const old = there()[0], finishedRun = !!old && (old.status === "Saved" || isLodged(old));
      lodged = !!old && isLodged(old);
      leaveIdle = finishedRun;
      const pay = old ? await openExisting(old, run, week.people.find((p) => p.flatTax && works(p))) : await openNew(run);
      await staffSettled();
      stopIfRefused(); // part of the pay run may not have loaded
      await refresh();
      await guarded(async () => { if (!old || await wantsFixing(pay, finishedRun)) await fillAndSave(); });
    } catch (e) {
      // 429 only means slow down, so it does, then starts the filling over from a fresh list.
      // Once, and never after Create or Save. 430 was a block, so that always stops it.
      if (refused === 429 && e.halt && !run.steps.includes("create") && await ask({ type: "run-step", step: "again" })) {
        note("Payroller asked for a break. Trying again in a minute…");
        await chrome.storage.local.set({ eased: where }); // the page is about to go
        await new Promise((r) => setTimeout(r, EASE_MS));
        if (await ask({ type: "run-mine" })) location.assign(LIST);
        return;
      }
      finished = true;
      say(`Not finished: ${e.message}.`, "warn");
    }
    landed = true; running = false;
    await templatesTold();
    const { eased } = await chrome.storage.local.get("eased");
    if (eased) await chrome.storage.local.remove("eased");
    const detail = [...root.querySelectorAll(".out .r")]
      .map((r) => [...r.children].filter((x) => x.tagName !== "BUTTON").map((x) => x.textContent.trim()).join(". ")).filter(Boolean).concat(eased || [], refused ? where : []).join("\n");
    overAt = Date.now();
    await ask({ type: "run-end", ok: savedWeek, text: $(".msg").textContent, detail });
    refresh();
  };
  createRun().catch(() => {}); // the extension was reloaded under this page

  /* Whenever the pay runs list is on screen, run or not, the phone is told which weeks are
     saved and which are reported, as reporting is done by hand. Only looks at the page. */
  let toldWeeks = "";
  const tellWeeks = setInterval(() => {
    if (location.pathname !== LIST) return;
    const rows = payRows();
    if (!rows.length || !rows.every((r) => r.ending)) return;
    const weeks = Object.fromEntries(rows.map((r) => [r.ending, isLodged(r) ? "stp" : r.status === "Saved" ? "saved" : ""]));
    if (JSON.stringify(weeks) === toldWeeks) return;
    try { ask({ type: "pay-weeks", weeks }).then(() => { toldWeeks = JSON.stringify(weeks); }, () => {}); } catch (e) { clearInterval(tellWeeks); } // extension reloaded
  }, 2000);
})();
