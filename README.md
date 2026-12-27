# Support Beyond — Timesheet, Rates & Km Calculator

Weekly payroll for a Victorian disability support work business: it turns a raw
Jibble time export into a checked, SCHADS-award-correct pay breakdown per
employee, tracks km reimbursement and allowances, and cross-checks the result
against what was entered into Payroller.

**Live at https://payroll-app-trid0n1.vercel.app**

This is the **online version**. It runs at a URL, from any device, with the data
living in a database instead of in one browser's storage.

| | |
| --- | --- |
| App | https://payroll-app-trid0n1.vercel.app |
| Repo | https://github.com/trid0n/payroll-app (public) |
| Database | Supabase project `grspmjuuqfvjkwlswioj` |
| Deploys | automatically, on every push to `main` |

- One static `index.html`, served by **Vercel**. No build step, no server.
- Data in **Supabase** (Postgres).
- A **GitHub Actions** cron writes to Supabase every 6 hours so the free tier
  doesn't pause.

The offline double-click-and-open version it grew out of is kept in `archive/`.

---

## Filling Payroller automatically

**New to this? Start with the [setup guide](https://payroll-app-trid0n1.vercel.app/guide.html)**, which
also has the extension to download.

The `extension` folder is a small Chrome extension that types the checked week
into Payroller. To install it from this project instead, once per computer:

1. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this project's `extension` folder.
3. Reload the timesheet app and Payroller if they were already open.

Each week: press **Send to Payroller** on the cross-check card, open the pay run
in Payroller, and press **Fill and save this pay run** once; it does everyone. It corrects
cards to match the app, deletes allowances left at 0, excludes people with no
shifts and includes anyone missing. It
lists only problems and unusual changes. With no problems it presses Review and
then Save by itself, chooses Save only, and closes the STP box. It never sends
payslips or reports STP: those are still yours to do. A week it saves is then
committed in the timesheet app for you. If it lists a problem, nothing is
saved: sort it out and press Fill again, or press Review yourself.

**If Payroller won't let you sign in** (endless loading circle, or "undefined" is
not valid JSON) but works on your phone's mobile data, your home internet address
has probably been blocked. Turn the extension off, turn the router off at the wall
for about 10 minutes, then sign in again. Don't use the router's pinhole Reset
button. In a hurry, use your phone's hotspot.

**Doing the whole week with one button:** pin the extension (puzzle icon in Chrome, then
the pin) and press the bird, or press **Run this week's payroll** in the timesheet app. It first checks whether
Payroller already has that week, and asks before changing it. Then it gets the week from Jibble, loads it here, makes the pay
run in Payroller, fills it, saves it and commits the week. Sign in if it asks, and answer
any questions; it carries on by itself. The steps and questions show in the timesheet app, and Payroller
works in a tab behind it. Leave Chrome's "started debugging this browser" bar alone until it ends. Nothing else in the app can be used until it ends. In a week Brytnie works it also sets her 40% tax
and saves the pay run a second time. If something looks wrong it stops and says why.
It never sends payslips or reports STP.

The same extension adds a **Get … from Jibble** button beside the upload button. It
opens Jibble, exports last week's Time entries list and loads it here. If Jibble
asks you to sign in, do that and it carries on.

**Starting it from your phone:** on the PC, right-click the bird, choose **Options**, then
**Pair a phone**. On the phone, open the timesheet app, press **Run this week's
payroll** and type the code. That is once only; the button then starts the run and shows its
progress step by step, and any questions, with **Cancel** and **Start again**. Payroller also shows as live video while it works; **Stop watching** turns that off. The PC has to be on, awake and signed in to Windows, with Chrome running; a dot on the phone
shows whether it is. Chrome can have no window open, as long as **Continue running background
apps when Google Chrome is closed** is on in `chrome://settings/system`. If Payroller has
signed out, the phone says so: sign in on the PC, or press **Open remote desktop** if you're away,
and the run carries on. The extension gets as far as the email (Chrome briefly shows a "started
debugging" bar); the password page has a bot check, so that part is yours. If it then wants a 6-digit code, copy
it on the phone and press **Paste from clipboard** in the app, or paste it into the box. Either sends it. If you lose the
phone, press **New code** on the Options page.

**Public holidays and pay rates:** once a day the extension checks Business Victoria's holidays and
Fair Work's pay guide. New holidays wait for you to approve them. If a rate differs, the app shows a banner:
press **Review** and choose what to change.

**Having the sign-in code fetched from the email:** this is a second, smaller extension for the
Chrome profile that gets Payroller's code emails.

1. In the main profile, right-click the bird, choose **Options**, then **Connect the email profile**.
2. In the other profile, open `chrome://extensions`, turn on **Developer mode**, press **Load
   unpacked** and pick the `mail-extension` folder. Its page opens by itself: type in the code.
3. It should say **Gmail can be read**. If not, sign in to Gmail in that profile and reload the page.

If the code can't be fetched, the phone asks for it as before. The password is still yours to enter.
**Turn off** on either Options page stops it.

After the files in `extension` change, press the reload arrow on its card in
`chrome://extensions`.

---

## Access model — please read

**There is no login, and the repository is public.** Anyone can read and edit
everything, including your employees' names, hours and pay rates.

Both were deliberate choices, so that the app just opens. Together they mean:

- The Supabase project URL and key are in `index.html`, which is published at
  **github.com/trid0n/payroll-app** for anyone to read. The database has no
  further protection, so that is enough for full access. GitHub is routinely
  scraped for exactly these keys.
- `robots.txt` and a `noindex` tag keep the *deployed app* out of Google, but
  they do nothing about the repo.
- Anyone who reaches it can also **delete** everything, and there is no undo —
  see "Saving, and backups" below for the one thing that guards against that.
- If the data is ever wiped or tampered with, restoring from a backup fixes the
  data but not the access; only the two changes below do that.

Two things reverse this, independently:

1. **Make the repo private** — github.com → Settings → General → Danger Zone →
   Change repository visibility. Vercel deploys from private repos identically.
2. **Add a login** — `supabase/lock-down.sql` plus the matching change it
   describes in `index.html`. After that the published key grants nothing
   without a password, and the repo being public stops mattering.

If you want to change this later, it's a small job, not a rebuild:
`supabase/lock-down.sql` puts the app behind a single login and explains the
matching change needed in `index.html`. Both halves have to be done together.

---

## Setup from scratch

Steps 1–7 need a logged-in browser on supabase.com, github.com and vercel.com,
so they're yours to do. Everything else is already written.

### 1. Create the Supabase project

1. Go to **supabase.com** → **New project**.
2. Name it something like `support-beyond-payroll`. Pick the **Sydney** region.
3. Save the database password somewhere — you won't need it for this app, but
   you'll want it eventually.

### 2. Create the tables

1. In the project, open **SQL Editor → New query**.
2. Paste the entire contents of [`supabase/schema.sql`](supabase/schema.sql) and
   press **Run**.
3. You should see "Success. No rows returned."

The whole file is safe to run again any time; it won't duplicate or destroy
anything.

### 3. Get your two values

**Settings → API**, and copy:

- **Project URL** — looks like `https://abcdefghijk.supabase.co`
- **Publishable / anon key** — the long one starting `sb_publishable_…`

That key is *meant* to be public and to sit in the page source — the same
category as a Stripe publishable key. It is not a leak.

### 4. Paste them into two files

In **`index.html`**, near the top of the first `<script>` block (search for
`YOURPROJECT`), replace both lines:

```js
const SUPABASE_URL = 'https://YOURPROJECT.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_REPLACE_ME';
```

In **`.github/workflows/keepalive.yml`**, replace the same two placeholders —
note the key appears **twice** there:

```yaml
curl -sf "https://YOURPROJECT.supabase.co/rest/v1/payroll_config?select=id&limit=1" \
  -H "apikey: sb_publishable_REPLACE_ME" \
  -H "Authorization: Bearer sb_publishable_REPLACE_ME" \
  -o /dev/null
```

Until you do this, the app shows "Not connected to a database yet" instead of
loading.

### 5. Put it on GitHub

The repo is **github.com/trid0n/payroll-app**, and it is public — see "Access
model" above for what that costs. From this folder:

```bash
git remote add origin https://github.com/trid0n/payroll-app.git
```

```bash
git push -u origin main
```

### 6. Deploy on Vercel

1. **vercel.com/new** → import the repo.
2. Framework preset: **Other**. Leave the build command and output directory
   **empty**.
3. Deploy. It serves `index.html` at the root and redeploys on every push to
   `main`.

### 7. Start the keep-alive

In the repo on GitHub: **Actions → Supabase keep-alive → Run workflow**. Confirm
it goes green. After that it runs itself, every 6 hours.

If you skip this, Supabase pauses the project after 7 days of too little
activity and the app stops loading until you un-pause it by hand.

The job both reads and **writes** (it bumps a row in the `keepalive` table). A
daily read on its own is not enough — this project ran one successfully for 18
consecutive days and Supabase still scheduled it for pausing. If the job starts
failing with `PGRST205`, the `keepalive` table is missing: re-run
`supabase/schema.sql`.

Two things this cannot protect you from:

- GitHub disables scheduled workflows in a repository that has seen no activity
  for 60 days. If you go two months without pushing anything, the keep-alive
  stops and the pause clock starts.
- The schedule is best-effort. GitHub delays or skips scheduled runs under load,
  which is why it runs four times a day rather than once.

The only guaranteed fix is Supabase's paid plan, which does not pause projects.

---

## Moving your existing data across

Your current data lives in the old offline app's browser storage. Nothing
transfers automatically — you export it and import it once:

1. Open the old app (`archive/schads-timesheet-calculator_36.html`).
2. Click **Download app + backup**. It saves a
   `support-beyond-backup-YYYY-MM-DD-HHMMSS.json` file.
3. Open the new app's URL.
4. Click **Import backup** and choose that file.

That brings across the roster, rate levels, aliases, public holidays, km
settings, allowances and **every committed week of history**.

Do this once, and check the Km's History tab looks right before you start using
the online version for real. Keep the old file and its backup until you're
confident.

**Importing a backup replaces everything**, it doesn't merge. Don't import an
old backup over newer online work.

---

## Saving

**Everything saves online as you go, and there is nothing to click.** Every edit
— a rate, a km figure, a committed week — goes straight to the database as you
make it. Closing the tab loses nothing. If a save can't get through, the app
says so and parks the work until next time, including if the browser or the
machine dies mid-edit.

There is deliberately no save button, no export button, and no backup prompt.
The app used to write a backup file on every commit and that was removed: the
database is the live copy, and the file was noise.

### If you ever need to recover

Worth knowing this exists, even though you'll probably never use it. There is no
undo for destroyed data — Supabase's free tier has no restorable backups, and
the app still has a **Delete all** button in Km's History.

Press **F12** to open the browser console. To take a copy of everything:

```js
exportBackup()
```

That downloads a JSON file. To put one back, type this and pick the file:

```js
importBackup()
```

Both work from the console only — there are no buttons for them, on purpose.
Worth running `exportBackup()` once before anything drastic, like a rate rise or
a bulk edit.

---

## Using it day to day

Nothing about the workflow changed. Export the **Weekly Raw Time Entries** CSV
from Jibble (the one *with* the shift notes column — the similar "Weekly Raw
Timesheet" export won't work), upload it, check the week, commit it.

Changes save to the database automatically as you make them. If a save can't get
through, the app tells you, and it parks the unsaved work so it can be finished
next time you open it — including if the browser or the machine dies mid-edit.

---

## If something goes wrong

**"Could not reach the database"** — the app won't start rather than show you
made-up defaults you might then save over the top of your real data. Check your
internet and hit Try again. If it persists, check the Supabase dashboard for a
paused project.

**A setting won't stick** — run
[`supabase/repair-columns.sql`](supabase/repair-columns.sql) in the SQL Editor.
Safe to run any time.

**Saves seem to be going missing** — in the browser console (F12):

```js
startSaveDebug()
```

Reproduce the problem, then run `dumpSaveLog()` and send what it prints. The log
survives a refresh, which is the whole point of it.

---

## What's deliberately not done

- **No login.** See "Access model" above.
- **No offline mode.** "Download app + backup" still saves a copy of the app
  itself, but that copy needs the internet — it's the backup JSON that matters
  now.
- **No multi-device conflict handling.** Two devices editing at the same time is
  last-write-wins. Fine for one person; worth revisiting if that changes.
- **No test suite.** Changes to the pay engine are validated against real Jibble
  CSVs and real Payroller payslips, which is a higher bar than unit tests would
  be, and a manual one.

Project notes for future work — including the SCHADS rules the calculations
implement and the traps in the persistence layer — are in
[`CLAUDE.md`](CLAUDE.md).

## The Sunday reminder

The phone gets a "Payroll is ready to run" notification every Sunday. Tapping it asks before
anything runs. Change the time or turn it off at the top of the setup guide, opened
on the phone (the cog, then **Setup guide**).

It is sent by GitHub (Actions → Sunday payroll reminder), using a repo secret named `PUSH_KEY`.
**Run workflow** there sends one straight away as a test.

The same switch turns on notifications for new public holidays and pay rates waiting for approval
(Actions → New rates and holidays), once for each.
