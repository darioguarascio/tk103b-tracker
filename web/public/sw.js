self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || 'Tracker';
  event.waitUntil(self.registration.showNotification(title, {
    body: formatBody(data),
    tag: data.tag || 'tk103b',
    data: { url: data.url || '/' },
  }));
});

function formatBody(data) {
  const ahead = Number(data.aheadMs) || 0;
  const bits = [];
  if (data.label) bits.push(data.label);
  if (data.gpsTime) {
    const when = new Date(new Date(data.gpsTime).getTime() - ahead);
    if (!Number.isNaN(when.getTime())) {
      bits.push(when.toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }));
    }
  }
  const speed = Number(data.speed);
  if (Number.isFinite(speed) && speed > 0) bits.push(`${Math.round(speed)} km/h`);
  return bits.join(' · ');
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of list) {
      if (new URL(client.url).origin === self.location.origin) {
        await client.focus();
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
