// No fetch handler or offline cache. Only display a generic notification.
self.addEventListener('push', (event) => {
  event.waitUntil(self.registration.showNotification('Lidseerr', {
    body: event.data?.text() || 'A music request was updated.',
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/#notifications'));
});
