// A fixed scope survives Studio's versioned asset prefix on release changes.
export const noticeWorker = String.raw`// Notification-only scope. Never intercept navigations or cache author data.
// This narrow scope has no app shell to coordinate with. Keep the subscription.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))

self.addEventListener('push', event => {
  let notice
  try { notice = event.data?.json() } catch { return }
  const kind = notice?.kind
  if (kind !== 'attention' && kind !== 'agreed' && kind !== 'result') return
  const reminder = kind === 'agreed' || notice.agreed === true
  const result = kind === 'result' || notice.result === true
  const body = [reminder && '到约好的时间了。', kind === 'attention' && '有创作任务等你回复。',
    result && '你关注或交办的事有了新消息。'].filter(Boolean).join('')
  event.waitUntil(self.registration.showNotification('启创墨域', {
    body, icon: '/favicon-48.png', tag: 'ink-reminder-' + kind,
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
