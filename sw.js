/* Only shows the Sunday reminder, or that a new holiday or pay rate needs approving, and opens
   the app from it. It has no fetch handler on
   purpose: caching the page here could leave the phone on an old version of the app. */
const day = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const leave = async (note) => (await caches.open('sb-reminder')).put(note, new Response(String(Date.now())));
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
const ROW = 'https://grspmjuuqfvjkwlswioj.supabase.co/rest/v1/payroll_config?id=eq.approvals-sent&select=data'; // public values, as in index.html
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imdyc3BtanV1cWZ2amt3bHN3aW9qIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc2NjUyNTYsImV4cCI6MjEwMzI0MTI1Nn0.19IwDPKIUcvnM4yaEVYg2-l2d5pmTDqYfG7dGlhzx8s';
/* A push carries no words, so which one this is comes from the row approvals.mjs writes just
   before it sends. Each is shown once; anything else is the Sunday reminder. */
const approval = async () => {
  try {
    const res = await fetch(ROW, { cache: 'no-store', signal: AbortSignal.timeout(8000), headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } });
    const { at = 0, text } = ((await res.json())[0] || {}).data || {};
    const box = await caches.open('sb-reminder'), last = await box.match('/told');
    if (!text || Date.now() - at > 25 * 60 * 60 * 1000 || (last && Number(await last.text()) >= at)) return null;
    await box.put('/told', new Response(String(at)));
    return text;
  } catch (err) { return new Date().getDay() === 0 ? null : 'Open the app to see what is new.'; }
};
const badge = async () => {
  if (!self.navigator.setAppBadge) return;
  const box = await caches.open('sb-reminder');
  await self.navigator.setAppBadge((await Promise.all(['/due', '/approve'].map((n) => box.match(n)))).filter(Boolean).length || 1);
};
self.addEventListener('push', (e) => e.waitUntil((async () => {
  const text = await approval();
  if (!text) return payroll();
  const show = self.registration.showNotification('Something to approve', { body: text, icon: '/icon-180.png', data: 'review' });
  return Promise.all([show, leave('/approve').then(badge).catch(() => {})]);
})()));
const payroll = () => {
  // The Saturday to Friday week that last finished, as lastCompletedWeekEnd does in index.html.
  const to = new Date(); to.setDate(to.getDate() - (((to.getDay() - 5 + 7) % 7) || 7));
  const from = new Date(to); from.setDate(from.getDate() - 6);
  const show = self.registration.showNotification('Payroll is ready to run', {
    body: `Week of ${day(from)} - ${day(to)}. Nothing starts until you approve it.`,
    icon: '/icon-180.png', // no tag: a second one with the same tag replaces the first without a sound or banner
  });
  // The 1 on the app's icon, for one that gets missed. The app clears both once it's answered.
  const mark = async () => {
    await leave('/due');
    await badge();
  };
  return Promise.all([show, mark().catch(() => {})]);
};
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    // Left where the app looks as it opens or comes back: a message alone is lost if it isn't loaded yet.
    await leave(e.notification.data === 'review' ? '/review' : '/asked');
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (open) { open.postMessage('reminder'); try { await open.focus(); return; } catch (err) { /* open a new one */ } }
    await self.clients.openWindow('/');
  })());
});
