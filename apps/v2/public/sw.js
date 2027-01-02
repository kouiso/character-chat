// 話しかけの Web Push 受け手。通知本文と遷移先 URL は payload に乗ってくる。
// build が版の印を書き込む。中身が毎回変わるので、ブラウザが新しい版に気づける。
const BUILD_ID = "__BUILD_ID__";

// 更新は画面の帯の「今すぐ更新」で受ける。勝手に入れ替えない。
self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.type === "SKIP_WAITING") self.skipWaiting();
  if (event.data.type === "BUILD_ID") event.ports[0]?.postMessage(BUILD_ID);
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = { title: "AI Chat", body: event.data.text(), url: "/" };
  }
  const title = payload.title || "AI Chat";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: payload.body || "",
      icon: "/pwa-192x192.png",
      badge: "/pwa-64x64.png",
      tag: payload.tag || undefined,
      data: { url: payload.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      // 既に同じ会話を開いとる画面があればそこへ寄せる。
      for (const client of clients) {
        if (client.url.endsWith(url) && "focus" in client) return client.focus();
      }
      return self.clients.openWindow(url || "/");
    }),
  );
});
