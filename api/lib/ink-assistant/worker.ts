// A fixed scope survives Studio's versioned asset prefix on release changes.
export const noticeWorker = String.raw`// Notification-only scope. Never intercept navigations or cache author data.
self.addEventListener('push', event => {
  let kind
  try { kind = event.data?.json()?.kind } catch { return }
  if (kind !== 'attention' && kind !== 'agreed') return
  event.waitUntil(self.registration.showNotification('启创墨域', {
    body: kind === 'attention' ? '有一项创作任务等你确认。' : '到约好的时间了，来看看小墨的消息吧。',
    icon: '/favicon-48.png', tag: 'ink-reminder-' + kind,
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const page = windows.find(client => {
      const url = new URL(client.url)
      return url.origin === self.location.origin && /^\/studio(?:\/|$)/.test(url.pathname)
    })
    if (page) {
      await page.focus()
      page.postMessage('chevoink:open-ink')
    } else {
      await self.clients.openWindow('/studio?assistant=ink')
    }
  })())
})
`
