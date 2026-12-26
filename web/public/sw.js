// Shows push notifications. The app itself always loads from the network, so
// there's never an old version stuck on someone's device.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  const { title = "Bro app", body = "", channelId = "" } = event.data?.json() ?? {};
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: channelId,
      renotify: !!channelId,
      icon: "/icon-192.png",
      data: { channelId },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { channelId } = event.notification.data ?? {};
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).pathname.startsWith("/app"));
      if (open) {
        await open.focus();
        if (channelId) open.postMessage({ channelId });
      } else {
        await self.clients.openWindow(channelId ? `/app/#/channel/${channelId}` : "/app/");
      }
    })(),
  );
});
