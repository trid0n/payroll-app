/* Only shows the Sunday reminder and opens the app from it. It has no fetch handler on
   purpose: caching the page here could leave the phone on an old version of the app. */
const day = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const leave = async (note) => (await caches.open('sb-reminder')).put(note, new Response(String(Date.now())));
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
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
    if (self.navigator.setAppBadge) await self.navigator.setAppBadge(1);
  };
  e.waitUntil(Promise.all([show, mark().catch(() => {})]));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    // Left where the app looks as it opens or comes back: a message alone is lost if it isn't loaded yet.
    await leave('/asked');
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (open) { open.postMessage('reminder'); try { await open.focus(); return; } catch (err) { /* open a new one */ } }
    await self.clients.openWindow('/');
  })());
});
