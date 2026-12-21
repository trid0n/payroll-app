/* Tells the phone when a new public holiday or pay rate is waiting for a yes. Run a few times a
   day by .github/workflows/approvals.yml. The extension on the PC does the looking up; this
   compares what it found with what the app has, using the app's own functions, read straight out
   of index.html so the two can't disagree. Each thing is notified about once. */
import { readFile } from 'node:fs/promises';
import { db, send } from './remind.mjs';

const NEEDS = ['RATE_FIELDS', 'RATE_FIELD_LABELS', 'PAYROLL_WEEK_END_DOW', 'money', 'addDaysISO', 'lastCompletedWeekEnd', 'tableExcerpt', 'lineExcerpt', 'officialRateCheck', 'holidayKey', 'undecidedHolidays', 'holidaysToApprove'];
export function appFunctions(html) {
  const src = html.replace(/\r\n/g, '\n');
  const parts = NEEDS.map((name) => {
    const m = new RegExp(`^(?:const ${name} = .*;.*|function ${name}\\(.*(?:\\}$|\\n[\\s\\S]*?\\n\\}$))`, 'm').exec(src);
    if (!m) throw new Error(`${name} isn't in index.html any more`);
    return m[0];
  });
  return new Function(`${parts.join('\n')}\nreturn { ${NEEDS.join(', ')} };`)();
}

// What is waiting and hasn't been put off: a tag for each, and the words for the notification.
export function waiting(app, main, official, today) {
  const seen = main.officialSeen || {}, tags = [], said = [];
  const { rows, tags: days } = app.holidaysToApprove(app.undecidedHolidays(official, seen, main.holidays || []), today);
  const fresh = rows.filter((h, i) => !(seen.holidaysLater || []).includes(days[i]));
  if (fresh.length) {
    tags.push(...days.filter((t) => !(seen.holidaysLater || []).includes(t)));
    const day = new Date(`${fresh[0].date}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const moves = fresh.filter((h) => h.was).length;
    said.push(fresh.length === 1 ? (moves ? `Public holiday moved: ${fresh[0].name} is now ${day}.` : `New public holiday: ${fresh[0].name}, ${day}.`)
      : !moves ? 'Multiple new public holidays.' : moves === fresh.length ? 'Multiple public holidays have changed date.' : 'Multiple public holidays to approve.');
  }
  const from = app.addDaysISO(app.lastCompletedWeekEnd(today), -6);
  const rates = app.officialRateCheck(official.rates, from, main.levels, main.allowances, main.kmSettings);
  if (rates.rows.length && seen.rates !== rates.key && seen.later !== rates.key) {
    tags.push(`rates ${rates.key}`);
    said.push(rates.rows.length === 1 ? "1 pay rate differs from Fair Work's." : `${rates.rows.length} pay rates differ from Fair Work's.`);
  }
  return { tags, text: said.join(' ') };
}

const save = (data) => db('?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ id: 'approvals-sent', data }) });

export async function main() {
  const test = process.env.EVENT !== 'schedule';
  const all = await (await db('?id=in.(main,official,reminder,approvals-sent)&select=id,data')).json();
  const { main: config, official, reminder, 'approvals-sent': sent = {} } = Object.fromEntries(all.map((r) => [r.id, r.data]));
  if (!config || !official) return console.log('Nothing has been looked up yet.');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  const app = appFunctions(await readFile(new URL('../../index.html', import.meta.url), 'utf8')), today = `${parts.year}-${parts.month}-${parts.day}`;
  const now = waiting(app, config, official, today);
  // "holiday" in test-approval.txt shows a real one's wording, by pretending the next isn't on the list.
  let sample = 'This is a test. New pay rates and public holidays will show up like this.';
  if (process.env.EVENT === 'push' && /\bholiday\b/.test(await readFile(new URL('./test-approval.txt', import.meta.url), 'utf8'))) {
    const next = config.holidays.map((h) => h.date).filter((d) => d >= today).sort()[0];
    sample = `Test. ${waiting(app, { ...config, holidays: config.holidays.filter((h) => h.date !== next), officialSeen: { rates: 'x', holidays: (config.officialSeen?.holidays || []).filter((d) => d !== next) } }, { ...official, rates: [] }, today).text}`;
  }
  const fresh = now.tags.filter((t) => !(sent.tags || []).includes(t));
  console.log(`${now.tags.length} waiting, ${fresh.length} not notified about yet.`);
  if (!reminder || !reminder.on || !reminder.endpoint) return console.log('No phone has notifications turned on.');
  if (!test && (!fresh.length || parts.hour < 8 || parts.hour >= 21)) return;
  // Saved first, as sw.js reads the words from it. Put back if it doesn't go, so the next job tries again.
  await save({ at: Date.now(), text: fresh.length ? now.text : sample, tags: [...(sent.tags || []), ...fresh].slice(-60) });
  try { await send(reminder.endpoint, 86400); } catch (e) { await save(sent); throw e; }
  console.log('Notification sent.');
}
if (process.env.GITHUB_ACTIONS && process.argv[1].endsWith('approvals.mjs')) await main();
