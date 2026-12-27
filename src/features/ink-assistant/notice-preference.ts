// Only an opted-in device without a push provider may keep its existing
// connection in the background. No message text is persisted here.
export const noticePreference = (owner: string) => 'chevoink:ink:notice:' + owner
export const preferenceChanged = 'chevoink:ink-notice-preference'

export function noticeLogin(owner: string, mode: 'page' | 'push') {
  try {
    const [saved, login] = (localStorage.getItem(noticePreference(owner)) ?? '').split(':')
    return saved === mode && /^[a-f0-9]{64}$/.test(login) ? login : undefined
  } catch { return undefined }
}

export function backgroundLogin(owner: string) {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted' ? noticeLogin(owner, 'page') : undefined
}
