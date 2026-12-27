/* Tells the phone that a sign-in on the PC is done, so he can go back to the app. The PC sends it
   itself (nudge in extension/background.js), signed with its own key. A phone ties each key to one
   worker, so this one is apart from sw.js, whose key only GitHub has. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('push', (e) => e.waitUntil(self.registration.showNotification('Signed in', {
  body: 'Payroll is carrying on. Tap to go back to the app.', icon: '/icon-180.png', tag: 'signed-in',
})));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (open) { try { await open.focus(); return; } catch (err) { /* open a new one */ } }
    await self.clients.openWindow('/');
  })());
});
