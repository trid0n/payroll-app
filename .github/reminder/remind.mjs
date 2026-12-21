/* Sends the Sunday "run payroll" reminder to the phone. Run by .github/workflows/reminder.yml.

   The push carries no message, so nothing about the business goes through Apple: sw.js on the
   phone writes the words itself. The signing key is the only secret here. Without it nobody
   else can use the phone's address, which sits in the open database. */
const REST = 'https://grspmjuuqfvjkwlswioj.supabase.co/rest/v1/payroll_config'; // public values, as in keepalive.yml
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imdyc3BtanV1cWZ2amt3bHN3aW9qIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc2NjUyNTYsImV4cCI6MjEwMzI0MTI1Nn0.19IwDPKIUcvnM4yaEVYg2-l2d5pmTDqYfG7dGlhzx8s';
export const PUBLIC_KEY = 'BCA7FitOj9cTWmaGeAAKoeTduGuxgUPyXwHf83luAEdVcgIazPmVAAy31XPmmypnzEswXcJQeeB4-qvMtghePT8'; // same as in index.html
const SITE = 'https://payroll-app-trid0n1.vercel.app';
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const AHEAD = 5 * 60; // minutes. GitHub starts jobs hours late, so each one waits for the time itself.

// Minutes until the reminder in Warragul, or null when it isn't Sunday there. Negative once it has passed.
export function minutesUntil(time, now) {
  const at = Object.fromEntries(new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const m = /^(\d\d):(\d\d)$/.exec(time || '');
  if (!m || at.weekday !== 'Sun') return null;
  return m[1] * 60 + +m[2] - (at.hour * 60 + +at.minute);
}

// What to do right now: 'send', 'wait' or 'stop'. dueAt names this Sunday's reminder.
export function decide(set, sent, now) {
  const left = set && set.on && set.endpoint ? minutesUntil(set.time, now) : null;
  if (left === null || left > AHEAD) return { act: 'stop' };
  if (left > 0) return { act: 'wait' };
  const dueAt = (Math.floor(now / 60000) + left) * 60000;
  // Moving it to a time that has already gone by isn't a request for one now.
  if ((set.setAt || 0) > dueAt + 60000 || ((sent && sent.dueAt) || 0) >= dueAt) return { act: 'stop' };
  return { act: 'send', dueAt };
}

const unB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const utf8 = (text) => new TextEncoder().encode(text);
export async function signature(endpoint, secret, now, publicKey = PUBLIC_KEY) {
  const pub = unB64(publicKey), ec = { name: 'ECDSA', namedCurve: 'P-256' };
  const jwk = { kty: 'EC', crv: 'P-256', d: secret, x: b64(pub.slice(1, 33)), y: b64(pub.slice(33)) };
  const key = await crypto.subtle.importKey('jwk', jwk, ec, false, ['sign']);
  const body = [{ typ: 'JWT', alg: 'ES256' }, { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: SITE }]
    .map((part) => b64(utf8(JSON.stringify(part)))).join('.');
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(body));
  return `vapid t=${body}.${b64(signed)}, k=${publicKey}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(url, opts = {}) {
  for (let tries = 1; ; tries++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000), ...opts });
      if (res.status < 500 && res.status !== 429) return res;
      if (tries === 4) return res;
    } catch (e) { if (tries === 4) throw e; }
    await sleep(tries * 5000);
  }
}
export const db = async (query, opts = {}) => {
  const res = await call(REST + query, { ...opts, headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json', ...opts.headers } });
  if (!res.ok) throw new Error(`the database said ${res.status}`);
  return res;
};
const rows = async () => {
  const all = await (await db('?id=in.(reminder,reminder-sent)&select=id,data')).json();
  return Object.fromEntries(all.map((r) => [r.id, r.data]));
};
const saveSent = (data) => db('?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ id: 'reminder-sent', data }) });
// Several jobs can be waiting at once. Only one of them gets a row back from this.
async function claim(dueAt) {
  await db('?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify({ id: 'reminder-sent', data: { dueAt: 0 } }) });
  const mine = await db(`?id=eq.reminder-sent&data->>dueAt=neq.${dueAt}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ data: { dueAt } }) });
  return (await mine.json()).length > 0;
}

export async function send(endpoint, seconds = 14400) {
  const secret = (process.env.PUSH_KEY || '').trim();
  if (!secret) throw new Error('the PUSH_KEY secret has not been added to the repo');
  if (!PUSH_HOSTS.test(new URL(endpoint).hostname)) throw new Error("the saved address isn't a phone's");
  const res = await call(endpoint, { method: 'POST', headers: { Authorization: await signature(endpoint, secret, Date.now()), TTL: String(seconds), Urgency: 'high', 'Content-Length': '0' } });
  if (!res.ok) throw new Error(`the phone's push service said ${res.status} ${(await res.text()).slice(0, 200)}`);
}

export async function main() {
  if (process.env.EVENT !== 'schedule') {
    // "at 14:05" in test.txt waits for that time as a Sunday would, pretending today is one.
    // It claims nothing, so the real Sunday is left alone.
    const { readFile } = await import('node:fs/promises');
    const at = process.env.EVENT === 'push' ? /\bat (\d\d:\d\d)\b/.exec(await readFile(new URL('./test.txt', import.meta.url), 'utf8')) : null;
    let shift = 0;
    while (at && minutesUntil(at[1], Date.now() + shift) === null) { shift += 86400000; if (shift > 7 * 86400000) throw new Error('that time cannot be read'); }
    for (;;) {
      const { reminder } = await rows();
      if (!reminder || !reminder.on || !reminder.endpoint) throw new Error('no phone has the reminder turned on');
      const { act } = at ? decide({ ...reminder, time: at[1], setAt: 0 }, null, Date.now() + shift) : { act: 'send' };
      if (act === 'stop') return console.log('That time is too far off to wait for.');
      if (act === 'send') { await send(reminder.endpoint); return console.log(`Test reminder sent at ${new Date().toISOString()}.`); }
      await sleep(60000 - (Date.now() % 60000) + 500);
    }
  }
  for (;;) {
    const now = Date.now(), got = await rows(), { act, dueAt } = decide(got.reminder, got['reminder-sent'], now);
    if (act === 'stop') return console.log('Nothing to send now.');
    if (act === 'send') {
      if (!(await claim(dueAt))) return console.log('Another job sent it.');
      try { await send(got.reminder.endpoint); } catch (e) { await saveSent({ dueAt, failed: true }); throw e; }
      return console.log('Reminder sent.');
    }
    await sleep(60000 - (now % 60000) + 500); // read again each minute, as the time can be changed meanwhile
  }
}
if (typeof process !== 'undefined' && process.env.GITHUB_ACTIONS && process.argv[1].endsWith('remind.mjs')) await main();
