// UPG-08: Dateza Web Push Service Worker.
// Displays strictly generic E2EE-safe notifications and opens authorized internal deep links on click.

self.addEventListener("push", (event) => {
  let payload = {
    title: "Dateza",
    body: "You have a new update on Dateza.",
    deep_link: "/notifications",
    type: "new_message",
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        payload = {
          title: typeof parsed.title === "string" ? parsed.title : payload.title,
          body: typeof parsed.body === "string" ? parsed.body : payload.body,
          deep_link:
            typeof parsed.deep_link === "string" && parsed.deep_link.startsWith("/")
              ? parsed.deep_link
              : "/notifications",
          type: typeof parsed.type === "string" ? parsed.type : payload.type,
        };
      }
    }
  } catch {
    // Keep safe generic fallback
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      data: { deep_link: payload.deep_link, type: payload.type },
      tag: payload.type,
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target =
    event.notification?.data?.deep_link &&
    typeof event.notification.data.deep_link === "string" &&
    event.notification.data.deep_link.startsWith("/")
      ? event.notification.data.deep_link
      : "/notifications";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          client.focus();
          if ("navigate" in client) return client.navigate(target);
          return client;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return null;
    })
  );
});
