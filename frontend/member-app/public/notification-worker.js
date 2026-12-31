self.addEventListener("push", event => {
  event.waitUntil(self.registration.showNotification("CircleUp", {
    body: "Open CircleUp to view an update.",
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow("/app"));
});
