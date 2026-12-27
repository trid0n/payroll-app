# CLAUDE.md — project notes

Notes for a future Claude session with no memory of this one. Read this before
changing anything.

---

## What this is

**Support Beyond — Timesheet, Rates & Km Calculator.** It turns a raw Jibble
time-tracking export into a checked, SCHADS-award-correct pay breakdown per
employee, tracks km reimbursement and allowances, and cross-checks the result
against what was actually entered into Payroller.

It used to be a double-click-and-open HTML file with everything in
`localStorage`. It is now a web app: one static `index.html` served by Vercel,
with the data in Supabase (Postgres). The React app itself did not change in
that move — see "How the port worked" below.

### Business context

- **Business**: Support Beyond, a disability support worker business in
  Warragul, VIC. ~14 casual support workers.
- **Time tracking**: Jibble. Staff clock in/out via the app; the business
  exports a **"Weekly Raw Time Entries"** CSV each week. This is a specific
  Jibble export — a different "Weekly Raw Timesheet" export looks similar but
  lacks the shift notes column this app depends on for km/break/sleepover
  detection.
- **Payroll**: Payroller. Hours are manually re-entered into Payroller from
  what this app calculates. The Payroller cross-check feature exists because
  that manual re-entry is where mistakes happen.
- **The routine**: payroll is run on a **Sunday**, covering the
  **Saturday-to-Friday week that finished on the Friday just gone**. So on
  Sunday 29 Nov the week being paid is 21–27 Nov.
- **Award**: SCHADS, casual SACS-classified employees, Victoria. Rates are
  updated roughly once a financial year from a Fair Work pay summary.

---

## The stack, and why

One static `index.html` on Vercel. Data and nothing else in Supabase. A GitHub
Actions cron keeps the free-tier Supabase project from pausing. Vanilla
everything — **no build step, no bundler, no package.json, no server process.**
The file you edit is the file that gets served.

Do not introduce a framework, a bundler or a build step. The entire value of
this arrangement is that there is nothing to keep alive. This machine has no
`node`, no `npm`, no `gh` and no `supabase` CLI, and the app is expected to keep
working without them. `python` resolves to the Windows Store stub, not an
interpreter — for text processing, use Git Bash's `awk`/`sed`/`grep` or
PowerShell.

### How the port worked (and why it was cheap)

The offline app routed **all** of its persistence through a single shim:

```js
window.storage.get(STORAGE_KEY)        // -> { key, value } | null
window.storage.set(STORAGE_KEY, json)  // value is one big JSON blob
```

That was the whole surface. So going online meant reimplementing
`window.storage` against Postgres and changing **nothing** in the ~3,100 lines
of React below it. The SCHADS calculation engine that was validated against real
payslips is byte-for-byte the code that was validated. Keep it that way: if you
need new persistence behaviour, put it in the online layer, not in the app.

The only edits made to the app source during the port were mechanical:

- the three `import` lines became `const { useState, ... } = React` etc.
- `export default function App()` became `function App()`, with
  `window.__PayrollApp = App` at the very bottom (the compiled source runs
  inside a function scope, so `App` has to be handed out explicitly)
- the 16 `lucide-react` icons are now hand-rolled inline components with the
  same API, so there is no icon package to load at runtime. `Icon` forwards
  only the props it names — `size`, `style`, `className` — so anything else
  lucide accepts is dropped in silence. `className` was itself missing until an
  animation on an icon mysteriously never played; add a prop here rather than
  wondering why one has no effect.

### JSX with no build step

The source is JSX, so something has to compile it. It sits in a
`<script type="text/x-jsx-source" id="app-source">` tag — inert to the browser —
and is compiled at runtime by `@babel/standalone`.

Compiling ~190KB on every page load is about a second of nothing, so the
compiled output is cached in `localStorage` keyed by a hash of the source
(`compileApp()`). Edit the source and the hash changes, so **a stale cache is
not possible**. On a cache hit Babel is never even downloaded.

If the app ever fails to start after an edit, the first thing to check is
whether the edit is valid JSX — a syntax error surfaces as the "Could not start
the app" screen with the Babel message in it, not as a silent failure.

**A `{/* comment */}` cannot be the first thing inside a `return (`.** It is an
expression, so the element after it makes two, and Babel reports
`Unexpected token, expected ","` pointing at the element rather than at the
comment. Put it *inside* the element, or use a `//` line above the `return`.
This has cost a build more than once.

**No backticks in the big `<style>{` … `}</style>` template literal**, comments
included. A markdown-style `` `overflow: hidden` `` in a CSS comment there
closes the literal and takes the whole app down with
`Unexpected token, expected "}"` — and Babel's reported line number is counted
from the start of the app source, not the file, so it points at code hundreds
of lines from the edit. If a style-block edit breaks the build, grep the block
for a stray backtick before reading anything else.

---

## File map

```
index.html                     the whole app. Edit this. Served as-is.
  ├─ <head>                    splash CSS + pre-paint theme
  ├─ script #1                 THE ONLINE LAYER (config, db, window.storage, stash, compile)
  └─ script #app-source        the React app, ~3,100 lines of JSX
guide.html                     setup guide, and where the extension is downloaded from
extension/                     Chrome extension that fills Payroller. See "The Payroller filler"
  ├─ official.js               reads public holidays and Fair Work's rates once a day
  ├─ remote.js                 also loaded by the app on a phone
  └─ live.html / live.js       unseen page: the app during a run, and Watch live
mail-extension/                reads Payroller's sign-in code from Gmail, in another Chrome profile
logo.png                       the supplied Support Beyond artwork, untouched
supabase/schema.sql            run this in the SQL Editor. Re-runnable.
supabase/repair-columns.sql    run if saves start failing
supabase/lock-down.sql         optional: put the app behind a login (not run)
.github/workflows/keepalive.yml  6-hourly read + write so Supabase doesn't pause
.github/workflows/reminder.yml   the Sunday reminder, with .github/reminder/remind.mjs
sw-run.js                      the phone's "Signed in" notification, sent by the PC
sw.js, manifest.webmanifest    the phone's side of it, with icon-180.png and icon-512.png
vercel.json                    passes on Fair Work's pay guide PDF and the PC's alerts to Apple, nothing else
robots.txt                     noindex (there is no login — see below)
archive/                       the pre-online originals, for reference. Do not edit.
```

Inside `index.html`, useful landmarks in the app source: `DEFAULT_LEVELS` and
the other constants at the top, `T_DARK`/`T_LIGHT` and `makeStyles(T)` for
theming, `function App()` about a third of the way down, then the small
presentational components below it.

---

## Access model — read before touching RLS

**This deployment has no login.** Anyone who opens the URL can read and edit all
of the payroll data, including employee names and pay rates.

**The repo is also public** (github.com/trid0n/payroll-app), so the project URL
and anon key are published, and with the policies below that is full access to
the data. Liam was told this plainly before the first push and chose it anyway.

Both were his explicit decisions, made after the trade-offs were spelled out.
They are not oversights, and not something to "fix" unprompted — but they are
also not settled forever, so if he asks about tightening things up, the two
independent levers are repo visibility and `supabase/lock-down.sql`.

Access is written as an explicit `using (true)` RLS policy rather than by
disabling RLS, so the intent is visible in the schema. `robots.txt` plus a
`noindex` meta keep the deployed URL out of search results, though they do
nothing about the repo.

If he ever changes his mind, `supabase/lock-down.sql` is written and ready — it
needs a matching login screen in `index.html`, and the file carries the sketch
for it. Both halves have to land together or the app locks itself out.

---

## The online layer

All of it is in the first `<script>` block of `index.html`.

### Data shape

The app holds one JSON blob. It is split in two on the way to Postgres:

| In the blob | Where it goes |
| --- | --- |
| `levels`, `levelOrder`, `roster`, `aliases`, `holidays`, `kmSettings`, `allowances`, `themeMode`, `lastBackupAt` | `payroll_config.data` — one JSONB column, one row (`id = 'main'`) |
| `committedSheets` | `committed_sheets` — one row per payroll week |

**Everything that can be JSONB is JSONB, deliberately.** Every column is a
migration a human has to run by hand in a dashboard; a JSONB blob absorbs shape
changes for free. Adding a new setting to the app therefore needs no migration
at all. Only put something in its own column if you need to query or sort by it
— `date_from`/`date_to` on `committed_sheets` are lifted out only so the table
is legible in the dashboard.

### The rules the layer follows

Each of these exists because of a specific failure mode. Do not remove them
because they look defensive.

1. **Paging on `committed_sheets`.** Supabase caps a REST response at 1000 rows
   with **no error and no warning**. A plain `.select('*')` on a table that
   grows per user action silently truncates, and it reads as "my data didn't
   save" while the rows sit safely on the server. The read is paged with a
   stable `.order('id')` — `range()` without a stable sort skips and repeats
   rows. Verified with 2,350 seeded rows: 4 requests, no gaps, no duplicates.
2. **Upsert-and-prune, never delete-then-insert.** Deleting all rows and
   re-inserting leaves a window where the table is empty; a refresh in that
   window destroys everything. Instead the current set is upserted and only
   genuinely-departed ids are deleted, tracked in `store.savedIds`.
   `store.savedJson` additionally skips re-sending rows whose JSON hasn't
   changed — a save that edits one week out of 2,349 sends exactly one row.
3. **Sheets are written before config.** If the second write fails, the visible
   result is a committed week whose km hasn't been added to anyone's YTD yet,
   which is obvious and fixable. The other order bumps YTD km with no sheet to
   explain it, and re-committing would double it.
4. **Writes are serialised** through `store.writeChain`. Two overlapping writes
   could otherwise prune rows using a `savedIds` picture built before the first
   one landed.
5. **A failed initial load is fatal, on purpose.** If the load fails, the app
   does not mount. Mounting anyway would show `DEFAULT_ROSTER` as if it were the
   real roster, and the first edit would overwrite good server data with the
   defaults. It retries three times with backoff first, and `store.loadFailed`
   makes any later `set()` throw rather than write.

### Keeping the database awake

Supabase pauses a free-tier project after 7 days without "sufficient activity",
and does not define the term. A daily read is not enough: the workflow read
`payroll_config` successfully on 18 consecutive days and Supabase still emailed
to say the project was scheduled for pausing. The ping therefore **writes** — it
PATCHes `keepalive.pinged_at` — and runs every 6 hours.

The write goes to its own table for a specific reason: the obvious shortcut,
writing to `payroll_config`, would bump its `updated_at` every few hours, and
`replayStash()` decides whether unsaved work is stale by comparing the stash's
timestamp against exactly that column. A heartbeat there would make the app
throw away real unsaved work.

The workflow fails loudly if the write fails, which is deliberate — a heartbeat
that has silently stopped is how the database gets paused without anyone
noticing. `PGRST205` there means `supabase/schema.sql` hasn't been re-run.

**It stopped on 19 Nov 2026**: GitHub had disabled it for inactivity, and nobody was told.
`reminder.yml` now enables both workflows on every run, which is meant to restart that count
(not proven). The state is at `api.github.com/repos/trid0n/payroll-app/actions/workflows`.

Two failure modes no amount of workflow tuning fixes: GitHub disables scheduled
workflows in a repo with 60 days of no activity, and the schedule is best-effort
(which is the other reason it runs four times a day rather than once). If this
keeps happening, the honest answer is the paid plan, not a cleverer cron.

### The unsaved-work stash

Firing a pending save on unload does **not** work — the request is async and the
browser tears the page down long before a round trip completes. What works is
synchronous: `stashUnsaved()` parks the unsaved blob in `localStorage` on
`pagehide`/`visibilitychange`, and `replayStash()` writes it on the next load
*before* the app loads anything else, so nothing has to reconcile against
already-loaded state. This also survives a crash, a killed tab or a flat
battery.

- `pagehide`, not `beforeunload`: `beforeunload` is unreliable on mobile Safari
  and blocks bfcache. `visibilitychange` covers backgrounding the tab, where the
  page can be discarded without `pagehide` ever firing.
- The stash is cleared **only** after a save that covers all of it.
- A stash older than the config row's `updated_at` is dropped, not replayed — it
  came from a session that was superseded on another device, and replaying it
  would undo the newer work.

### The loading screen

A failed initial load is fatal and a slow one blocks the whole app, so the
splash is on screen for every cold start. It is the Support Beyond bird inside
a 144px loader ring, and **nothing else**.

- **There is no text on it at all**, at Liam's request — no wordmark under the
  bird, and no status line. `splashMsg()` went with the line it wrote to, and
  with it the two messages it used to show: "Preparing the app (first run on
  this device)…" while Babel compiles, and "Connection trouble — retrying…"
  between the three load attempts. A load that is struggling now looks exactly
  like a slow one; a load that actually *fails* still lands on `showFatal`,
  which has all of its own text and is the only screen here that must be
  readable. The loader carries `role="status" aria-label="Loading"`, which is
  all a screen reader gets now.
- **The bird is a crop of the one `logo.png`** — no second asset, no sprite
  sheet, and the artwork stays untouched. The scale that makes a slice fill its
  box is `W/sw` and `H/sh` as percentages, and the position along each axis is
  `sx/(W-sw)`. Measured on the real 2172×724 file, the bird is x 71–502,
  y 242–513; the crop's right edge is the same ink-trough boundary
  `buildHeaderLogo()` finds at runtime. **Re-measure if the artwork is ever
  replaced** — see the logo-split note under Testing for why a gap-based split
  is wrong here.
- **Don't recolour any part of this artwork with `filter: invert()`.** The
  wordmark was drawn that way for one day: black letters on transparency,
  inverted to white for the dark theme. It is correct per spec and rendered
  correctly in every browser available here — **and on Liam's it came out as a
  white block with the letters knocked out of it**, an inversion that had taken
  the transparent background with it. If a recoloured wordmark is ever wanted
  back, paint it as a `mask` instead: the crop supplies the alpha and a colour
  variable supplies the ink, so nothing outside the letterforms is ever painted,
  whatever a browser decides to do with alpha. That is also what
  `buildHeaderLogo()` does for the header bar, by canvas.
- **The pattern is one accent arc at r=60, on two clocks.** Rotation 1.9s, dash
  length 2.4s — deliberately coprime-ish, so the sweep grows and shrinks as it
  travels instead of settling into a visible loop the way a single-clock spinner
  does. It is drawn as three
  equal pieces fanned out and closed up by rotation alone. **Animate nothing here but transform and opacity:** it used to change the dash,
  which the page's own thread draws, and that thread is busy starting the app, so the ring stuttered (Liam). The angles are the old dash's.

  **There is no second ring, and don't add one back.** There have been two: a
  dotted track at r=68, which Liam had removed as "the dotted lines", and then a
  smooth counter-rotating arc in the border colour at the same radius, which he
  had removed as "the grey line". What answers "it looks a bit empty" is the
  dash floor and the halo below, not another stroke.
- **The arc never shrinks to a stub.** It used to breathe down to 18 of its 377
  — about 17° — which read fine while a dotted track sat behind it, but on its
  own those were exactly the moments that looked empty. The floor is about a
  fifth of the circle now (70/377), checked by stepping the dash animation
  through a full cycle.
- **A blurred disc behind the mark, not a radial-gradient** (`.sb-loader::before`,
  `--sb-glow`, breathing on 3.8s). Without it the bird's dark underside blends
  into the page. A gradient's falloff is linear, so wherever the transparent
  stop sits there is a visible edge and it reads as a plate rather than as
  light; blur is Gaussian and has no edge. It is the pseudo-element's document
  order that keeps it under the svg and the mark. Only the glow breathes —
  something that also turned or pulsed would compete with the arc.
- **If the arc turns up in the top-left corner of the screen, a comment in the
  head CSS is broken.** An editing slip left a second `*/` mid-comment, which
  dropped the `.sb-loader` rule that follows it — so the loader measured 0×0,
  and `.sb-loader svg { inset: 0 }` resolved against `#sb-splash` instead and
  drew the ring at the viewport origin. The giveaway is that **the bird still
  looks perfectly centred**, because `.sb-mark` is `left: 50%; top: 50%` with
  its own negative margins, which lands in the same place against either
  ancestor. Measure `.sb-loader` before believing anything else about this
  screen: 144×144 or the stylesheet is broken.
- It is an indeterminate loader on purpose. The load is one Supabase round trip
  of unknown length; a progress bar would have to lie.
- `prefers-reduced-motion` slows both rings to 6s rather than stopping them —
  something still has to say the app is working.
- **It stays until the page has stopped moving** (`holdSplash`): saved figures, the logo and, on a paired phone,
  the PC's first answer. Lifting it at mount let each of those shift the page mid-fade, which Liam saw as jitter. 4s at most.
- **The handover out of it is 0.8s**, not the quarter-second it started as. The
  splash is the only thing on screen, so a short cut reads as the page being
  swapped out from under you. The CSS transition and the `setTimeout` in
  `dismissSplash()` that removes the node are a pair: the timeout has to outlast
  the fade or the node is torn out part-way through it. Measured: 803ms from
  `.sb-gone` to zero, removed at 1184ms.
- All of its colours are the `--sb-*` custom properties, for the reason in
  "Invisible error message" under Testing: the splash is painted before React
  exists, and a hardcoded colour here was once invisible in light mode.

### Save diagnostics

In the browser console:

```js
startSaveDebug()   // then reproduce the problem
dumpSaveLog()      // console.table of everything that happened
stopSaveDebug()
```

Entries go to `localStorage`, **not the console**, because the moment worth
seeing is usually the one that tears the page down and takes the console with
it. Off by default; costs one string compare when off.

---

## Core business logic

The part most worth understanding before changing anything. These rules were
reverse-engineered against real Payroller payslips over many iterations and
verified to match exactly. If you touch the overtime engine, **re-validate
against real payslip data** — grab a real CSV + payslip pair, not synthetic
data, and check every bucket, not just the total.

### Rate levels

`DEFAULT_LEVELS`: `l21`, `l22`, `l24`, `custom13`, `admin`. Each has 8 rate
fields — `hourly, afternoon, night, saturday, sunday, publicHoliday, otTier1,
otTier2` — except `admin`, which has `flat: true` and pays every hour at
`hourly`. `custom13` is a negotiated individual rate structure, not a standard
award level.

### Dates in the export are month first

`toISODate` reads Jibble's dates as **month/day/year** (`11/28/2026`), and
**`parseJibbleCSV` refuses the whole file if any shift's date can't be read**,
naming the value. An unreadable date used to come through as `null`, which did
two things: `baseDayType` priced the shift at the weekday rate (a Sunday quietly
underpaid), and `shiftDetailDays` threw on it and blanked the page. Out-of-range
values are rejected too, so a day-first export (`28/11/2026` → "month 28")
fails loudly instead of landing on days that don't exist.

**Write test CSVs month first.** A day-first test file used to import "fine" as
nonsense dates — weeks labelled "May 12 – Jul 12" — and now it is refused.

### Stitching split entries back together (`mergeContinuousSegments`)

Jibble sometimes records one unbroken stretch of work as two entries — a clock
out and a clock straight back in, most often right on midnight (out 11:59pm, in
12:00am). Segments for the same person are merged when the gap between one
finishing and the next starting is **≤ 5 minutes** (`CONTINUOUS_SHIFT_GAP_MINUTES`),
including across a date boundary. The merged segment keeps the *first* one's date
and clock-in, so classification follows the start of the work.

This matters because an unmerged second segment starts a "new" shift: it takes
the new day's base rate, and it can never reach the night window, which only
opens to a shift that ran through midnight. Pay ended up depending on whether
someone pressed a button.

**The threshold must stay tight.** Merging across a long gap is the Donna bug
(see `splitSegmentByWindow`'s comment): a genuine broken shift, a morning block
and an evening block, became one long evening shift. There is a regression test
for this in the harness — a 9am–1pm plus 4pm–8pm pair must stay two segments.

### Day-type classification (`baseDayType`, `splitSegmentByWindow`)

1. Public holiday beats everything else.
2. Otherwise Saturday / Sunday / weekday, from the calendar date.
3. **Up to midnight the starting day governs.** Only on a weekday is that day
   split by time of day: before 8pm = ordinary weekday, 8pm–midnight =
   afternoon. Saturday, Sunday and public holiday shifts are **never** carved up
   by time of day — the whole of that day is one rate.
4. **Once a shift ticks over midnight the hours belong to the new day**, and take
   that day's rate or the overtime rate, whichever is higher. This applies at
   *every* midnight the segment crosses, not just the first — `splitSegmentByWindow`
   walks the days one at a time, and each of them gets the same treatment as
   point 3 (a later weekday day is split at 8pm into weekday/afternoon too).

On point 4, the comparison that happens in `splitSegmentByWindow` is against
`night` — the treatment those small hours would otherwise have had — and it is
**not** a foregone conclusion. On most levels Saturday ($65.38 on 2.2) beats
night ($52.30), but on `custom13` the night rate ($63) is higher than the
Saturday rate ($61), and the higher one has to win. That is why the function
takes the employee's rate card as a third argument; without it the small hours
fall back to `night`. Both call sites pass it — the pay calculation and the
shift-detail display — so the two can't disagree.

The overtime half of point 4 needs no comparison code: `computeWeekBuckets` only
ever converts weekday/afternoon/night hours into OT, and the OT tiers are at or
above the buckets they are taken from. Saturday/Sunday/public-holiday hours are
never converted, and their rates are at or above the OT tiers.

**Consequence worth knowing:** a Sunday shift running into a Monday now pays the
small hours at Monday's night rate rather than at Sunday rate. That reduces pay
for that portion. It was chosen deliberately over "highest of the starting day
too", with the trade-off spelled out.

**All of the above is overridden on an overnight stay** — see the next section.

### Overnight stays

When someone stays the night, the **$60.02 sleepover allowance covers the night
instead of an hourly rate**. So the shift is **cut off at midnight and picks
back up at 8am** on the following day's rate, and the hours in between are not
worked hours at all. `splitSegmentByWindow` implements this by *dropping* the
midnight–8am window rather than re-typing it, so those hours leave the pay run
entirely.

**A segment can run for several nights, and each night is cut separately.** A
shift clocked in Monday 4pm and out Thursday 10am loses midnight–8am on each of
the three nights and earns three allowances — never one cut running from the
first midnight to the last morning. `midnightsCrossed` counts the nights.

This is what `endDateISO` is for. A clock-out is only a *time of day*, so
without the out-date a segment can only ever be read as crossing one midnight,
and a longer one gets squashed into a single night with its hours scaled up to
compensate — which is what produced the "68.57 raw hrs against a 20-hour split"
readings. The date was in the CSV's Out row all along and was being discarded;
`parseTimeEntriesRows` now keeps it. The daily export has no out-date, so
segments from it fall back to the old one-midnight assumption.

A **missed clock-out** therefore now reads as what it is — one very long shift,
priced hour by hour across the days it covers — rather than a short span with
its hours scaled up. The arithmetic is right; the data still isn't, and the fix
is still to correct the clock-out in Jibble and re-import. The `+Nd` marker
beside the Out time in the shift detail exists to make that visible, since a
clock-out is only a time of day and a three-day shift otherwise looks like an
ordinary morning finish.

That window is the `night` bucket, which is why this matters so much: on an
overnight, up to eight hours of night rate are replaced by one $60.02
allowance. Getting the classification wrong is a several-hundred-dollar error
in whichever direction it goes.

- **Detection is deliberately split.** A note saying "sleepover" is trusted on
  its own (`isOvernightByNote`, which also requires the segment to actually
  cross midnight). Times that merely *look* like one — crossed midnight and
  still running at 3am, `OVERNIGHT_MIN_END_MINUTES` — raise a **question in the
  import gate** instead, alongside the km questions and holding back the week's
  figures the same way. Times alone cannot distinguish a sleepover from a
  genuine *active* night shift, and those pay completely differently.
- **3am is the business's own line**, not an award rule. Late enough that an
  ordinary late finish isn't swept up, early enough not to miss a night that
  ended before the usual morning.
- **One night is one allowance.** `sleepoverFor` takes `Math.max` of the
  note-derived count and `midnightsCrossed`, never their sum, so a segment that
  matches both isn't billed twice. One note saying "sleepover" on a three-night
  segment still pays three.
- **Overtime sees the whole segment as one continuous shift**, however many
  nights it spans. The paid hours arrive in blocks either side of each unpaid
  night, but every part carries the segment's *start* date, so they all count
  against one 10-hour check rather than being spread over the days they fall on.
  The unpaid nights never reach `computeWeekBuckets`, so sleeping hours can't
  push anyone into overtime. Worked examples:
  - 4pm→10am overnight = 8h + 2h = **10h, no OT**; answered "not an overnight"
    it is 18h and 8h of OT.
  - Mon 4pm→Thu 10am (66h recorded) = 24h unpaid across 3 nights, **42h paid,
    32h of it overtime** (2h tier 1 + 30h tier 2), plus 3 × $60.02. This is a
    deliberately large number — it is what "continuous for overtime" means over
    three days, and Liam asked for it explicitly.
  - The same span Fri→Mon lands 16h on Saturday and 16h on Sunday, which are
    both outside the daily check, so it is only **4h of OT** (Saturday's own
    12-hour rule).
- **Hours are scaled before the window is dropped**, so a break Jibble already
  deducted spreads across the paid blocks in proportion instead of landing
  entirely on one.
- **`flatRateOnly` people go through the split too**, purely to lose the unpaid
  night. Their pay still ignores which window an hour fell in, but paying the
  night hourly *and* paying the allowance would bill the same night twice. The
  windows sum to the recorded hours on every ordinary shift, so this changes
  nothing except on an overnight.
- **Edge case worth knowing:** a shift that qualifies but finishes *before* 8am
  loses everything after midnight. An 8pm→5am answered "yes" pays 4h afternoon
  plus the allowance, and the five hours from midnight to 5am are gone. That
  falls straight out of the rule as specified, and the gate is what stops it
  happening to a shift that was genuinely worked awake.
- **The 3am threshold only decides whether to ask.** Once a segment is confirmed,
  every midnight it crossed is a night. Any segment running more than one night
  is past 3am by definition, so the single `OVERNIGHT_MIN_END_MINUTES` test
  covers both the one-night and multi-night cases.
- **Saturday OT on a multi-day segment is keyed to the segment's start date**
  (`satDayTotals` in `computeWeekBuckets`), not to the Saturday itself. With one
  Saturday in the span that still produces the right figure; a segment long
  enough to contain two Saturdays would pool them. Pre-existing, and left alone
  because Saturday OT is validated against real payslips — but it is now
  reachable in a way it wasn't before.

### Overtime (`computeWeekBuckets`) — the trickiest part

Two **independent** checks; whichever produces the bigger number governs (they
do not stack):

1. **Daily**: any Mon–Fri day where weekday+afternoon+night exceeds 10 hours in
   that single day. Sat/Sun/PH are excluded from this check entirely.
2. **Weekly**: `weekday + afternoon + night + saturday` exceeds 38 across the
   week. Saturday *counts toward* the 38-hour pool but is never itself reduced
   by it.
3. `totalOT = max(dailyExcess, weeklyExcess)`. If weekly governs, the OT comes
   out of the **weekday bucket only**. If daily governs, each day's excess comes
   out of that day's own buckets — night first, then afternoon, then weekday.
4. Tiers: `otTier1 = min(2, totalOT)`, `otTier2 = max(0, totalOT - 2)`.

**Saturday has its own separate overtime rule**, layered on afterward: the
threshold is **12 hours**, not 10, and there is no under-2-hours grace tier —
hours past 12 go straight to `otTier2`. Computed per Saturday date and added in
at the end.

**Saturday OT lands in the same `otTier2` as weekday OT, and that is correct.**
Both are paid at the same rate and Payroller prints one line per tier, so they
have to be summed or the cross-check could never match. The consequence is that
`otTier2` can read as a single figure with two unrelated sources — a week with
30h Mon–Fri plus a 12.4h Saturday shows `otTier1 2.00, otTier2 2.40`, where the
2.00 and 2.00 of the 2.40 are *weekly* overtime (pool 42 − 38 = 4) and only the
0.40 is the Saturday's hours past 12.

That reads like the Saturday produced 2.4h, which is why `computeWeekBuckets`
also returns **`otSource`** — `{ saturday, weekly, daily }`. It exists purely to
be printed under the OT2+ cell ("2 + 0.4 Sat"); it is **not** extra hours, it is
the same hours labelled. It is lifted out of `rawBuckets` before the `truncate2`
pass in `perEmployee`, since running that over an object would put a `NaN` in the
committed sheet.

### Km reimbursement

`kmSettings` (`underTaxable`, `underExempt`, `overExempt`, `threshold`; defaults
`$0.08 / $0.91 / $0.99 / 5000km`). Below the YTD threshold, km split into a
taxable-and-super component plus an exempt component; above it the whole amount
is exempt. YTD km is tracked live as sheets are committed, and the app flags
when someone is about to *cross* the threshold mid-week — a real
action-required moment, since the business has to update that person's rate in
Payroller by hand.

### Auto-detection from Jibble shift notes

- **Km**: matches `26km`, `26 kms`, and the common typo `26kn`. **A note that is a number and nothing
  else is km** (`bareKm`, Liam's rule), and is counted without asking. Any other bare
  number in a note becomes an **approval candidate** rather than being silently
  trusted — a stray number is more often a golf score than a missed km figure.
  A number followed by am or pm (`5pm`, `5:30 p.m`, `5-9pm`), or by any other letter and m that isn't km (`5om`), is never asked about
  (Liam asked).

  Those candidates are asked **as a gate straight after the import**: while any
  are unanswered, `reviewOpen` holds back the whole week's figures and shows
  the questions instead. They used to be asked inline, one prompt buried in each
  person's km cell, which meant hunting the table for them while reading km
  totals that were still going to change. Answering every question is the only
  way out — there is deliberately no skip, so a week's figures can't be read
  while a number is still undecided. Answering the last one drops the gate.

  The questions have no card chrome and no separators — not even the rule
  that used to sit above the whole gate, which Liam asked to be rid of, along
  with the gap it needed; the gate now only spaces itself from something that
  is actually above it (the Show all controls, or a wrong-week line). The panel
  centres. The note box is a fixed `KM_QUESTION_WIDTH` with its contents
  right-aligned inside it: that is what keeps every row's Yes/No in the same
  place while the cluster still centres. Sizing it to the note instead moves
  the buttons around, and pinning them to the panel edge strands them away
  from the question.
- **Breaks**: `"N break(s) @ $X"` or `"N break(s) at $X"` (both separators occur
  in practice), matched against the two configured break-allowance amounts.
- **Sleepovers**: notes containing "sleepover", "slept over", or "overnight
  stay" — or, with confirmation, a segment whose clock times read as an
  overnight. See "Overnight stays" above; the note and the times are
  deliberately treated differently, and the counts are deduped, not summed.

### Missing weeks in Km's History

A week with no committed sheet shows as a dashed placeholder in the list rather
than as a silent absence — a week that never got imported is otherwise
invisible, because nothing is there to notice.

- **Never assume a week start day.** **This business's payroll week runs
  Saturday to Friday** — Jibble exports came back as Aug 15–21 and Sep 5–11,
  both Sat→Fri. An earlier version anchored each sheet to the Monday on or
  before its `dateFrom`, which put the placeholders on the wrong grid: a
  "missing" Aug 17–23 rendered directly beneath a committed Aug 15–21,
  overlapping it and reading backwards down the list.

  `missingWeekRuns` now steps in 7s from a real sheet's own `dateFrom`, so it
  inherits whatever shape the weeks actually have without being told. If a gap
  ever looks off by a few days, this is the thing to check first — and the fix
  is *not* to hardcode Saturday.
- **Counted backwards from the later sheet**, so a placeholder can never overlap
  it. Raggedness (nobody clocked on until the second day of a week) absorbs into
  the older side, where `dateTo` is already ragged anyway.
- **Rounded to the nearest week.** Genuinely consecutive sheets sit 5–9 days
  apart once ragged start days are allowed for, so nothing is reported until
  they are 11 days apart. `dateFrom` is only the earliest day anyone actually
  worked, not a period boundary, so some tolerance is mandatory.
- **Only gaps *between* committed sheets** (`missingWeekRuns`). The current week
  has no sheet until it is committed, and neither does anything before the first
  week ever committed; flagging those would be a permanent warning that means
  nothing.
- **One row per missing week**, each naming its own seven-day span, so a
  three-week break is three rows. Liam asked for this specifically over a single
  summarising row per gap.
- Two sheets inside the same week collapse to one week, so a split import can't
  invent a gap.

### The FY dropdown in Km's History (`exportFY`)

It used to do nothing but label the PDF. Liam: "this dropdown does nothing
currently. I want it to store the data for that year". It now picks which
financial year the whole tab is about. **No new storage**: every committed sheet
already carries its dates, so a week belongs to `fyOfISO(sheet.dateFrom)` and
nothing needed re-keying or migrating.

- The list, the empty state, **Delete all** (now only the year on screen, and
  its confirm says which) and the PDF all follow the selected year. Committing
  a week switches the dropdown to that week's year, so you see where it went.
- **`kmYTD` only ever moves for current-year weeks** (`sheetCountsToYTD`). It
  is reset at rollover, so deleting or correcting a week from an earlier year
  used to subtract from this year's figure — reachable for the first time now
  that past years are on screen.
- For a past year the expanded week's third column is that person's total over
  that year's weeks (`kmTotalsForFY`), and so is the PDF; the current year keeps
  `kmYTD`, which can carry a hand-entered opening figure the sheets don't.
- Gap placeholders are still computed over **all** sheets and then filtered by
  each missing week's own date, so a gap straddling 30 June splits between the
  two years instead of vanishing from both.
- The choice is not remembered across a reload; it opens on the current year.
- **Changing year glides the card's height** (`chooseFY`) instead of jumping.
  The old height is read in the handler, before the swap — by the time an effect
  runs the new list is already laid out. The list wrapper is `display: flow-root`
  so the children's top margins count the same with and without the slide's
  `overflow: hidden`; without it the slide ends a margin short and snaps.
  Duration scales with distance (550ms + 1ms per 4px, capped at 1.1s) on an
  ease-in-out curve: a fixed 0.4s over a 2,000px change read as a lurch.
- **Shrinking plays the OLD year closing**, not the new one. With the new
  (shorter) list swapped in at once, a shrinking box hides only blank space and
  reads as a jolt; Liam wanted it to close in on the weeks one by one, mirroring
  the grow. `chooseFY` takes a static `cloneNode` of what is on screen before
  the swap; the effect puts it in `kmGhostRef` (an absolute layer React never
  renders into, so foreign nodes there are safe) and hides the real list until
  the slide ends, then crossfades 220ms. Both layers are `flow-root` so the copy
  lines up to the pixel. Re-picked mid-shrink, the ghost is what gets copied.
  **`overflow: hidden` must outlast the crossfade**, not just the slide: the
  ghost is the old year at FULL height, and releasing the clip when the slide
  ended let it spill below the card for the 220ms fade — Liam saw it as the
  list jolting back open at the last week. Check: `scrollHeight` must never
  rise during a shrink.
- **The page follows the dropdown, both ways.** If the dropdown row was on
  screen when the year was picked, a rAF loop `scrollBy`s its drift each frame,
  so it stays put and the scroll rides the slide's own easing: growing ends at
  the bottom of the list, collapsing eases back up. The loop runs until the end
  timer stops it (not on its own clock — frames can arrive late and a timed-out
  loop left the page short), and the last correction runs AFTER the height is
  released, against the final height.
- **Never read the box's layout at its new height before pinning it.** The
  effect used to set `height: ""` and measure the box; that one layout at the
  short height made the browser clamp the scroll straight to where a collapse
  ends, so the page jumped there on click and the slide played out below it
  (Liam: "jolting to the target destination"). The box is pinned at the old
  height first and the new height is read off the inner content. Check: scroll
  read synchronously right after the option click must equal scroll before it.
- **The current year is marked**: an outlined "current" pill on its row in the
  open list. There was also a blue dot on the closed trigger; Liam had it
  removed — the pill when the list is open is enough. It is a generic
  `note` field on a `Dropdown` option, unused by the other dropdowns. The pill
  sits on its own line UNDER the label: beside it, it widened the whole menu
  (Liam: "too wide"), since the panel is as wide as its widest row. Under it,
  the menu stays the trigger's 130px.

### Per-person km history (Current Rates tab)

The table reads **Name, Level, Km YTD, Km rate now, Km to threshold, then the
six rates** — km first, at Liam's request, because the km figures are what gets
read and acted on every week and the rate card is reference. The rate cells
carry their own roomier padding (`rateTdStyle`/`rateThStyle`, 15px ×
`RATE_CELL_PAD`) and 80px click targets: eight click-to-copy figures at the
table's ordinary 9px were fiddly to hit, and a mis-click copies the wrong rate
into Payroller with nothing on screen to show it happened. A hairline on the
Hourly column's left edge separates the two groups.

**Three constants hold that hairline in place, and all three are empirical.**
They answer two different questions, and conflating them cost a round of
fixes — Liam asked twice to "centre that middle line" and meant the second one
both times.

1. **`KM_DIVIDER_PAD` (34) centres the line in its own gap.** It is the Hourly
   column's left border, so the space either side is whatever the two
   neighbours' padding happens to be, and they are not alike: the km cells
   carry the table's ordinary 9px while a rate cell carries `RATE_CELL_PAD`
   *plus* the slack inside an 80px `ClickCopyEdit` holding a ~38px figure.
   Without the extra right padding on "Km to threshold" the line sat 9px from
   the km figures and 43px from the dollar ones. It now measures 36.5 / 35.7
   on a data row.
2. **`RATE_CELL_PAD` (13) and `KM_GROUP_PAD` (3) make the two halves equal.**
   That is the thing Liam was actually pointing at — he sent a screenshot with
   an arrow drawn under each half and wrote "the left looks smaller than the
   right". It was: 632px of km columns against 710px of rates, because there
   are five columns on the left and six on the right. A line centred in its own
   gap to the pixel still reads as off-centre when it divides the table
   unevenly, which is why centring the gap alone changed nothing he could see.

**The mechanism is worth knowing before touching either figure.** Once
`KM_GROUP_PAD` makes the km columns hungry enough, the rate group settles at
exactly its own minimum — `6 × (80 + 2 × RATE_CELL_PAD)` — and the km group
takes the whole remainder. So `RATE_CELL_PAD` *is* the dial: it sets the right
half directly, and the left half is whatever is left. That also makes the split
stable, which the old arrangement was not: it is 10px out of ~1310 at every
width from 1366 up, because both sides are pinned rather than sharing surplus.

- **`KM_GROUP_PAD` goes on the four columns BEFORE the divider column, never on
  the divider column itself.** Widening that one pushes the line right and
  leaves the "Km to threshold" text stranded behind it; widening the four
  before it carries that text along, so `KM_DIVIDER_PAD`'s balance survives
  untouched.
- **The km cells are `whiteSpace: nowrap`, and the Name column opts back out.**
  The extra padding costs each km column content width, which is what made
  "over threshold" and "$1.05/km exempt" break across two lines at Liam's own
  window size. nowrap fixes that but raises the table's minimum width, and with
  it on every km column the table began scrolling sideways at 1395 rather than
  1272. Name is the one column whose content wraps harmlessly when squeezed, so
  it keeps `whiteSpace: "normal"` and the scroll threshold lands back at ~1300.
- **Re-measure all three if the rate cells stop being 80px, or if the roster
  gains a name longer than "Melanie J Butler".** The km group's minimum is the
  sum of its text, so a longer name moves the scroll threshold.

Clicking anywhere on a person's row opens their week-by-week km for the current
financial year, with a running total — the breakdown behind their Km YTD.

- **The whole row is the target**, not just the Km YTD figure behind a chevron,
  which Liam found no one would guess. The chevron is gone. The cue is the
  name: a real `<button>` (`.sb-personname`, so the row has a keyboard target
  with `aria-expanded`) that turns accent blue on row hover and stays blue
  while open. It had a dotted underline first; Liam found it messy.
- **The rate cells stop the click** (`stopPropagation`) and keep the default
  cursor, because clicking a rate copies it — a copy must not also open the
  row.

- The financial year is derived from today (`fyOfISO`, 1 July to 30 June), not
  from the `exportFY` dropdown, which lives on the Km's History tab and would be
  invisible here. `kmYTD` is reset at rollover, so the current FY is what that
  figure represents.
- Weeks where they drove nothing are kept, not skipped. A km history with holes
  reads as missing weeks, which is the thing the Km's History placeholders exist
  to flag.
- The panel is `position: sticky; left: 0` inside the row. The rates table is
  far wider than the screen and scrolls horizontally, so a panel laid out across
  the full row would have its columns off to the right; sticky pins it to the
  visible edge.
- **It is a closed-off block, in the same shape as a shift-detail day**: a
  tinted header strip, hairline-separated rows, one border round the lot, 560px
  centred in the sticky strip. It was a borderless table centred in a strip as
  wide as the window, and Liam's words were that the gaps either side were
  awkward — a bare table floating in that much space reads as a hole in the
  table above it rather than as margin. The border is what turns the gutters
  into margin. Divs, not a nested `<table>`, so none of `.sb-table`'s own rules
  can reach it.
- The running total should land on the person's `kmYTD`. If it doesn't, a sheet
  was deleted or a YTD was edited by hand after the fact — useful to know, which
  is part of why the column is there.

### Did you import the right week? (`weekImportStatus`)

**The actual routine: payroll is run on a Sunday, for the Saturday-to-Friday
week that finished on the Friday just gone.** On Sunday 29 Nov that is 21–27 Nov.

Jibble's export screen remembers the last range you used, so pulling the same
week twice — or last month's — is easy, and nothing downstream would catch it:
the figures would be a correct pay run for the wrong seven days. The import card
therefore names the week it just read and says how it sits against the week that
*ought* to be being done:

- already committed → **committing again updates that week's entry**
- a week or more behind → names the week you'd normally be doing instead
- the current week → "that week isn't finished yet"
- otherwise → "the week just gone"

`PAYROLL_WEEK_END_DOW` (Friday) is **the one place the week's start day is
assumed rather than derived**, and it is only ever used to answer "which week
should this import have covered". Never use it to place anything on a week grid
— `missingWeekRuns` steps in 7s from a real sheet's own dates precisely so it
can't be wrong about that, and a Monday assumption there was a real bug.

Compared in **whole weeks**, not exact dates, because `dateFrom` is only the
earliest day anyone actually worked: nobody clocking on until the Sunday, or
nobody working the Friday, both still read as "the week just gone".

The grace window falls out of this naturally — a week stays "just gone" from the
Saturday it ended until the following Friday, and only reads as behind once the
*next* week has finished. `weekImportStatus` is a pure function taking `todayISO`
so this is testable on any date; the `useMemo` just feeds it the real one.

It renders *outside* the `shifts.length === 0` block that wraps
the upload controls. That block hides as soon as a week loads and one-at-a-time
takes over, which is exactly when you most need telling which week you're on.

**The green tick is the `correct` flag on the result**, not the tone. "ok" also
covers a week whose dates couldn't be read, which is unchecked rather than
right, and a tick on that would be a lie. `T.tickGreen` is the only green in
either palette — every other confirmation in the app is `T.good`, which is the
accent blue. Liam asked for green specifically here because this line is read in
passing. **Don't spread it:** if every confirmation is green the tick stops
carrying any information.

**A right week gets a brief pill at the top of the card** (`weekOkFlash`,
`weekOkOpen`, `.sb-weekok`): green tick, the dates, "the week just gone". It
opens its own space in a CollapseBody, holds for `WEEK_OK_FLASH_MS` (2.6s) and
folds shut, so the card has no standing gap above "Skip to commit" — Liam asked
for that dead space gone, and the pill was what had been sitting in it. Only an
import arms it (`weekOkPending`), because the check also changes when a sheet is
committed. The same tickGreen rule applies — it shows only on `correct`.

- **It waits for the import's grow to finish** (`IMPORT_GROW_MS + 120`). The
  grow pins the card to a height measured without the pill, so opening during
  it is clipped and then snaps when the pin is released. Measured: released at
  902ms, pill opening 950–1220ms, no jump.
- **The tick's `animationDelay` matches that**, because the pill is mounted
  closed: undelayed, the pop finishes before anyone can see it.
- **No shadow** — the CollapseBody clips to its box.
- **Where it sits took five goes**, all of which Liam turned down: a
  full-screen tick, a fixed toast at the top of the screen (over the logo,
  "visually unappealing"), the bottom ("too out of the way"), straddling the
  card's top edge ("don't overlap container boundaries"), and centred in the
  card's top gap (which was the dead space). Don't move it out of the card again
  without asking.

**The pill is the only word on a right week.** The card has no week line for it
— Liam had it removed after trying it as a serif title (too loud) and as a line
that folded away after 4s. The line only renders for a week that is wrong or
unreadable, and the Skip row's 16px top margin only applies under it.

**A wrong week shows only the dates and the warning icon**, with the reason as
a hover tip (`WeekWarn`, also on keyboard focus) that opens ABOVE the dates
with a neutral border, on one line with a pointer down to the dates — below
them it covered the km questions, and a two-line box over the header edge
read as messy, which is why the reasons are worded short. It is
portalled to `<body>`, because the line sits inside a CollapseBody whose
`overflow: hidden` cut off anything drawn above it. Liam found
the sentence across the card too much. A styled tip, not `title`, which is the
browser's own. A script `.focus()` does not trigger `:focus-visible`, so test
the tip with a real hover.

**A wrong week also gets a Re-upload chip** beside it (`onReupload`, its own
hidden input — the import controls are gone by then in one-at-a-time). It
clears everything keyed to people before applying the new file: hour, km,
break and sleepover overrides, copy ticks and the name mapping, or edits made
on the wrong week would land on the same people in the right one. It skips the
tick beat, since the button that plays it isn't on screen.

**`commitSheet` clears the import in the same batch as it adds the sheet**, and
that ordering is load-bearing. The check reads `committedSheets`, so any render
that has the new sheet while the week is still loaded answers "already
committed" — and `resetImport()` used to come *after* the `await persist(...)`,
so for the length of two Supabase round trips the card accused you of
re-importing the week you were in the middle of committing. Liam saw it as an
error flashing up on commit. There is nothing to catch this but the ordering:
`persist` swallows its own failures, so moving the reset earlier costs nothing.

### Holidays and pay rates from the official pages (`extension/official.js`)

Once a day the extension reads Business Victoria's page for this year and next, and Fair Work's
SCHADS pay guide, and writes what it found to `payroll_config`, row `official`. It is public
information, so unlike the phone's rows it isn't locked. The app reads the row as it loads.

- **New holidays wait for his yes** (Liam asked; they were added by themselves at first), in the Public
  holidays block with the page's own row quoted. `officialSeen.holidays` is every date decided on, so one
  turned down or deleted isn't asked about again. Put off, one comes back two weeks before the day.
- **A date that changes is asked about as one move** (`was` in `undecidedHolidays`; Liam asked), and a yes swaps
  it, or both days would pay. Matched by `holidayKey`, as his list and the page word some names differently.
- **A week containing an undecided holiday stops at the question gate** (`pendingHolidayQuestions`), on the
  PC and the phone. Keep that: without it the day is quietly paid as an ordinary one.
- **The AFL Grand Final Friday has no date until the fixture is out**, so it comes back as `pending`
  and is looked for again every day. From August the app shows a banner if it is still missing.
- **Rates always wait for his yes**, in the Award update tab. Below Fair Work's starts ticked, above
  starts unticked, as paying more is allowed. `officialSeen.rates` keeps the banner from asking
  twice about the same guide. Only labels of exactly "Level 2.1" are compared; "Custom (1.3)" is just
  checked against the minimum for 1.3.
- **Review later** (`officialSeen.later`, Liam asked) hides the banner and leaves a number on the cog and
  the Award update tab until it is answered. A newer guide brings the banner back.
- **Source opens Fair Work's PDF in the browser** (Liam asked). Theirs only downloads, so `vercel.json` passes it
  on from `/fair-work-pay-guide.pdf`, marked to open. It has no date in its address: always their current one.
- **This replaced the PDFs he is sent.** The guide is one Word file with every level in it, at
  `calculate.fairwork.gov.au/payguides/pact/MA000100/<yyyymm>01`. A date with no guide answers 200
  and empty. `readGuide` takes the "Social and community services employee - Casual" tables, which
  matched his rates to the cent. Pasting a PDF's text is still there as a fallback.
- The guide's own headings and rows are kept too (`tables`, `quotes`), and shown under each difference
  (`GuideExcerpt`, Liam asked). They must stay word for word: they are how he checks the reading.
- A guide applies from the first full Saturday to Friday week on or after its date, so
  `officialRateCheck` compares against the week being paid, not today.
- The km rate can change part-way through a guide ($1.05 to 28 Feb 2027, then $1.01). Taking a new
  one moves `overExempt` and the taxable part under the threshold; the $0.91 is the tax office's.
- A page that doesn't read as expected is refused and the last good answer kept. The holiday page
  names each weekday, which is checked against the date.
- **Business Victoria answers 403 to a headless browser** and to plain curl. Test in a normal window.

### The setup guide and the extension download (`guide.html`)

For somebody new taking this over, at Liam's request: simple before complete. **When a step in the
app or extension changes, change it here too.**

- **On a phone it opens inside the app** as a tab (`openGuide`, `#sb-guide`), at Liam's request, as going back from
  the page loaded the app again. `guide.html` knows by `APP`: it hides its header, sets its frame's height and scrolls the app.
- The download is zipped in the browser from the files the site is serving, so it is always the
  latest. **A new file in `extension/` or `mail-extension/` must be added to `FOLDERS` in there**, or
  the download won't install.
- A web page can't open `chrome://` addresses, so its links ask the extension to (`open-chrome`), and
  copy the address if there is no answer.
- Raise the version in `manifest.json` with every change. The app compares it with the one
  installed (`data-sb-version`) and says when there is an update. Chrome can't update an extension
  loaded from a folder by itself; only the Chrome Web Store does that.

### The holiday list running out (`holidayYearPrompt`)

This is now the fallback, for when the daily check has stopped working.

Once the last date on the holiday list has gone past, a banner sits above every
tab until a new year's dates are loaded, with a button that switches to the
Edit Rates tab, opens the bulk-import disclosure and preselects the year.

- **It is derived from the data, not dismissible.** The condition is simply
  "the latest holiday on the list is before today", so it clears the moment —
  and only the moment — there is a holiday still ahead. A "remind me later"
  flag would have to be stored, and would then be the thing that goes wrong.
  It survives a reload for free, which is what "keeps prompting on opening"
  needs.
- **A run-out list is otherwise invisible.** Nothing flags it: every week just
  quietly prices a public holiday as an ordinary day. That is a silent
  underpayment, which is why this is the one thing in the app that nags.
- The year asked for is `max(year of the last holiday + 1, this year)`. On 27
  December that is next year, even though this year isn't over; a list left
  stale for years asks for the current year rather than one already gone.
- `vicHolidaysUrl(year)` replaced the hardcoded `VIC_HOLIDAYS_URL`, which
  pointed at the 2026 page — Business Victoria publishes one page per year, so
  a fixed link goes stale on 1 January, exactly when it is needed.
- The bulk-import loader is a toggle over a `CollapseBody`, controlled by
  `holidayLoaderOpen` so the banner's button can open it. It was a native
  `<details>` until Liam asked for it to slide open rather than snap. Note the
  testing gotcha about driving controls inside a closed disclosure further
  down — it applies to this one.

### The km rate lines (`kmCheck`)

Below the threshold the same distance is split into a taxable component and an
exempt one, so Payroller prints **two** "Cents per KM" lines for it; above the
threshold it's all exempt and prints as **one**; a week that crosses the
threshold has both halves and prints three.

None of this shows up in the totals — every line carries the same distance, so
the units comparison passes regardless — while the person is quietly paid the
wrong amount. The lines themselves are the only tell.

**This is how you know a threshold-crossing was actioned.** The app warns before
committing that someone is about to cross and needs their rate changed in
Payroller by hand; `kmCheck` is the other half, confirming from the payslip that
it actually happened. Someone over the threshold whose lines still carry an
under-threshold rate gets told so in those words.

Two things are tested, in this order:

1. **The count**, which needs no assumption about how a rate is formatted.
2. **The rates**, against this person's expected set. This catches what the
   count alone cannot: a single line at the *old* exempt rate is still a single
   line, so the count passes and only the rate shows it's stale.

A line whose rate didn't parse is skipped for step 2, never counted as wrong, so
a formatting surprise degrades this to a count-only check instead of silently
passing everything. A paste with no `kmLines` array at all passes rather than
failing, so an older paste can't fail a week over something never captured.

3. **That the lines agree.** Within a component they're the same kilometres, so
   they must carry the same distance. The totals can't show a disagreement —
   the component takes the largest line, so a short one just disappears.

**Largest WITHIN a component, summed ACROSS components** (`kmLineGroups`,
`kmTotalFromLines`). The under-threshold taxable and exempt lines are one
distance split by tax treatment, so summing them would double it; a crossing
week's under and over portions are genuinely different distances, so taking the
largest would lose one. Plain `Math.max` reported a 40-under + 10-over week as
40km rather than 50. Neither plain max nor plain summing is right for both —
that's the trap, and it's why the "Other - General" handling nearby looks
contradictory but isn't.

If a rate can't be placed against the configured ones, the total falls back to
the old largest-line reading rather than inventing a figure from a grouping it
can't trust.

**The crossing-week expectation of three lines is unverified** — no real payslip
from a week where someone crossed the threshold has been seen. If one turns up
printing something else, that is the case to fix.

### Brytnie's 40% tax (`brytnieTax`)

Her tax is a flat **40% of pre-tax pay, to the nearest dollar**, not whatever a
tax table gives. The figure depends on that week's gross, so it can only be
worked out once the week is in Payroller. The loop is:

1. enter the week in Payroller, paste the payslips here
2. read the figure off the panel above the comparison table
3. set her tax template to it, re-enter, paste again
4. the panel turns green and confirms

**It is an instruction, not a pass/fail, and deliberately stays out of
`rowMatches`.** On the first paste of every week her tax is *expected* to be
wrong — failing the whole cross-check for it each time would train you to ignore
a red banner.

**The stale deduction has to be added back.** The payslip being pasted usually
still carries *last week's* flat amount, deducted from this week's figures. If
the net were used as the base, each week's figure would be 40% of the week
before's net and the number would walk downwards forever. So: an explicit gross
line is used when there is one; failing that the net is grossed back up by
whatever tax is on the slip. With no tax line at all the net *is* the gross.

**Nothing renders on a week she didn't work** — she simply won't be in the paste
— or on a zero-gross row.

**The payslip labels are guesses.** No real Payroller payslip has been seen; the
gross/net/tax patterns are a spread of plausible labels. Two things guard that:
`grabMoney` returns `null` rather than `grab`'s `0`, so "not found" can't
masquerade as a real $0.00 and have the app confidently name a tax figure of
nothing; and the panel prints how it arrived at the base ("read from the paste
as $250.00 net + $150.00 tax added back"), so a misread line is visible instead
of silently producing a number that gets typed into a payroll system. **Narrow
these patterns the moment a real paste shows the actual wording.**

The figure itself is a `ClickCopyEdit` (not editable) like every other number
that gets typed into Payroller. **It copies the bare number, not the formatted
dollars** — a `$` in a tax template field is one more thing to delete. It is
given a fixed width for the usual reason.

#### Setting her tax automatically (`settleTax` in `payroller.js`)

A week Brytnie works is finished by the extension, at Liam's request. A week she doesn't
work she is excluded, and her tax is left alone.

- **No payslip is needed.** Once the week is saved, its View screen has a table with
  Earnings and Tax columns per person, found by heading. The 40% rule matched a real week
  there to the dollar.
- If the tax is wrong: People, her name, `employee-summary-edit-button` (the pencil;
  **`employee-summary-delete-button` is right beside it**), the Template tab,
  `input[name="taxAmount"]`, Save. Then the same pay run is opened with Edit, checked and
  saved again, and the tax is read back. Only then is the week stored for committing.
- The tax box sits under an on/off switch. No box means the switch is off, and it stops.
- It moves by Payroller's side menu, as a page reload would end the script. One that
  happens anyway is caught by the `saved` step and reported.
- If it stops here the hours are already saved, and the message says so. The week is then
  committed by hand.
- The app sends the rate as `flatTax`. `taxByHand` stays for an older extension, which
  still stops for a person.
- **Not seen on the real site:** the side menu keeping the page loaded, the Template Save,
  and saving again picking up the new amount. Payroller says it applies "when they are
  created or updated". The read-back at the end is what catches it if not.

### Faith is always paid exactly 2.5 hours

`FAITH_WEEKLY_HOURS`, set in `perEmployee`: 2.5 ordinary hours every week, whatever Jibble says and
with or without shifts there (Liam, 21 Dec 2026). It **replaces** her clocked hours. Until then 2.5 was
added on top when filling and forgiven in the cross-check; now both sides say 2.5 and any difference
flags. Her km, breaks and sleepovers don't count either: her shifts go to `unused`, not `shiftsByRoster`.

**Names in the comparison table are buttons** (`jumpToPerson`) that switch to
one-at-a-time on that person — a mismatch is read against their shift detail,
which is otherwise the far end of the page and up to fourteen arrow presses
away. It sets the index directly rather than going through `stepFocus`: this is
a jump from elsewhere on the page, not a step along the run, and the cross-check
can be open in "Show all" where there is no current index to animate from.

### The Payroller filler (`extension/`)

A small unpacked Chrome extension that types a checked week into Payroller's
Edit pay run screen. A web page can't touch another site, so it has to be an
extension. Plain files, no build step, installed from this folder via
`chrome://extensions` → Load unpacked.

- `bridge.js` runs on the live app. It sets `data-sb-filler` on `<html>` before
  React starts, which is the only thing that makes **Send to Payroller** appear
  on the cross-check card. The app posts the week, the bridge puts it in
  `chrome.storage.local`. Nothing goes to Supabase or the repo. It is dropped
  after 24 hours so last week can't be filled into this week's run.
- `payroller.js` runs on Payroller and shows **Fill and save this pay run**. One press
  does everyone: the staff list is one scrolling list, not pages. (Only about
  five cards are in the DOM at a time, which first read as paging.)
- **With no problems it presses Review, then Save** (Liam asked, 20 Dec 2026; before
  that it was never to submit). **Never "Save and send payslips" or Report STP.**
  Save is found by `savePayrun` and its text must be exactly "Save". Save is
  followed by a "Send payslips" box, where it presses "Save only" and leaves the "Do
  not show again" tick alone, then by the STP declaration, which it closes with the
  X: "Report" there signs it and lodges with the ATO. Each button is clicked once,
  never retried, as a second Save could make a second pay run. The X is found by
  where it sits; its real markup has not been seen.
- **Anything in the warning colour stops the save** (`.bad`). Before Review everyone
  is read back once more (`recheck`), and the period must cover the week sent: on
  the edit screen before anything is touched, then again on the Review screen
  (`cy-review-payrun-modal`). The app sends `dateFrom`/`dateTo` for this.
- **A week the extension saves is committed in the app by itself** (Liam asked). The
  app sends the finished sheet record along with the week; after Save the extension
  stores it as `saved`, and `bridge.js` hands it back when the app says `ready` or
  straight away if it is open. The app ignores a week overlapping one already
  committed, or km would double. `claim` in `background.js` stops two open tabs both
  committing it. A week he saves by hand is still committed by hand.
- **A week Brytnie works is saved twice**, with her tax set in between. See "Setting her
  tax automatically".
- **Whatever needs his OK is asked, not stopped at** (`settle`, `askAll`), all in one list, on the phone
  and in the panel, so he never has to go to the PC for it (Liam, 26 Dec 2026). Each line carries what
  can be done about it (`line.ask.actions`): try again, exclude, leave as they are, carry on without
  them. An added sleepover row is asked about too, as its tax Option is assumed to be the same as a
  break's. It only stops where no answer would fix it, such as a rate missing from the app.
- **A week crossing 5,000km is not asked about.** He said to trust the app's split. It is only listed.
- **Clean people aren't listed.** Only problems and unusual changes are: a changed
  ordinary rate, a removed allowance, figures on someone excluded. Those last three
  don't stop the save.
- **It watches Payroller's own requests** (`pace`, a `PerformanceObserver`), because
  of the block described below: it waits while 15 or more went out in the last 10
  seconds, leaves 600ms between people, and stops without saving on a 430.
  **Keep the wait before New pay run and Edit.** It was taken out in 4.1 because Liam noticed
  the pause, and Payroller answered 429 that evening (20 Dec 2026, very likely the cause, not
  proven). It mostly passes while the hours are worked out.
- **A 429 gets one retry**: a minute's rest, then a fresh list and the filling over again. Never
  after Create or Save, and `background.js` holds that line too. The phone is shown which request
  was refused and how many came before it, which is how to find the real limit.
  The total is printed after a save, so the first real figure will come from there.
- **Cards are made to match the app**, at Liam's request: a card that is already
  right is left untouched, so pressing it twice changes nothing; anything else is
  corrected, which deletes Extra hours rows that aren't the app's, removes "Other -
  General" rows at a rate the app doesn't have, and changes the ordinary rate
  ("anything that differs, give the app power to change"). Allowance types the app
  has no figure for, laundry say, are left and stop the save.
- **Allowance rows left at 0 are binned** (his request). That is why km and break
  rows can also be *added*: a later run may start without them.
- **No shifts means excluded** (⋮ → Exclude from this pay run); **shifts but not in
  the run means included**. The app therefore sends the whole roster with a
  `works` flag, which is also how "no shifts" is told from a name it has never
  heard of. Not automatic, but asked about: someone
  with no shifts but leave or an untracked payment on their card, and everybody, if
  more than half the run would go (a half-imported week). It never uses
  "+ Add a new employee".
- **The panel hides on the Review screen.** The edit cards stay in the DOM beneath
  it, so it could otherwise change figures unseen. Told apart by `savePayrun`.
- **Every extra rate is an Extra hours row**, Option left on "Ordinary hours",
  Name from `LEDGER_BUCKETS`. That includes both overtime tiers, taken from Liam
  saying *all* extra rate rows work that way. Payroller also offers "Overtime -
  exempt from super", so this is the place to look if super on overtime is ever
  questioned.
- **Breaks** are "Other - General" / "Subject to tax and super". A missing row is
  added, and one within 12% of a current rate is re-rated (a rate change), never
  joined by a second one. **Rates must match exactly**, to the five decimals Payroller
  holds: it had 21.80998 for 21.81. A one cent allowance here was never asked for, and
  Liam had it removed.
- **Km rows are made to be exactly one set**: $1.05 "Subject
  to tax, Exempt from super" over 5,000; $0.14 with that same option plus $0.91
  "Exempt from tax and super" under it (rates read from `kmSettings`). In the
  app's wording "exempt" on the over-threshold rate means exempt from *super*;
  it is still taxed. Wrong rows are swapped. A crossing week gets
  all three rows.
- Everything is read back off the page before a person is called filled.

Payroller is React: setting `.value` is ignored, so it uses the native setter and
fires `input`/`change`. Fields are found by `name` (`selectedPayRun.psl.N.h`,
`.eh.K.n/h/r`, `.alw.K.u/r`) and `data-testid`. Row bins must be found through the
row's heading: the dropdown arrow in the same row is also a button, and was
clicked by mistake the first time.

**A scripted click on a bin submits the pay run.** The cards are all in one
`<form>` and the bins have no `type`, so they are submit buttons, same as Review.
A person's click gets away with it (React most likely removes the row before the
browser gets to submitting); `.click()` from a script does not. It jumped the page to
Review mid-fill. So every click goes through `press()`, which cancels the default,
and a capturing `submit` listener blocks all submits while a fill runs. **Never
call `.click()` directly in `payroller.js`.**

**Payroller can block the internet connection, and it looks like a sign-in bug.**
After version 1.2/1.3 fills that were submitting the form repeatedly, Payroller
stuck on a loading circle at /login, then showed `Error signing in: "undefined"
is not valid JSON`, in Incognito and on a phone on the same Wi-Fi, but not on
mobile data. Requests were coming back with status 430. What fixed it: router off
at the wall for a few minutes, which gave a new public IP, then signing in again
(clearing Payroller's site data if the error persists). Check the IP really
changed: `Invoke-RestMethod https://api.ipify.org`. A phone hotspot is the way
round it. That the submits caused the block is likely, not proven. Version 1.6
then did a full real run (11 filled, 3 excluded, week Dec 12 - 18, 2026) with every
line clean. Its request count has never been measured.

**The panel is only in the page while an open pay run is.** Payroller's React root
is the whole document, so an extra element present during a page load is a
hydration risk. Added after Chrome got stuck on /login; whether the panel caused
that was never established.

**Payroller closes any open menu when the page scrolls, and takes cards out of
the DOM when they are scrolled away** (the staff list is virtualised). Both broke
the first real run: focusing an off-screen box scrolled the page, which shut the
Pay item menu ("the menu didn't offer Extra hours"), and a held card element went
stale. It never showed in a tall window, so **test at about 650px high**. Hence:
`focus({ preventScroll: true })`; `intoView` before opening any menu, with a
retry; cards passed around as a function that looks the person up again; and
`sweep` scrolling the list to find everyone. No scroll events fire in a tab that
isn't on screen, so a fill pauses there, and a mock in a background pane tab
fails in a way that looks like a bug.

**Seen on the live page:** typing hours, and adding and deleting several Extra
hours rows in a row at 650px high.
A full real run then filled 9 people in one press (week Dec 12 - 18, 2026).
**Not yet confirmed live:** adding an Allowance row and setting its two dropdowns,
and including. Binning zero rows ran live without complaint. Exclude opens from the
⋮ *svg* only (a click on the box around it does nothing) and its menu is drawn
twice, one copy hidden, under `employee-dropdown-menu-N`; choosing it opens an
"Exclude this employee" box with Cancel and Proceed, which names nobody, so a box
already open is cancelled rather than confirmed. Excluding three people this way worked live on 1.6.
The Include list's container and
button were read off the real page, but with nobody in it; what an entry looks like,
and whether Exclude asks for confirmation, are guesses that fail with a message.
**Include employee(s) is switched off while Payroller adds somebody**, so a press then does nothing (`addingDone` waits), and pressing a name that is already in takes them
out again. Both read from its public page code after a real run stopped there on 27 Dec 2026.

#### Updating people's templates (`fixTemplates` in `payroller.js`)

A new pay run copies each person's rates from their details under People, so before it is opened
anybody whose rates changed has them corrected there too (Liam asked, exact numbers).

- `tplDone` in `storage.local` holds the rates each person was last checked against, so People is only
  opened for somebody whose rates in the app differ from that. The first run does everybody.
- **Template tab:** km, break and sleepover rates already there. Km becomes one $1.05 row or the two
  under rows, by `kmPast` from the app (year to date after this week). Nothing else is added.
- **Pay rates tab:** the base rate, which is the ordinary rate without the casual loading shown on
  the Employment tab. Units, deductions, super and tax are never touched.
- **It never stops a run**, as the week's own cards are corrected anyway. Someone it can't do is
  named at the end and tried again next run, after everybody else. A half-made change is dropped by
  loading the page again; `run-step` "templates" is what stops that going round in circles.
- Field names, tabs and the "Employee details have been updated" message are from Payroller's public
  page code (the chunk with `employeeTamplateForm`, their spelling). **Not yet seen live.**

### Getting the week from Jibble (`extension/jibble.js`)

Liam asked for the week to be exported from Jibble and loaded by itself. With the
extension installed, **Get Dec 12 - Dec 18 from Jibble** sits beside the upload
button. It always asks for `lastCompletedWeekEnd`, and the file goes through
`applyImport` like an uploaded one, so the week check and the km/overnight
questions still apply.

- `background.js` opens Jibble in its own tab and holds the job for 12 minutes in
  `storage.session`. `jibble.js` does nothing in any other Jibble tab.
- **Signing in is his.** Signed out, it waits and carries on afterwards. It never
  reads the login token.
- **Three organisations are all called "Support Beyond".** The right one is the red
  badge in the middle, recognised by its id (`ORG`; an id, not a credential). It
  switches by clicking the red one, once, then checks the id.
- The week is in the address: `/timesheets/overview/<Saturday>/week`.
- **The Export panel opens on "Timesheets list" every time**, which has no shift
  notes. Both ticks are set and read back, then checked again off the request
  itself. An unexpected parameter on that request means a filter is on in Jibble,
  which would leave people out, so it stops.
- **How the file arrives:** the start request answers with an id, and Jibble's page
  later sends the browser to its storage address plus that id. The extension closes
  the Jibble tab, then tries that address itself every 2 seconds for a minute. A
  content script can't see the page's own requests, hence `jibble-hook.js` in the
  MAIN world, which only listens.

**Confirmed on real Jibble:** the panel, the ticks, the organisation list and the
start request. **Not yet confirmed:** fetching the finished file from the storage
address (worked out from Jibble's code), the login wait, switching organisation,
and that closing the tab beats Jibble's own download.

### The whole week from one button

Liam: "press one button … have it open up everything it needs and do it all". The
extension's toolbar icon (`icon.png`, the bird cropped from `logo.png`) does it.
`background.js` fixes the week at the press (`lastWeek`) and holds the run in
`storage.session` as `run`. Pressing it mid-run shows the app's page instead of
starting a second run.

**The PC has the phone's run screen** (27 Dec 2026, Liam asked). `RemoteRun` draws both: `PC_RUN` is the PC with
the extension, `RUN_UI` is either. The PC's goes page to `bridge.js` to `act` (`HERE`, `page-run`), with no
pairing code and no database. `run.page` is the app's tab; `run.remote` stays for the phone alone, so sign-in clicks,
zoom and alerts don't happen on the PC.

- **Everything stays behind the app** (`mind`). Two windows side by side was tried first; Liam hated the jolting. Payroller and Jibble open as
  tabs behind it. Chrome stops drawing a tab that is behind, so the `debugger` permission tells Payroller's to act as if it were in front
  (`Emulation.setFocusEmulationEnabled`), for the whole run. **He agreed to this use on 27 Dec 2026**, on Payroller's own pages only, never a sign-in one (`canShow`).
- **That alone isn't enough: `keepDrawing` takes tiny pictures of the tab too, and throws them away.** Without them real Chrome froze the hidden tab for a second
  at a time, and a real run on 27 Dec 2026 found only the first 4 people and offered to leave 7 "unpaid". Headless Edge doesn't freeze, so **test this in real Chrome with a real
  window** (one parked off the screen will do). `sweep` also waits for frames to be really drawn (`painted`) and for the list to be scrollable, and looks twice before calling anyone missing.
- If it stops being drawn for 4 seconds, Payroller comes forward (`run-front`).
- `mind` brings a tab forward only for a sign-in, or Jibble if it is still going 20 seconds after it is needed, then the app again.
- **If he presses Cancel on Chrome's bar** the run carries on with Payroller in front (`noGrip`), and the app comes forward for questions.
- Watch live and this share the one hold Chrome allows (`grip`, `hold`, `letGo`). Don't attach the debugger to Payroller's tab any other way.
- **The visible page only shows the run; the unseen one does the work.** So the
  cog, Undo and theme are locked during a run (`locked`), or a change there would be lost at the commit. Only the one that did the work may commit (`claim`).
- **By hand must always work** (Liam asked): upload, one at a time, cross-check, commit. The page unlocks and the upload button comes
  back if the extension stops answering or a cancel isn't taken in 10 seconds (`stuck`).
- Tested in Edge with stand-ins for Jibble and Payroller, km question and commit included. **Not yet seen on the real sites.**

Three phases:

1. **check** - Payroller's pay runs list is read first, at Liam's request, before
   anything is changed. If the week is there, that pay run is used; a second is never made.
   It no longer asks first: Liam wanted a week done before **checked, and only what is wrong
   corrected**. `checkExisting` reads every card against the app before anything is typed. Nothing
   wrong means nothing is saved, and the app still takes the week in. What was corrected is listed on
   the phone (`status.result`).
   One that is STP Reported is asked about first, with the differences, and only if there are any.
   In a finished pay run, people with no shifts who are paid nothing the app tracks are left alone (`leaveIdle`): the
   first live check of a reported week (25 Dec 2026) had three, and it offered to correct them, then refused.
   In a reported week, hours that are out by under 0.05 for a person are left and listed (`closeEnough`, Liam asked).
   Payroller's guide says to press Edit, then report STP again to correct the ATO. **That report is always his.**
   Not seen live: editing a reported week, and what its row says once it is saved.
2. **app** - the app works **in an unseen page**, see below. The pay maths lives in the
   app, so it has to be loaded somewhere: don't copy the engine into the extension.
   **Every run gets the week from Jibble again** (Liam asked), never one already on screen or from an earlier run. Changes made by hand only go in with Send to Payroller.
3. **fill** - the list is loaded afresh, then either Edit on the existing pay run
   (`openExisting`) or New pay run and Create, once (`openNew`).

**The app runs unseen** (4.2; Liam: "is there a way to pull from the app like its open without
opening it"). `live.html`, an offscreen page, loads the live app in a frame, with `bridge.js` in
it, so there is still one copy of the pay rules.

- `HIDDEN` stands in for a tab id. Chrome can't message a frame in there directly, so `toApp`
  goes through `live.js`. Never pass `HIDDEN` to a `chrome.tabs` call.
- Chrome allows one offscreen page, so Watch live shares it. It closes only once neither needs
  it (`dropPage`); open and close only inside `inPage`.
- **A real tab is used instead** (`moveToTab`) when the page hasn't
  loaded within half a minute, and when the app stops a run from the phone, so the shifts can be seen. It
  carries on with the Jibble file it already has. A run from the phone asks only on the phone.
- It stays until the week is committed, then goes. A failed save is tried four more times; after
  that the phone is told and a tab takes over (`commitInTab`).
- `background.js` hands a saved week to one app only (`claim`). Other open copies then refresh,
  or an edit in one would save old figures over it.
- Tested by running the real extension in Edge with a throwaway profile (`--load-extension`,
  `--headless=new`, driven over `--remote-debugging-port`), with stand-ins for Jibble and
  Payroller. Worth doing again: a page can't stand in for how Chrome treats an offscreen frame.
  **Not yet seen:** a run like this in his Chrome on the real sites.

**Jibble is fetched from the moment the run starts** (`fetchEarly`), in a tab behind Payroller,
whether or not the week is already there (Liam asked, as signing in takes a while). The file is
held in the job as `csv` until the app asks for the week (`useEarly`). It is only a head start: a
failure is silent and the app's own request then runs in front as before. The app's questions
still come after Payroller's. **Not yet seen live:** Jibble exporting from a hidden tab.

**Dates are checked at every step:** the export request, every shift in the file, the list
row, the period on the View or New pay run screen, and Review before Save. **The edit
screen shows no dates at all**, which is why the screens either side of it are used.

**Saved is only believed from the list** (Liam's screenshot of a finished row): this week,
status "Saved", and the gross total Review showed. Otherwise the week is not
auto-committed and it says so.

**It asks about** a shift with no clock-out (the parser drops those, as they have no hours;
`unfinished` names them) and one shift over 24 hours (`auto.gap`): carry on, fetch the week again
once it is fixed in Jibble, or stop. **It still stops for** two pay runs for the week, or any
other week offered.

**Redoing a committed week updates its entry** (Liam asked), by hand or by the extension.
`sheetsForWeek` matches on the payroll week, not exact dates, as the first day worked can change.
The entry keeps its id and only the difference in km goes on the YTD, so a repeat moves nothing.
`kmPayFor` takes the old entry's km off first, or the 5,000km split would be wrong. A week that
only partly overlaps a committed one is still left alone.

**The run closes the tabs it opened** once the week is saved and committed (`closeSoon`, `closeTabs`; Liam asked), 2 seconds
later (half a minute was too slow for him). Each page is asked first (`run-over`), and Payroller's says no if anybody has clicked in it since, as that may be him
reporting STP. A run that went wrong keeps its tabs. The extension can't read a tab's address, so don't rely on that.

**Nothing is loaded twice** (Liam noticed long pauses). The app is loaded unseen as the run starts
(`loadAppEarly`), and after the check `run-fill` tells the pay runs list already on screen to carry
on. Either is loaded afresh if it is over 2 minutes old.

The missing clock-out check only runs here. A week uploaded by hand still drops
those shifts without saying so.

**Seen on real Payroller:** the list, the View screen of a saved pay run, Edit opening from
it, and the New pay run box. "Report STP" and "Send all payslips" sit beside Edit, so it
is found by `edit-payrun-button`. **Not yet seen:** what happens after Create, which is
assumed to open the edit screen; where signing in lands; and whether the list refreshes
by itself after a save.

`sweep` used to wait a fixed 120ms after each scroll and skipped people when the page
drew slowly. `drawn` waits for a card across the middle of the list and for the set
of cards to settle.

### Starting it from a phone (`extension/remote.js`)

On a phone (`IS_PHONE`) the PC's state is in the header's left corner (back in the card during a run, as the
header folds away) and the cog in its right. The import screen fills the phone (`.sb-runpage`, `.sb-full`; Liam: "feels like a browser page", not an app): the week, a small tick or
cross for Payroller and for the app, the steps still to come and the Run button at the bottom (he found big panels for the ticks awkward). During a run the steps stretch over whatever room is left. Don't put it back in a card.
Its type stays small (15px steps, 20px circles, 48px buttons): filling the height by making things bigger looked to him like it was "for a grandma with bad
eyesight". The room goes to the gaps between steps. Details sit under their own step and the two ticks under the date: at the right they "float in space". Longer notes are behind See details. The header shows only the logo. There is no CSV upload there, as Jibble's file can't be got onto a phone (Liam).
The Payroller tick is `inPayroller` on the committed sheet, set when the extension saved it or the cross-check
matched, or the last run's status. A week typed in by hand shows a cross, as nothing here can know of it.
Nor Undo, nor a light and dark switch: the phone goes by the one set on the PC, and so does the guide.

Liam: "can I have automation to run the extension on behalf of my pc from my phone". The
app shows **Run this week's payroll** wherever the extension isn't installed
(`RemoteRun` in `index.html`). It reads **Check this week's payroll** once the week is in Payroller, and
**Check STP submitted week** once reported (`runWords`, Liam's words). STP is reported by hand, so
`tellWeeks` reads it off Payroller's pay runs list whenever that is on the PC's screen, and it goes over
as `weeks` with the PC's check-in. The PC picks the press up at once, or within 30 seconds by an alarm, and
does exactly what the toolbar button does.

- **Two rows in `payroll_config`**, `remote-ask` (phone to PC) and `remote-status` (PC to
  phone). No migration was needed. The app only ever reads `main`, so they don't touch its
  data or the stash check.
- **Those rows are public, like the rest of the database, so everything in them is locked**
  (AES-GCM) with a key made from a pairing code. The code is made on the extension's
  Options page, typed into the phone once, and kept only in `storage.local` and the
  phone's `localStorage`. **Never put it, or an unlocked message, in the database or the
  repo:** whoever has it can start a pay run.
- The PC takes each message once, only if it is newer than the last and under a minute
  old. So an old press can't be replayed, or start a run hours later when the PC wakes.
- `remote.js` is one file used by both ends. The app loads it from `/extension/remote.js`,
  so **don't exclude `extension/` from the Vercel deploy**.
- Questions go over as `{ id, text, options }`. Every km and overnight one goes in a single
  list (`items`) and is sent back together, at Liam's request: one at a time meant waiting
  on the PC between each. Answers go through the same setters
  as the buttons on the PC (`autoQuestion`, `answerRef`, `okToGoOn`). Either end can answer.
- **The week still going can be run early** from the phone (Liam asked; behind the cog, so it isn't pressed by accident; a chip in the second row of page buttons, short so it fits there), once the last one is committed. The phone
  sends that week's end (`early`) and the PC refuses if it disagrees. A week imported on or before its own last day
  says so on the card (`ranEarly`), as its two ticks would hide the shifts still to come.
- **Whatever the run needs from him is on the step it is at** (`onStep`, `stepAsk`; 27 Dec 2026, Liam: "try to avoid the popup"), sign-in codes,
  the PC's sign-in and a run that went wrong included. `AskBox` is only for the PC, for a problem with no step to put it on, and for things he opened himself.
  Buttons taller than Cancel's bar lie over the last steps.
- **The km, overnight and holiday questions** are asked on the "Work out the hours" step (`inline`, Liam's pick
  from three), with Yes and No at the bottom in place of Cancel and Start again. The ball rocks while it waits. Once answered it only taps the line, at the speed it was swinging (Liam).
- **A finished run is cleared the next time the app is opened** (`oldNews`, Liam asked), once it has been on screen. Failed runs stay.
- **A run that goes wrong says so there too** (`showProblem`, Liam asked), once, with each person it couldn't sort out. Not when
  he cancelled it or said Stop. The words are whatever the extension ended on, so write those for somebody at the phone.
- **Pressing Run keeps the same list and sets it going** (`phoneSteps`, `useGlide`; Liam: it "jolted"). One `RunSteps` stays from before
  the press to the end, and anything that moves the steps glides them there by transform. Don't swap it for another copy. The steps carry
  the saved rates row from the start, as one arriving late shifted the rest.
- **The question sits in an outlined blue box under its step**, titled "Confirm the km", with the other steps dimmed and a ripple on
  the circle. It was plain grey text, which Liam found too easy to miss. **It lies over the steps below and must not move them** (he found
  that distracting): their names fade out under it, "Needs your answer" takes the place of the step's own line, and Cancel's bar is as
  tall as the Yes and No one.
- **On the last step the ball makes one loop with more momentum (`HEAVY`), not several swings, and shrinks away over the last quarter of it** (Liam). The tick starts almost as soon as the ball sets off round it.
- **One ball marks the step being done** (`rideBall`, Liam's design). It has weight: quick through the bottom of the
  circle, then once the step is done it knocks off the head of the line, drops, bounces on the next circle and rolls
  off again. The step ticks as it drops. It never jumps, and there is only ever one. A steady speed came before this.
- **The list of steps on the phone** (`RunSteps`) only draws what the extension reports in
  `status.steps`, at Liam's request to see what is happening. Nothing in it is made up or
  timed, so don't add pretend progress. `reach` in `background.js` moves it along; `at` in
  `payroller.js` says which step and which person. Jibble's step really runs beside the others, but
  is drawn after Payroller's (`inOrder`): side by side, forked and boxed together were all turned down.
  Brytnie's second fill and save all count as her tax step.
- **The page's top bar and upload button fold away during a run** (`remoteRunning`, `.sb-runfold`),
  at Liam's request, so the steps, video and a question fit one phone screen. Phone widths only. A
  strip of the header stays so the top is still blue.
- **Pulling the phone down past the top shows the header's colour** (Liam asked): it is the `html`
  and `body` background (an iPhone goes by `body`, so `html` alone did nothing), which changes to the page's colour once scrolled so the bottom doesn't go blue too.
  Touch screens only, as on a PC it would show in the gutter kept for the scrollbar.
- **The thin fixed strip at the very top on a phone** is there because iOS 26 is thought to blur whatever sits under the
  clock unless something solid is fixed there. Not confirmed on his iPhone.
- **Cancel and Start again** (Liam asked) work until Payroller's Save is about to be
  pressed (`run-saving`), then are refused, as nobody could say what was saved. Cancelling
  moves Payroller's tab off the page, which is what kills the filler. The next run fetches
  the week and asks its questions afresh. `inTurn` keeps a cancel from landing while the
  run is moving between phases. The PC looks for messages every 3 seconds during a run, and
  every second while a question is open.
- **Coming back to the app loads a newer version by itself** (`mayUpdate`, Liam asked), by comparing the live page's ETag
  with the one it opened on. Only on the Import tab with no run going, nothing asked and nothing typed.
- **After a commit the phone takes in the new figures without reloading** (`storage.refresh`,
  `takeInCommit`). Its copy is older than the PC's by then, and an edit there would save the old
  figures back over the new ones, so saving is refused until the refresh succeeds and Undo is
  cleared. It used to reload the page; Liam wanted the finished steps left on screen.
- **Whether the PC is on** is a third row, `remote-alive`: the extension writes the time
  there every half minute, locked like the others, and the phone calls it off after 100
  seconds of silence. It really means Chrome is running, so the wording says so. Nothing
  here can turn the PC on: a web page can't send a wake-up packet and a PC that is off
  can't run the extension. That needs something always on at home.
- **That row is the fallback.** A line is held open through Supabase Realtime (`link` in
  `remote.js`): the phone asks every 2 seconds while the app is on screen, and 6 seconds without an
  answer means off. Only single words go over it (ping, pong, ask), and its name is a hash of the
  pairing code. `ask` makes the PC look for a press at once. It also keeps the extension awake.
- **The clock counts from the press** (Liam), so the PC takes `startedAt` from the phone's message.
  `endedAt` is fixed when the run is first reported done.
- **Keeping Chrome running** is what the `background` permission is for: it starts Chrome
  with Windows and keeps it going with no window open (Liam asked). It also needs Chrome's own
  "Continue running background apps" setting on, which is his to switch. A run then opens its
  own window (`openPayRuns`). Not yet confirmed on his PC.
- The PC must be on, awake, online and have Chrome running. The screen is kept on during a
  run. If Payroller's page isn't being drawn (locked, or covered), the phone says so.

**Signing in to Payroller** (`signIn` in `payroller.js`), only on a run from the phone.
Chrome's password manager fills the boxes; the extension checks `:autofill`, never reads
the values, and presses each button **once**, because of the IP block. The code is typed on
the phone and deleted from the database as the PC reads it; three tries, then it stops.
The pages are `/login` (`emailAddress`, then `password`) and
`/verify-two-factor-authentication` (`code`), read from Payroller's public page code.

**Chrome holds a saved sign-in back from the page until there is a real click**, and a
script's click doesn't count: the box looked full and Payroller said "Required" (seen live,
20 Dec 2026). So the extension has the `debugger` permission, which Liam agreed to for this
alone, and `realClick` in `background.js` makes one click in the box. It refuses unless the
tab is the run's own, the address is exactly Payroller's `/login`, and the run came from the
phone, and it lets go within 15 seconds. **Don't use it for anything else** without asking. Watch live, below,
and keeping Payroller working behind the app on the PC (`mind`) are the only other uses he has agreed to.
If a step fails, the phone says to sign in on the PC, and a later code is still asked for.

**The password is always his to enter.** Seen live, 20 Dec 2026: the click worked and the email
went in, but Continue then leads to `auth.bookipi.com` (Payroller's parent), where pressing Log in
runs reCAPTCHA. **Don't automate that page**, not even the button: it would be getting round a
bot check. Liam asked several times and was told no each time. On a run from the phone that page is only made
bigger (`zoomed` in `code.js`, `run-zoom`; Liam asked), so he can hit Log in himself over remote desktop, and put back once it has gone.
Its tab is brought in front of everything (`toFront`; Liam asked) as the page appears, and again when he taps Open remote desktop (`show` on the line).
**It minimises the window and brings it back, as that is the only way that worked** with another program on top: asking for focus or opening a
new window left it behind, while Chrome claimed it was in front. A headless test can't show this; it needs a real window. So the
phone is told to sign in on the PC, and the run carries on once Payroller is open again. The
password and phone-code steps in `signIn` only matter if Payroller shows its own older form.

**The sign-in message has to be replaced the moment it is done** (`signedIn`, `run-in`; Liam: "a looong delay"). The
phone's pop-up goes by its wording, and it used to stay up while the code was fetched and Payroller loaded.

**The phone is notified the moment a sign-in on the PC is done** (`nudge`, `wantsHim`; Liam asked, to know when to leave remote desktop).
The PC sends it itself, as GitHub's would take minutes. Its key is its own, made on the PC and kept in `storage.local`, so the phone needs a second
worker (`sw-run.js`, scope `/run/`) to take it. The phone's address is in the locked row `remote-push`. Not sent while the app is on the phone's
screen, nor while Jibble is still waiting for a sign-in too. The first real try sent nothing, as the phone had never left its address and
nothing said so: hence **Test sign-in alert** in the guide (`testSignInAlert`, answered in row `remote-push-said`) and `pushFault` under the sign-in message.
**Chrome refuses the certificate on `web.push.apple.com`** (`ERR_CERT_AUTHORITY_INVALID`, seen only as "Failed to fetch"; Edge accepts it, so test this one in
Chrome). So `vercel.json` passes `/apple-push/` on to it. It is no use to anybody else, as Apple checks each alert is signed with the PC's key. It goes by the words "sign in" in the status.

**Payroller has no longer sign-in to turn on** that could be found (checked 20 Dec 2026): no "keep
me signed in" on its sign-in page, in its public page code or in its guides. How long a sign-in
lasts isn't stated anywhere.

**The 6-digit code after it can be sent from the phone** (`extension/code.js`, on
`auth.bookipi.com`'s `/mfa/email` and `/mfa/auth` only). Liam asked for a paste button; it is on
the phone, as that is where the code gets copied. Checking a code has no reCAPTCHA (sending one
does, so it never presses Resend). It presses nothing: the page checks the code itself once six
digits are in. Three tries, then it is left to him. `run-mine` from a freshly loaded page drops
any question the page before it asked. Seen live, 20 Dec 2026: the phone was asked for the code.
A paste or keyboard suggestion sends itself (`codeChanged`: more than one character at once);
typed digits wait for Send code. **Paste from clipboard** puts anything in the box but only sends
a 6-digit code, as a wrong one uses up a try. Liam's iPhone refuses the button even after he
allows it; the cause isn't known. So nothing redraws while the prompt is up, the message names
the error, and it points to holding the box and tapping Paste, which needs no permission. The suggestion is the iPhone's own, from `one-time-code`, and
a page can't offer the clipboard there.

**The code is fetched from the email first** (`mail-extension/`, 20 Dec 2026). The codes go to a
Gmail in another Chrome profile on the same PC, which the main extension can't see. Liam asked for
it, and said the owner of that inbox agreed.

- `askCode` in `background.js` asks over a line of its own, with its own pairing code, so that
  profile can't start a pay run or read the phone's messages. The phone is asked instead if nothing
  answers in 5 seconds, Gmail is signed out, or nothing has come in 20 seconds. Either can still win.
- It reads Gmail's feed of unread mail (`/feed/atom`), only while a run is waiting, and takes only
  the 6 digits from an exact Payroller subject line. Don't widen that, and don't have it open,
  send or change an email. The code crosses in `remote-mail`, locked, and is deleted as it is read.
- `mail-extension/remote.js` is a copy of `extension/remote.js`. **Change both together.**
- It still does nothing on the password page.
- **Both profiles run with no window.** A restart only brings back the profile used last, so two
  entries under HKCU's `Run` key on his PC (`PayrollChromeMain`, `PayrollChromeCodes`) start each with
  `--no-startup-window --profile-directory`. Tested in Edge: no window opens, both keep running, and
  the profile used last doesn't change, which matters as he doesn't want the other one as default.
- **Two scheduled tasks of the same names do the same every 10 minutes** (27 Dec 2026, Liam agreed). Chrome had restarted by itself
  during the day and only brought his profile back, so nothing answered for the code and the phone was asked. If a code isn't
  fetched, check first that Profile 2 is running: its History file can't be opened for sole use while it is.
- **Not yet seen live:** the feed answering in a real Gmail (its Options page says whether it can be
  read), how quickly a new email shows up in it, and the real sender name, taken to be "Payroller".

**Watch live** (Liam asked for video rather than pictures, 20 Dec 2026) shows the run's Payroller
tab on the phone, only while somebody is watching.

- `hook` in `background.js` attaches the `debugger` permission and Chrome hands over a picture each
  time the page changes (`Page.startScreencast`). `live.html`/`live.js`, an offscreen page, turns
  them into H.264 video, 1080p at about 25 pictures a second (Liam asked for fast, and as clear as YouTube); `LiveView` in `index.html` plays it on a canvas.
- **It goes through Supabase Realtime**, on a channel of its own (`link(…, "video")`), every piece
  locked with the pairing code (`locker`). Nothing is stored. It was a WebRTC call straight to the
  phone until 26 Dec 2026, which never showed on Liam's 5G: that needs a paid relay (TURN). He
  turned down one picture a second, so keep it real video.
- The phone asks with `remote-watch`, then says `here` every 3 seconds; 15 seconds of silence ends
  it. A missing piece makes the phone ask for a whole picture (`key`) rather than draw a mess.
- Measured through the real project: none lost, 630 KB/s with the whole page
  scrolling and 9 KB/s while it is still.
  Supabase's limits are 256 KB a message, which `PIECE` stays under, and 100 messages a second.
- **It starts by itself** with a run (Liam asked), stops when the app is left and comes back with
  it. Stop watching keeps it off for the rest of that run (`liveOffFor`).
- **It only looks. Never send it anything that clicks or types.** It is never attached to a sign-in
  page (`canShow`), which also leaves the debugger free for `realClick`; only one can be attached.
- Nothing about it may hold up or stop a run: `watch` is never awaited by `poll`.
- The sending end was tested in the real extension in Edge, and the phone's end in the browser pane.
  **Not yet seen live:** any of it on his iPhone, or on real Payroller. Chrome's
  "started debugging" bar makes the page shorter as it appears, which could shut an open menu
  mid-fill; `intoView` retries those.

**The phone looks again the moment the app is reopened** (`back` in `RemoteRun`). An iPhone can
leave a request from before the switch hanging, and the next look used to wait for it.

The phone shows an **Open remote desktop** link whenever the run waits for a sign-in or
Payroller's page isn't showing (`needsPC`, matched on the message's wording, so keep "sign in"
in those). It is a link because Google refuses to be framed (`X-Frame-Options`, checked). On an
iPhone it opens in Chrome (`googlechromes://`), at Liam's request.

A whole run from his phone went through live on 20 Dec 2026, updating an existing pay run in 1:08.
**Not yet seen:** the run carrying on after that sign-in. Nor has a run with the PC locked been tried.

### The Sunday reminder (`.github/reminder/`, `sw.js`)

A notification on Liam's iPhone, 1pm on Sundays unless he changes the time in the app. It
only asks: tapping it opens **Run this week's payroll?**, and nothing starts until he
presses Run. He wants to approve every run, so don't make it start one.

- **Its switch and time, and Forget this PC, are chips at the top of `guide.html`** (Liam moved them), shown on
  a phone or once paired. The app only says when the reminder has stopped (`ReminderTrouble`).
- The guide keeps the time and the phone's push address in
  `payroll_config`, row `reminder`. The sender writes `reminder-sent`.
- `remind.mjs` runs on GitHub's schedule, so the PC can be off. **GitHub runs scheduled jobs
  one to four hours late and skips some**, so jobs start all through Sunday and each waits up to
  5 hours for the minute, reading the time again as it goes. `claim` lets only one send.
- The push is empty; `sw.js` writes the words. It must never cache pages (no fetch handler).
- **The signing key is the repo secret `PUSH_KEY`.** Never put it in the repo or database. The
  public half is in `guide.html` and `remind.mjs`; changing the pair means turning the reminder
  on again on the phone.
- **A 1 on the app's icon stays until it is answered** (Liam asked, for one he misses): Run, Not
  now, or any run since. `sw.js` leaves a `/due` note in the `sb-reminder` cache with it, so
  opening the app by its icon asks too. A tap leaves `/asked`, which also brings up Import.
- An iPhone allows this only from the Home Screen icon, hence `manifest.webmanifest`.
- **To send a test:** change `.github/reminder/test.txt` and push, or press Run workflow. With
  "at 14:05" in the file it waits for that time first, treating today as a Sunday.
- A time changed on the Sunday itself to a few minutes ahead can be missed, as a job has to be
  waiting already.

**New rates and holidays notify too** (Liam asked), with the same switch and its own 1 on the icon.
`approvals.mjs`, run by `approvals.yml` a few times a day, sends once per thing (`approvals-sent.tags`).

- It runs the app's own functions, read out of `index.html` by name (`NEEDS`). **Renaming one of those,
  or making it use JSX or the page, breaks it**; it then fails by name in GitHub Actions.
- The push is still empty: `sw.js` reads the words from the `approvals-sent` row, and shows each once.
  Anything else is the Sunday reminder.
- `/approve` stays with the 1 until each thing is answered or put off; `/review` is a tap.
- **To send a test:** change `.github/reminder/test-approval.txt` and push. With "holiday" in it the wording is a real one's. The phone must have opened
  the app since `sw.js` last changed, or it shows the old words.

### Name matching (`matchNameToRoster`)

In order: known alias lookup → exact name → slugified match → **first word only**
against the alias table. That last tier exists because Payroller sometimes
spells a nickname out in full ("Tristen Holland") where the alias table only has
the bare nickname from Jibble.

`DEFAULT_ALIASES` is **merged under** the saved aliases on every load, saved
entries winning. It used to replace them, which meant a new entry added in
code never reached the live data (the saved config already has an `aliases`
object, and there is no screen for editing it). Alias keys use spaces for
punctuation, and the lookup tries the lowercased name then its slugified form,
so one key covers Jibble's "Melanie J Butler" style and Payroller's hyphenated
"Melanie-Jane Butler".

**A name can be ignored** (`IGNORED_NAME`), for someone in Jibble who is never
paid through this app — S Winfield was the first. It is stored as an alias
pointing at `"__ignored__"`, so it is saved, undoable and backed up with no
change to the online layer, and remembered every week after. An ignored
person's shifts never reach `shiftsByRoster`, so they leave the pay run, and
the km/overnight questions only ever cover roster people. **It is never
silent:** Show all names everyone ignored in this import with a "stop
ignoring" link, because an unmatched or ignored name is otherwise invisible —
its hours just aren't there. The unmatched-name picker itself only shows in
Show all, and sits BELOW the week line — when both show, the wrong week is the
thing to deal with first (Liam). It was inside the import controls' block,
above the week line; it now has its own block with the same visibility.

---

## Key reusable components

- **`ClickCopyEdit`** — click to copy, double-click to edit in place. It copies
  on the first click; the second click of a double-click (`ev.detail > 1`) is
  ignored. It used to wait 260ms to rule out a double-click first, and Liam
  found that pause on every copy jarring — don't reinstate it. **Always pass a
  fixed `width`** matching whatever editor replaces it, or switching in and out
  of edit mode visibly jolts the layout. This bit us once already.
- **`StepperInput`** — −/+ counter. Manages its own focus via `useEffect` +
  `focus({ preventScroll: true })` rather than the native `autofocus`
  attribute, because native autofocus forces a scroll-into-view with no way to
  opt out — another layout jolt.
- **`CopyableHeader`** — column headers that copy their full word on click
  (clicking "Aft" copies "Afternoon").
- **`Dropdown`** — custom select; portals its option list to `document.body` so
  it isn't clipped by scrolling containers, and flips upward if there's no room.
  **Both halves name the app's font explicitly** (`DD_FONT`): the list is on
  `<body>` and the trigger is a `<button>`, and neither inherits it, so they
  came out in the browser's default face. Text is centred in both, options are
  inset rounded rows with the current one in accent blue, the scrollbar is the
  app's thin one, and the list opens scrolled to the current choice — once per
  opening (`centredFor`): the panel repositions on every scroll, and re-running
  it there snapped the list back whenever you tried to scroll it. All of this from
  Liam asking for it to be "less browsery". This applies to every dropdown.
- **`CollapseBody`** — CSS grid `0fr`/`1fr` height animation. **Use this**, not
  ad-hoc `{condition && <div>}`, for any new expand/collapse UI. Inconsistency
  here was a recurring complaint earlier in the build.

  **Never make a horizontal scroller the direct child.** A scroll container's
  automatic minimum size is zero, so the `1fr` row resolves to 0 and the panel
  opens to a bare 16px sliver of margin with the content clipped away. Wrap it
  in a plain block first — `<CollapseBody><div style={padding}><div
  className="sb-table" style={{overflowX:"auto"}}>` — which is what the shift
  detail already does. The Km's History week expander hit this exactly.

  **Never give the direct child a negative top margin.** Pass `topGap={0}`
  instead. A grid row sizes to its item's *margin* box, so a child with
  `marginTop: -16` makes the `1fr` row 16px shorter than the content, and the
  inner `overflow: hidden` then clips exactly the thing the panel is meant to
  be showing. That is what chopped the top off the upload button: the card was
  the right 81px and the button sat in the right place, but 16 of its 35 pixels
  were being cut away by a clip box that had quietly shrunk. Same family as the
  scroller trap above — anything that changes the child's margin-box height
  changes what the panel can show.

  **Content must exist while it is still closed.** CollapseBody animates the
  height of children that are already there, so computing them only when
  `open` is true means the content appears at the same instant the animation
  starts and there is no animation at all. That is why `kmWeeksByPerson` is a
  memo over everyone rather than a per-row call gated on the open flag.
- **One-at-a-time is a ledger, not the table** (`LedgerRow`). One line per rate
  — label, hours, rate — read top to bottom in the order a Payroller payslip
  prints them, which is the thing it gets read against. Breaks and sleepovers
  get their own named lines there rather than three mostly-empty columns.

  **Two cards, not one.** The rate rows are the first card; breaks, sleepovers
  and km are a second card beneath it, at Liam's request — they are not rate
  rows and none of them is an extra Payroller row. There is no Total hours line
  (also his call: Payroller never asks for it). Each card is its own
  `LedgerCard` fed the same `activeRowId`, so the rail fades out of whichever
  card no longer holds the active row and fades in on the other.
  The second card sits 26px down under a small centred "Allowances & km"
  heading, which is what sets it apart from the rates. It had a `T.rowStripe`
  tint for a while; Liam found the greyed-out card threw him off, so it is
  untinted like the rates card. Don't tint it again.
  A row with no rate (breaks, km) puts its figure in the rate column, flush
  with the card's right edge, rather than leaving it in the middle column.

  **Hours before the rate, both columns flush right.** The rate used to come
  first and was centred in its column, because flush right would have pushed it
  hard against the hours and the two would have read as one number. On the
  right-hand end that reverses — flush right pushes the rate *away* from the
  hours and gives the card a clean right edge — so `S.ledgerRate` is
  `textAlign: "right"` now. Swapping them back means swapping that too.

  It replaced a single `<tr>` of the fourteen-column table with the empty
  columns hidden by nth-child CSS. That meant the table's furniture — header
  rule, cell padding, a Name column repeating the heading above it — was
  carrying one row, and every figure needed a measured spacer to keep two cells
  the same height. **Don't put the table back for one person.** "Show all" is
  the table and is untouched.

  - **Every slot of the run goes through `FocusSlide`** — the ledger, the
    didn't-work panel and the cross-check alike. It owns both the sideways
    slide (the `key` changes only at the hand-over, so one element animates out
    in place and its replacement animates in) and the card's height. The
    cross-check used to sit outside it and simply appear at the end of the run;
    it now travels in off the edge like a person.

    **The card sizes to its content and animates the height.** It used to
    reserve a flat 500px block, which was the worst of both: a five-line week
    (236px) floated in nearly 300px of empty card, and an eleven-line one
    (574px) blew past the reservation anyway, so the cards were never actually
    the same size. Liam asked for the gaps gone — "even the longest weeks are
    not that long". `FOCUS_LEDGER_MIN_HEIGHT` is now only a floor so a quiet
    week isn't a stub, set just under the shortest real ledger.

    **The ledger and the cross-check hand their height to each other** through
    a shared `slotHeightRef`. They are separate hosts, so moving between them
    mounts a fresh one, and a height going from `auto` to a number doesn't
    animate — it snaps. Seeding the new host from the outgoing card's height
    gives that hand-over the same gradual resize a person-to-person move
    already had. Measured across the swap: 511 → 558 → 610 → 627.

    **The measurement is a `ResizeObserver`, not a measure-per-slot**, because
    the content grows without the slot changing — a sleepover note expanded, a
    figure swapped into its editor. The host's `overflow: hidden` is what keeps
    the slide inside the card, so a stale height wouldn't just look wrong, it
    would clip the thing that grew. Verified both ways: a 120px probe added to
    the slot grows the host within a frame and removing it shrinks it back.

    **The pre-import card is the button and nothing else** — card width, and
    only as tall as the button needs (81px), the button centred in it. The
    CollapseBody around it takes `topGap={0}` in one-at-a-time, since the
    section heading its 16px separates from isn't there; without that the
    button sits 16px below the middle of its own card, which is exactly visible
    once the card is this small. **This was a `marginTop: -16` on the wrapper
    until Liam sent a screenshot of a button with its top sliced off** — see
    CollapseBody above for why that clipped, and don't put it back.
    It reserved a person-card's height
    for a while, on the idea that the card shouldn't change size on import; the
    card changes size for every person anyway now, and reserving half a screen
    around one button read as a box waiting for something that never arrived.
    Liam asked for it "much smaller… maybe we do away with the container
    altogether" — the small card was the answer, since a button alone on the
    page has nothing holding it. The "needs a *Time Entries* export
    specifically" note that used to sit above it is gone at his request too;
    the button's own label still says Time Entries, and why that export and not
    the other is in "Business context" above.
  - **Show all and Skip to commit are icons in the card's bottom corners**
    (`.sb-cornerbtn`; Show all left as the people icon, which Liam picked over a
    list, a table and a stack; Skip right), named by a hover tip that is
    the button's own `::after`, at Liam's request — they were a pair of chips
    centred above the name. They are absolute against the card (which is
    `position: relative` for them), so they follow it as it grows and add no
    height; the content at the card's foot is always centred and narrower
    than the gap between them. Skip fades out on the cross-check card, where
    there is nothing left to skip past. The tip is centred above each button
    (Liam asked; it was pinned to the card side and read as off-centre). Neither shows while the
    km/overnight questions are open.
  - **The card narrows to `FOCUS_CARD_WIDTH`** while that is all that's on
    screen (`focusNarrow`). The cross-check card is narrowed with it, at Liam's
    request, so the card is one width from the first person to the moment you
    press Compare. Still full width for the question gate, whose rows are wider
    than this, and for the import controls once a week is loaded, since by then
    they sit above a table of everyone. `width: "100%"` has to go with the
    max-width or the card shrink-wraps its content in the flex column and
    changes size as you arrow past someone who didn't work.

    **Once the cross-check has run it opens back out to full width**
    (`crossCheckWide`). It used to stay narrow with its comparison table
    scrolling sideways inside it, which Liam asked to be rid of: twelve columns
    of `jibble / payroller` pairs don't fit 560px, so every pair wrapped around
    its slash into two stacked numbers and the last columns sat off the right
    edge — on the one screen in the app you read a figure at a time against a
    payroll system. The cells carry `whiteSpace: "nowrap"` as well, so a pair
    can never stack again at any width. Stepping back to a person re-narrows it;
    the `transition: max-width` makes both a glide.

    **A button above the table cuts it to just the people with discrepancies**
    (`onlyDiscrepancies`, against `mismatchedIds` from the comparison). The set
    is worked out once in `computePayrollerComparison` from the same `rowOk` the
    cells colour by, so the filter and the red cells cannot disagree about who
    is wrong.
    The filter resets on every Compare: left on from last week it would hide a
    clean row and read as a missing person.

    **The wide end is `"100%"`, not `undefined`.** It was `undefined` for a
    long time, which meant the `transition: max-width` beside it had never once
    run: a transition from a length to `none` has nothing to interpolate, so
    the width always snapped while the rule sat there looking like it worked.
    (Same family of bug as the focus arrows' dead `:hover`. When a transition
    "isn't smooth", check that both ends are actually animatable values before
    touching the timing.)
  - **Switching between the run and the table is a FLIP on the card**
    (`switchFocusMode` + the layout effect beside it). The two layouts share no
    elements, so there is nothing to animate between — instead the height going
    in is captured on the click, the height coming out is measured after the
    new content has laid out, and the card is pinned to the first and released
    to the second a frame later. Liam asked for it to "expand gradually and
    smartly".

    - **The import does the same FLIP, with a beat first** (`applyImport`,
      `growTick` and the layout effect beside it). The card went from the 81px
      button to a whole week in one frame, which read as the page jumping. The
      whole import is now applied 180ms after the file was chosen, and the card
      grows into it over 520ms on an ease-out cubic — both edges on one clock,
      since an import that opens the question gate takes the card full width
      too.

      **The pause is the point.** Expanding on the same frame the file is read
      is only the jump with a ramp on it; holding first makes the expansion its
      own movement, arriving after the file picker has closed rather than
      underneath it. Liam asked for it to happen "slightly after selecting the
      file".

      **Hold the STATE back; don't pin the card.** The first attempt applied
      everything immediately and pinned the card's size on top of it, and Liam
      reported that it "really jolts to begin with" — rightly, for two reasons
      both worth knowing:

      - **The card's first movement isn't the import at all.** `setFileName`
        puts the chosen file's name beside the button the instant you pick it,
        and a real export's name ("Weekly Raw Time Entries 21-11-2026 -
        27-11-2026.csv") wraps to a second line on a 560px card. Measured 81px
        → 110px, before the CSV had even been read.
      - **A pinned `max-width` loses to React**, which rewrites it whenever
        `focusNarrow` changes — which an import that opens the question gate
        does. The pin was overwritten mid-hold.

      Nothing about the card changes during the beat now, so there is nothing
      that can jump.

      **The destination height has to be measured at the destination width.**
      The question gate is 223px laid out wide and 270px squeezed into 560px, so
      measuring at the old width sends the card to a height the content doesn't
      need, and it drops the difference the moment it is released.

      A harder curve was tried first (`cubic-bezier(.16,.84,.34,1)`) and covered
      40% of the distance in the first 50ms — a snap followed by a crawl.
      Measured: 18% at 33ms, 59% at 133ms, 86% at 250ms, 99% at 417ms.

      `CARD_TRANSITION` is a constant for a reason beyond tidiness: React only
      rewrites a style property whose value changed between renders, so a
      transition string that never changes is one these animations can safely
      drive the element with, and what they put back afterwards is exactly what
      React wrote. Don't make it dynamic.

      **The file is acknowledged as well as expanded** — Liam asked for "a
      little visual acknowledgement that the file's been put into the webpage".
      Two halves of one gesture:

      - **The upload button becomes a tick** (`fileLanded`, `.sb-tickpop`),
        popping in on the pick itself — not on the read — so the gesture starts
        as the file picker closes. Liam's reference was "when you've
        successfully downloaded a file on a browser", and he wanted that
        acknowledgement to be what "seemingly triggers" the expansion, so the
        card opens as the tick lands.

        **This is what the beat is for.** The pause used to be dead time held
        open only so the expansion didn't land underneath the file picker; it
        is now the tick's entrance, and it has three parts, all timed from the
        pick:

        1. `FILE_TICK_DELAY_MS` (220ms) with the button exactly as it was. The
           pick does not land on an empty screen — the file picker is still
           closing over the page — so a tick that has already finished by the
           time the button is visible again never reads as having changed.
        2. the crossfade and the 460ms bounce,
        3. 200ms sitting ticked, and then the card opens.

        `IMPORT_GROW_DELAY_MS` is the sum, and is written as the sum rather
        than as a number so the three can't drift apart. It has gone 180 → 420
        → 700 → 1080 → 880 across Liam's rounds of feedback (the last one halving
        the hold, which "lingered just slightly too long"); the import controls
        unmount the instant a week lands in one-at-a-time, so this is exactly
        how long the acknowledgement gets and no longer, and anything shorter
        than the tick's own animation pulls it away mid-bounce.

        Measured live, every 77ms: untouched to 230, crossfading at 307, peak
        at ~384, down to 0.91 at 539, up to 1.06 at 617, settled by 694, still
        through to 1079, unmounted at 1157 — with the button 263×35 and the
        card 81×560 at every single sample.

        **The pop is a bounce, not an overshoot** — `0.2 → 1.45 → 0.90 → 1.08 →
        1`, with explicit keyframes on a plain ease rather than a springy
        bezier, because a spring curve *and* overshoot keyframes fight each
        other. Liam asked for it to "pop a bit more" after a single 1.18
        overshoot.

        **The button flashes with it** (`sb-btnpop`, brightness to 1.32 and
        back) so the whole control reacts rather than just the glyph. That is
        brightness and **not** a scale: the button sits in a CollapseBody whose
        inner `overflow: hidden` clips to the content box, so a button grown
        even a pixel past 35px would have its top and bottom shaved — the same
        clip that once sliced this exact button in half. Brightness cannot
        change a box.

        **Both labels live in one grid cell**, so the button is always the size
        of the longer one and swapping between them moves nothing — a button
        that resized here would be the jolt again, on the one control of an
        81px card. Verified 263×35 and the card 81×560, unchanged across the
        whole beat and at every frame of the bounce.

        A first attempt lit up the card's own edge instead, in accent blue.
        Liam didn't like it, and it was also the wrong idea: a glow on the
        container says something happened *to the card*, not that a file went
        in.

        The tick is keyed on the flag so the pop replays on every pick — a
        finished animation doesn't restart for an element React leaves in
        place. `FILE_LANDED_MS` puts the button back afterwards; without it the
        button would be a tick for good, with no way to import a second file.
        That only ever shows in "Show all", since one-at-a-time has unmounted
        it long before.

        **`Icon` had been dropping `className`**, so the pop silently never
        played — the class never reached the `<svg>`. It is passed through now,
        which is what lucide's icons do anyway. Worth remembering before
        animating any other icon.

      - **There is no line naming the file** once the week has landed. There
        was one, for a while — the upload controls that carry the filename hide
        the moment a week lands in one-at-a-time — and Liam had it removed: a
        real export's name is long, and the week check below it already says
        which week went in. The right-week tick screen (see "Did you import the
        right week?") is the acknowledgement now.


      **Show the Browser pane before measuring anything that moves.**
      `mcp__ccd_view__show_pane` with `preview`, then prove it by counting
      `requestAnimationFrame` callbacks over 500ms — shown that is 80+, hidden
      it is **zero**, and `document.hidden` says which. Every card animation
      here starts from a double-rAF (see `afterPaint`), so in a hidden pane the
      card simply never leaves its old size and sits there pinned with
      `transition: none`, which reads exactly like a broken animation. Shown, a
      per-frame `getBoundingClientRect` trace is trustworthy and is much the
      easiest way to see the shape of a curve — thin it to the frames where the
      number changed and the easing is right there.

      **Measuring any of this in a hidden browser pane will mislead you.**
      `requestAnimationFrame` doesn't fire and transitions don't advance, so a
      trace reads as "the width never moved, then jumped after release" when it
      is in fact interpolating perfectly. Sample `getComputedStyle` alongside
      `getAnimations()` — `currentTime`, and the `calc(% + px)` that max-width
      interpolates through — rather than believing `getBoundingClientRect` over
      time.

      Better still, don't sample over time at all: **drive `currentTime`
      yourself.** `getAnimations()`, then `pause()` and set `currentTime` to the
      instants you care about, reading `getComputedStyle` at each. That is
      deterministic, needs no wall clock, and works in a pane that is throttled
      — step an animation to the instants you care about and read the computed
      style at each, and the `getBoundingClientRect` at those same instants is
      what proves the animation moves nothing. Parking one at its peak also
      makes it screenshottable.

      **Check `window.innerWidth` before believing any measurement.** A
      collapsed pane lays the page out at 0×0, where the button reads 104×95
      with its two labels stacked and the card reads 125×30 — which looks
      exactly like a broken grid. `resize_window` to a real size first.

    - **The target is measured with transitions off.** Measured mid-transition
      the table is read while still squeezed into 560px, which came out 71px
      taller than it ends up — the card glided to the wrong height and dropped
      the difference when released.
    - **Both edges wait two painted frames before they move** (`afterPaint`).
      A transition's clock starts when the style changes, not when the frame
      paints — and both of these set their destination from inside a layout
      effect, in the middle of a commit that has just rendered fourteen people.
      The paint that finally shows the card at its *starting* size can
      therefore arrive well down the curve, and the movement begins partway
      along. Pinning and then waiting for a frame that has actually painted
      costs about 16ms and makes the whole movement run from zero. Two frames,
      not one: the first rAF still runs before that paint, so the style change
      would land in the very frame it is waiting for.

      The cost is that in a hidden tab rAF never fires at all, so the card
      holds its old size until the tab is shown and then opens. Harmless — no
      one is looking — but it is also what a hidden Browser pane does, so read
      the testing note above before concluding an animation is broken.
    - **Never measure the destination through a stale pin.** Both effects clear
      `el.style.height` before reading `offsetHeight`. Interrupt a switch
      half-way — "Show all" then "One at a time" a moment later — and the
      previous animation's pin is still on the element, so `offsetHeight`
      returns *that* rather than the content: the card glides to a height
      nothing asked for and stays stuck at it. Pre-existing, and only ever one
      impatient click away.
    - **The import grows on an ease-in-out, not an ease-out** (620ms,
      `cubic-bezier(.4,0,.2,1)`, the curve `CARD_TRANSITION` already uses).
      An ease-out leaves at full speed, so the fastest part of the movement is
      its first few frames — both where a dropped frame costs the most and
      where the eye is still arriving. Traced at 165fps: 92 distinct heights
      over 576ms, and 3.8% of the distance in the first 50ms.
    - **Height and overflow are set straight on the element, not through state.**
      React only clears style properties it set itself, so a re-render during
      the animation — FocusSlide measuring, a figure edited — can't wipe the
      height out from under the transition.
    - **It is released to `auto` when it lands.** Left pinned it would fight
      everything inside that manages its own height: CollapseBody opening the
      shift detail, FocusSlide resizing between people.
    - Expect a pause before the motion starts when the table is large — that is
      React rendering fourteen people, not the animation.
  - **`.sb-card { text-align: center }` applies to everything in a card**, so
    the ledger's labels say `textAlign: "left"` explicitly.
  - **The figures are set in the UI sans, not the serif the name above them
    uses.** Georgia's digits are old-style: 3, 4, 7 and 9 hang below the
    baseline and 0 and 1 sit at x-height, so a column of them looks like a
    rendering fault rather than a typeface. `tabular-nums lining-nums` on the
    sans gives equal-width digits all the same height, so the decimal points
    line up. Don't put the serif back here — it was tried.
  - **Each figure is still a `ClickCopyEdit`** — both rates, both hour figures,
    the break and sleepover counts, the sleepover rate and km, exactly as the
    table had them. Total hours is plain text, also as before. Each is given
    the column's own fixed width so switching into the editor can't jolt it.
  - **The rate labels copy too**, which is what `CopyableHeader` gave the
    table's column headings — they get typed into Payroller as the line name.
    The fourth element of each `LEDGER_BUCKETS` entry is the word that goes on
    the clipboard, and it is deliberately the header's old string, not the
    label: "Overtime 2hrs+" reads better in the ledger but "Overtime over
    2hrs" is what Payroller wants.
  - The didn't-work panel sits where the figures would be: a muted calendar
    icon and the amber badge, nothing else. A dashed box or a second line of
    context reads as a notice demanding to be dealt with, which an ordinary
    expected state should not.
- **The ledger keeps your place while you re-key it into Payroller**
  (`focusCopy`, `LedgerProgressHead`, `markCopied`). Liam's words were that he
  was "getting lost as I copy back and forth knowing which one I'm up to and
  which I've already done". Three parts, all driven by one thing: the figures
  you have actually clicked.

  - **`ClickCopyEdit` reports a successful copy** through a new optional
    `onCopied`, called inside the same `try` as the "Copied" flash. A blocked
    clipboard must not tick a figure off, which is why it is in the try and not
    beside the click handler.
  - **A figure that has been copied fades to 0.45; the row you're up to carries
    a 3px accent bar** on the ledger's own left edge, and a row whose figures
    are all copied fades its label with them. The bar rather than a tint: the
    rows behind you already say so by fading, and a second background colour
    inside a block this small fights the total row's.
  - **That bar is ONE element for the whole ledger** (`LedgerCard`), moved to
    the active row with `transform` and `height` on `LEDGER_RAIL_TRANSITION`
    (460ms on a symmetric ease, `cubic-bezier(.65,0,.35,1)` — slow out of the
    row it leaves, quick through the middle, slow into the next; the card's own
    (.4,0,.2,1) left at speed and read as the bar dropping). It began as a
    bar rendered inside each row, which meant it vanished from one and
    appeared on the next — two different elements have nothing to
    animate between, and the jump read as a redraw rather than as progress down
    a list. Rows find it by `data-lrow`; `offsetTop` is why the card is
    `position: relative`, and the 0.45-faded rows are why it needs
    `pointerEvents: none`.

    **It only slides between two rows.** Coming back from nothing — a fresh card
    (every step to another person mounts one), or an edit that un-ticks a figure
    on someone who was finished — it is placed with the transition off and left
    to fade in, or it flies down from the top of the card. The test is
    `rail.style.opacity !== "1"`, and the `void rail.offsetHeight` next to it is
    load-bearing: without that flush the browser never sees the un-transitioned
    value.

    A `ResizeObserver` on the card re-places it, because rows change height
    without a render of their own — a figure switching into its editor, a
    sleepover note expanding.

    **It is the active row's LEFT BORDER, not a bar sitting in the row.** That
    distinction took four rounds to land, so don't undo it casually. Anywhere
    inside the card the bar is a second vertical line running parallel to the
    card's own border a few pixels away, and no position along that gutter
    reads as anything but misplaced — at 9px in it hugged the label ("still
    off"), at 7 it was centred in the gutter to the pixel ("cmon…"). Liam
    settled it by drawing an arrow from the bar to the card's border.

    **So it is not a rectangle.** A straight bar flush at x=0 cannot reach the
    bottom of the last row: the card clips to a 14px radius, so at x=0 its own
    bottom boundary is already 14px up, and the arc takes the bar's left column
    14px before the bottom and its right column 5px before — the blunt stub
    hanging above a corner it never reaches that started all of this. Holding
    it clear of both corners instead left it covering two-thirds of its row,
    which reads as a bar that failed to grow.

    Instead the rail is a **3px `border-left` on a ghost of the card's own
    inner box** — `inset: 0`, radius `LEDGER_CARD_RADIUS - 1` (13, the card's
    14 less its 1px border) — **cut down to the active row's band with
    `clip-path: inset()`**. The accent follows the card's curve because it *is*
    a border on that shape, so on the last row it bends away with the corner
    rather than being chopped by it. Everything that was fought over here
    disappears: there is no gutter position to get wrong, no corner arithmetic,
    and no rounded end that stops short of a hairline.

    `clip-path: inset()` also interpolates, so the slide is **one** animated
    property instead of a transform and a height that have to be kept in step.
    Measured across a move: 0.8% of the way at 10% of the time, 11% at 30%,
    half at half, 89% at 70% — the same `cubic-bezier(.65,0,.35,1)` shape as
    before, with both edges of the band travelling together.

    **The band is the row's PADDING box — `clientTop`/`clientHeight`, not
    `offsetTop`/`offsetHeight`.** A row's border box opens at the *top* of the
    hairline that divides it from the row above, so a band taken from
    `offsetHeight` paints over that hairline and stops clean of the next one:
    one pixel of overhang, at one end only. Liam reported that too — read off
    his screenshot, the dividers were at y=198 and y=241 and the bar ran
    198–240. Taking the border off both ends fills the gap between the
    hairlines, and since the last row has no hairline below it the bar still
    reaches the card's inner bottom edge (306–366 in a 366px padding box).
  - **A strip above the ledger** carries what you need before you
    start typing — how many rate rows Payroller needs beyond the Hourly one it
    already has, as one centred chip — a filled badge and its words in a single
    pill. The `n of m copied` counter beside it was removed at Liam's request;
    the fades and the rail already show progress. The rows were named beneath it as chips for
    a while; Liam had them removed, since the ledger right below already lists
    them. It had a 2px accent fill along its bottom
    edge as well; Liam had it removed — it read as a page-loading bar, which is
    exactly what the splash's ring is for.
  - **Copy the last figure and the run advances by itself** after
    `AUTO_ADVANCE_MS` (1500). The pause is the point: the card going as you
    click reads as a misclick. It scrolls only if the card isn't fully on
    screen.

  **What counts as required is every copyable figure the ledger shows, except
  the Hourly rate.** Payroller already has that row, so its rate is never
  copied — but its hours still are, which is why it can't simply be "skip the
  Hourly row". The figure is drawn in `T.textDim` rather than the accent every
  other rate carries, or it would be the one bright thing left in a finished
  row and read as outstanding. Km and the allowances are required when the
  person has them and are *not* extra rows: Liam's rule was "all other rates
  count, k's and breaks do not".

  **Nothing is required that isn't on screen.** A quiet week is four copies and
  a heavy one is a dozen, which is also what stops the auto-advance waiting
  forever on a figure that was never shown.

  **It advances once per person** (`autoAdvanced`, a ref). Without that,
  stepping back to someone finished bounces you straight forward again and
  going back is impossible. That ref is also read *during render*, which is why
  it is declared above `focusCopy` and not next to its effect: it used to turn
  "all copied — moving on…" into a plain "all copied" on a revisit (that strip
  text is gone now; the ref still stops the bounce).

  **It is deliberately not persisted and not in the committed sheet.** It
  describes one sitting in front of Payroller, not the week; `resetImport()`
  clears both it and the ref.

  **A tick is the VALUE that went on the clipboard, not a flag.** A field counts
  as copied only while what it shows still matches what was copied, so editing a
  figure after copying it un-ticks it: it comes back to full strength, the bar
  returns to its row and the person is short of finished again. That is why
  `markCopied` takes the value and `focusCopy` carries each field's current one.

  Matching on the value rather than hooking the editors is what makes this true
  **however the figure changed** — and the routes are not alike. The hours and
  the rates commit through `onCommit`, but the break and sleepover counts are
  `StepperInput`s whose `onCommit` is a no-op and whose change happens in
  `onChange`; a rate can also be edited on the Edit Rates tab, and km can move when a
  km candidate is approved. Hooking the editors would have missed four of those.

- **Show all is for reading the week, not acting on it.** At Liam's request it
  has no Expand all notes button, no cross-check and no Commit this sheet (nor
  the km-threshold warning that went with commit). Commit, its warning and the
  cross-check exist only on the one-at-a-time run, as the card after the last
  person — reach them with the Skip icon. Anything older here that talks about
  the cross-check "open in Show all" predates this.

- **"One at a time" is an icon in the Show all card's top-right corner**
  (`.sb-cornerbtn-top`, minimise arrows, tip "One at a time" opening below):
  Liam wanted it to read as "exit back to single view". It was a text chip in
  the stats row, then a chip in this corner. It mirrors the people icon in the
  focus card's bottom-left, which goes the other way.
- **The upload button hides once a week is loaded, in Show all too** (Liam
  asked why it was still there). The import controls render only while
  `shifts` is empty. A wrong week has the Re-upload chip; a right one is
  cleared by reloading the page, since an uncommitted import is not saved
  (checked: a reload lands back on the upload button).
- **Nothing is printed on a successful import** — no filename and no "CSV
  loaded." (Liam). `parseMsg` only renders when `parseOk` is false; the week
  check and the right-week pill say what went in.
- **The week's totals ride on the Show all heading's own line** — "Import &
  check this week | 172.49 hrs · 12 staff", through `SectionHeader`'s `aside`
  slot, after a hairline. Liam found them awkward centred under a rule above
  the table, then stranded in the card's top-left corner; there is no rule
  above the table now.
- **No rule under the last person in the Show all table** (`.sb-weektable`).
  A worked person is a data row plus an always-rendered detail row, so the
  rule targets both the last row and a `.sb-datarow` second from last.

- **The tabs live behind a cog beside Undo** (`#sb-navcog`, `navMoreOpen`).
  Liam lives on Import, so he asked for every tab folded away — first behind
  "More", then a "Settings" pill, then a cog in the tab row, and now a cog in
  the header's top-right, left of Undo. It turns half a circle and the tab row
  drops open under the header (`#sb-tab-top`). The row takes its space
  at once and the page below (`#sb-below`) slides off it by transform only (`navSlide`); animating its height
  juddered on Liam's iPhone though it measured smooth here, so don't go back to that.
  **Only the cog folds it** — picking a tab, Import included, leaves it open.
  The cog is drawn filled while you are on any tab but Import with the row
  folded. To drive tabs from a test: click `#sb-navcog`, `finish()` the
  animations, then click the tab button by its text.
- **The focus arrows carry no inline style.** They were reset with
  `all: "unset"` plus an inline colour — and an inline declaration beats any
  stylesheet rule, so the `:hover` rule sitting right next to them had never
  once taken effect. Everything about them now lives in the `.sb-focusnav`
  CSS: a soft disc, a hairline ring and a low glow fade in together. The
  chevron itself stays put — a 2px nudge in the direction of travel was tried
  and read as restless on a control you press fourteen times in a row. The
  `.sb-navglyph` wrapper is kept because the chevron carries an inline
  `rotate` that a class cannot override, so anything animating it needs its
  own element.
- **`EditBlock`** — a boxed group within a tab: hairline border, a centred icon-chip
  heading (no rule under it), 28px between blocks. Edit Rates is three of them
  (Rates & allowances, Levels & km's — once "Roster" — and Public holidays),
  at Liam's request to make the
  tab read as three things. Deliberately untinted — see the allowances card in
  the ledger for why. The holidays block keeps `id="public-holidays"`, which
  the holiday-list banner scrolls to.
  Tables inside a block (`.sb-editblock` CSS) keep only a 1px rule under the
  column headings and none between rows — the title rule, the 2px heading rule
  and a rule per row, all inset from the box edge, read to Liam as messy. The
  drag-to-reorder indicator is an inset box-shadow, so it is unaffected.
- **`ShiftDetail`** — the expanded per-shift breakdown, lifted out of the table
  row it used to live in so one-at-a-time can render it too (there the figures
  are a ledger, and a `<tr>` cannot live outside a table). In focus mode it is
  wrapped in `#focus-shift-detail`, which is what `revealShiftDetail` scrolls
  to.

  **In one-at-a-time it is opened by a bare chevron** (`.sb-detailbtn`), not a
  "Show shift detail" chip — Liam asked for something inconspicuous that says
  "more below". It is dim until hovered, carries the label as a hover tip, and
  turns over to point up once the detail is open.

  **It is a stack of day blocks, in both places.** It used to be a six-column
  table, which needs 526px of fixed columns before the notes get any width at
  all — so opening it in one-at-a-time threw the card from 560 to full width, a
  table's worth of furniture for what is usually three shifts. Liam's words
  were that it "widens way more than it needs to" and "looks a little busy and
  hard to distinguish between days". The blocks landed first in one-at-a-time
  and he then asked for "Show all" to match, so the table is gone entirely.

  A day block is: a header strip carrying the date, tinted by day type; one
  line per shift with the times left and the recorded hours right; the rate
  split, the overnight note and the shift's notes under it in dimmer text; then
  the day total. The only difference between the two places is width —
  `LEDGER_WIDTH` in the card, so the detail and the ledger it opens beneath
  line up and the card never changes size (which is why `focusNarrow` has no
  shift-detail exception), and `SHIFT_DETAIL_WIDE` in "Show all", where there
  is no ledger to line up with.

  - **The tint is the day type**, so Saturday, Sunday and public holidays read
    at a glance rather than being a 6px dot in a column. Nothing else in the
    block is tinted (the day-total row deliberately isn't), or the signal stops
    meaning anything.
  - **The day-total row is dropped on an ordinary single-shift day**, where it
    only repeats the figure on the line above it. It stays when there is more
    than one shift, when an overnight means the paid total isn't the recorded
    one, or when there is something to say about overtime.
  - **The day grouping, the window split and the two overtime checks behind the
    day-total line live in `shiftDetailDays()`.** They were extracted while
    there were still two layouts, so the two couldn't disagree about a day.
    Worth keeping separate anyway — it is the one place the detail's arithmetic
    can be read without the markup around it.
- **`revealAfterExpand(elementId)`** — scrolls newly-revealed content into view
  340ms after the click, once CollapseBody's 0.3s animation has settled and the
  height is real. It never scrolls past the top of the element itself, so the
  heading you just clicked stays on screen. `revealShiftDetail` is the older,
  narrower version of the same thing.
- **Theming** — pull colours from `T`; never hardcode them in a component.
  `good` is the accent blue in both palettes — the app has no green except
  `tickGreen`, which exists for the import week check's tick alone. See "Did
  you import the right week?".
  Likewise `T.danger` is the only red, and exists only for the Km's History
  delete crosses on hover (`.sb-delx`, a solid red disc with a white cross,
  scaled up a touch — a faint red tint was too easy to miss), at Liam's request. Those crosses
  borrow `S.holidayXStyle`, whose inline colour is `T.warn` — it is
  cleared with `color: undefined`, or no hover rule could ever win.

---

## Migrations are a human step

There is no `supabase` CLI here. A schema change means writing SQL, and Liam
pasting it into **SQL Editor → New query → Run**. So:

- Keep `supabase/schema.sql` re-runnable (`if not exists` / `or replace` /
  `drop … if exists`). It will be run again many times.
- Prefer putting the new thing in JSONB, where it needs no migration at all.
- If you genuinely need a column, update `schema.sql`, write the code to work
  without it, and say **plainly which behaviour is dead until the SQL is run**.
- **Every SQL file starts with a wrong-project guard, and new ones must too.**
  Liam has more than one Supabase project, every project's database is named
  `postgres`, and the SQL Editor names no project anywhere on screen — so SQL
  pasted into the wrong tab runs happily and reports success. It has already
  cost an hour: the keep-alive table was created on another project, and the
  symptom read exactly like a stuck PostgREST schema cache. `current_database()`
  does **not** distinguish projects; the only reliable tell is whether the
  payroll tables are there. The guard raises an exception unless
  `payroll_config` exists (`schema.sql` also allows a completely empty database,
  since that is a legitimate first run).
- **Never trust a "migration confirmed run" note**, including one you wrote. The
  cheap check is to attempt a write and read the error. PostgREST names a
  missing column in a `PGRST204`.
- `supabase/repair-columns.sql` re-adds every declared column with
  `add column if not exists` and ends in `notify pgrst, 'reload schema'`.

Also: **a code fix is not a data fix.** If a bug has been writing bad rows,
guarding the write path fixes the future and nothing else. Ask separately what
is already in the database and repair it in the same change. A read filter that
hides bad rows is not a repair. With no `psql` here, repairs run from the
browser console against live data via the app's own `window.storage` methods —
write the snippet, explain it, and have Liam run it.

---

## Testing

There is no way to syntax-check JS outside a browser here, and no test suite.
The workflow that works:

0. `bash make-test.sh` does steps 1–2 for you if a previous session left the
   script behind (it's gitignored, so it may or may not be there). Re-run it
   after **every** edit to `index.html`, then reload the preview — forgetting
   this is how you end up debugging the previous build and concluding a working
   change is broken.
1. `cp index.html index-test.html`
2. Replace the supabase-js CDN `<script>` tag with a fake client, and the
   URL/key placeholders with fake values. The fake used during the port is
   described below; rebuild it rather than trying to stub `db` directly, since
   `db` and `sb` are `const` and can't be overridden from outside.
3. `serve-test.ps1` (a `System.Net.HttpListener` static server on 8787) plus
   `.claude/launch.json` pointing at it, then `preview_start`.
4. **Exercise the feature.** Console errors, scripted interaction, computed
   styles. Confirm it works, not merely that it loads.
5. **Remove `index-test.html`, `serve-test.ps1` and `.claude/launch.json` before
   committing.** They are in `.gitignore` as a second line of defence.

Facts about this harness worth knowing before you write one:

- **A synchronous in-memory fake cannot reproduce a persistence race.** The fake
  needs real latency *and* a store that survives a reload (`localStorage`). Give
  it a latency knob and a failure-injection flag — testing the load-failure path
  needs one.
- Implement only the PostgREST surface the db layer uses, and **throw loudly on
  anything else**, so a silent wrong answer isn't possible.
- The stash from `replayStash()` means a harness reload replays whatever the
  previous test left behind. That is usually what you want to test; when it
  isn't, clear the stash key explicitly before reloading.
- Each `javascript_exec` is a separate round trip with seconds of real
  wall-clock between calls, so anything with a timeout expires between them.
  **Drive multi-step timing-sensitive interactions in ONE call.**
- Screenshots were unavailable in the session that did the port (the browser
  pane wasn't compositing). Computed-style checks are a workable substitute for
  contrast bugs; they are not a substitute for layout review.
- **The logo split can't rely on a gap.** `buildHeaderLogo()` recolours the
  wordmark white for the dark header bar, and has to know where the bird ends.
  In this artwork the bird's grey tail runs on past its last *coloured* column
  and touches the "S" — there is no empty column between them. Splitting on a
  gap therefore walks through the whole "S" and leaves it black on a black bar,
  which reads as a missing letter, not as a bug. The split is on the ink
  *trough* between the tail tip and the first letter instead. If the artwork is
  ever replaced, re-check that boundary: the giveaway is opaque near-black
  pixels in the output beyond the bird's x-range.
- **Selector order matters.** `document.querySelector('input[type=file]')` picks
  the *backup JSON* input, not the CSV one — the CSV input is
  `input[accept*="csv"]`. Grabbing the wrong one reads as "the import silently
  did nothing".
- **Don't drive controls inside a closed disclosure.** The holiday bulk-import
  UI on the Edit Rates tab sits behind the "Load new holidays process" chip.
  It was a `<details>` and is now a toggle over a
  `CollapseBody`; either way, setting its textarea and clicking its buttons from
  script works perfectly *while it is still shut* — so the feature appears to
  function while its elements report `innerText: ''`, sit past
  `document.scrollHeight` (or in a zero-height row), and fail every hit test.
  That combination reads exactly like an unreachable-element bug and once cost
  a long detour. Click the toggle open first, then measure. More generally:
  `innerText === ''` on an element with a real bounding box means *not
  rendered* — check for a closed `<details>`, a closed CollapseBody or a
  `visibility: hidden` ancestor before concluding the layout is broken.
  before concluding the layout is broken.

### Things the port left behind that had to be removed afterwards

Going online silently changed what some offline-era code *means*. Worth checking
for more of this shape before assuming the port is finished.

- **A backup-folder effect that restored over the live data on load.** It read
  the newest file from the chosen backup folder on every startup and, if it
  looked newer than this browser's last backup, applied it over everything with
  no prompt. Sane when a shared folder was the only thing syncing two machines;
  a loaded gun once the database became the source of truth — a months-old file
  left in that folder would have silently overwritten live payroll data. Removed.
- **The save rode inside the backup.** `commitSheet` called
  `downloadBackupFile()`, which wrote the file *and* called `persist()`. Deleting
  the backup call would have quietly stopped commits saving at all. `commitSheet`
  now calls `persist()` directly. Check for this pattern before removing anything
  that looks like it only does I/O.

### Bugs found only by exercising the app

- **A deleted piece of state whose setter was left behind.** Removing the
  `kmReviewDone` state left one `setKmReviewDone(false)` in `handleParse`. It
  threw a `ReferenceError` *after* `setShifts` and *before* `setMapping`, so the
  week imported but nobody matched the roster — and the symptom, "3 names in the
  CSV didn't match anyone", pointed at `matchNameToRoster`, nowhere near the
  edit. Two lessons: after deleting state, grep for every setter, not just the
  reader; and when something breaks in a place you didn't touch, read the
  console before theorising, because a throw part-way through an event handler
  leaves exactly this kind of half-applied state.

- **Invisible error message.** The fatal-error heading hardcoded the dark
  theme's `#EEF1F7` while the pre-paint script switched the splash background to
  the light theme's `#F7F9FC` — 1.05:1 contrast, a completely invisible error
  screen for anyone using light mode. Static review missed it entirely; it
  turned up in a computed-style check. All splash/error colours now come from
  CSS custom properties that the pre-paint script re-points as a set.
- From the offline era, same category: a button whose text was the same colour
  as its own background, a click handler on an element that could never receive
  the click, and an invisible scroll container.

**Scroll bugs specifically:** don't reason from the CSS. Per the CSS Overflow
spec, setting one of `overflow-x`/`overflow-y` to a non-`visible` value silently
computes the other to `auto`, so any element setting one axis is a latent scroll
container. Sweep the live DOM instead: check `getComputedStyle(el).overflowX/Y`
across `document.querySelectorAll('*')` and flag where `scrollHeight >
clientHeight` is actually true. For "the page is taller than it should be", hide
children one at a time and watch `document.documentElement.scrollHeight`.

---

## Working expectations

- **Commit and push directly to `main` without asking**, once a change is
  verified working. Don't ask "should I commit?" for routine fixes and features.
- If a commit is blocked by a secret-detection classifier over the Supabase anon
  key, it's a false positive — that key is meant to be public. Don't fight it;
  explain, and hand over the exact `git commit` / `git push` commands to run.
- **Minimal, verified-necessary changes** over defensive or speculative ones.
- Comments explain *why*, never *what*, and only when non-obvious.
- For an open-ended request, give a short set of concrete options and a
  recommendation. For architecturally significant ambiguity, ask one clarifying
  question before building rather than guessing.
- **An action the app will silently undo on the next load is worse than no
  action** — don't offer it.
- On dependencies: this was built dependency-free on purpose, after earlier
  CDN-based approaches proved less reliable than writing the ~150 lines needed
  (there is a hand-rolled ZIP writer and PDF writer in here). Don't reach for a
  library reflexively for something the file already solves in 20 lines.

---

## Known gaps / flagged but not resolved

- **`wagesPay` and `grandTotal` in committed sheets are wrong, and dead.** The
  pay loop looks up `level[dt]` where `dt` is `"weekday"`, but the rate field is
  named `hourly` — so every weekday hour is priced at $0. This is pre-existing
  (it is in the offline build too) and currently harmless: both fields are
  written into the committed-sheet record and **never read back anywhere**. The
  UI works in hours, not dollars. Fixing it means either renaming the bucket or
  mapping `weekday → hourly` at the lookup, and then re-validating against a
  real payslip. Don't fix it casually — and if you do, the historical rows
  already in `committed_sheets` hold the wrong values and need repairing too.
- Karren Web's Saturday/OT rates on real payslips don't cleanly match a standard
  Level 2.1 — likely an individually negotiated rate, never fully reconciled.
- Tristan Holland's payslips have shown an "Ordinary Hours - higher rate" line
  that doesn't map to any standard award category.
- Payslips from before ~July 2026 use an older rate table; the rate card only
  reflects what's current, not history.
- **Brytnie's 40% tax figure is computed from guessed payslip labels.** See
  "Brytnie's 40% tax" above. The loop works and is tested, but the gross/net/tax
  patterns were written without ever seeing a real Payroller payslip. The panel
  shows its working so a misread is visible rather than silent — narrow the
  patterns as soon as a real paste is available.
- The Payroller cross-check's "Other units" column is breaks + sleepovers
  *combined*, so it still can't tell you which type a mismatch belongs to.

  It is at least no longer wrong about the total. Payroller prints one
  "Other - General" line per allowance **rate** — 2 breaks at $20.82 and 3 at
  $27.56 arrive as two lines of 2 and 3, and a sleepover at $60.02 is a third —
  and the parser used to take `Math.max` of those lines. That reported 3 against
  Jibble's 5 and flagged clean weeks as wrong. It now groups by rate, keeps the
  largest count at each rate (so a repeated line can't double-count), and sums
  the rates.

  **This is deliberately the opposite of the km handling three lines above**,
  which keeps `Math.max`: the two "Cents per KM" lines are the *same* kilometres
  split into a taxable and an exempt component, so there the largest single line
  is the real figure and summing would double it. Don't "fix" one to match the
  other.
- **"Download app + backup"** still works and still writes a pristine copy of
  `index.html`, but that copy is no longer a working offline app — it points at
  Supabase and needs the internet. The **backup JSON is the part that matters**
  now. Worth revisiting if a genuine offline mode is ever wanted.
- **There is no backup UI at all any more**, at Liam's request, asked three
  times: no automatic file on commit, and no folder / import / export buttons.
  His requirement was "it should save whenever I do anything" and anything on
  screen suggesting otherwise read to him as an obligation. **Don't put a save,
  export or backup control back without him asking for it.**

  The capability survives as `window.exportBackup()` and `window.importBackup()`
  (bare `importBackup()` opens a file picker), registered in a `useEffect` with
  no dependency array so they always close over current state. They are
  documented in the README under "If you ever need to recover".

  The exposure this leaves: Supabase's free tier has no restorable backups, and
  **Delete all** is still in Km's History with no login on the app. A wipe is
  unrecoverable unless someone happened to run `exportBackup()`. He was told
  this plainly each time. If he ever reports lost data, establish that first —
  and don't reflexively add backups back as the fix; ask.
- The app has no multi-device conflict handling: two devices editing at once is
  last-write-wins on the whole config blob. Fine for one person; would need
  thought if that ever changes.
