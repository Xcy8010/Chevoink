;(function () {
  // Archived artifacts load this same file as a compatibility script before
  // their original boot theme. Keep their own visual initialization intact.
  if (document.currentScript?.getAttribute('src') === '/api/app-releases/legacy-foreground.js') return
  const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)')
  let preference = 'system'
  try {
    const saved = JSON.parse(localStorage.getItem('chevoink-shell'))
    // Legacy light was also saved automatically. Only legacy dark proves a user choice.
    const preferred = saved?.state?.themePreference ?? (saved?.state?.theme === 'dark' ? 'dark' : 'system')
    if (preferred === 'dark' || preferred === 'light') preference = preferred
  } catch {
    // Storage may be unavailable or contain invalid JSON.
  }

  const root = document.documentElement
  const themeHint = document.querySelector('meta[name="theme-color"]')
  const android = /\bChevoinkApp\b/.test(navigator.userAgent)
  if (android) root.dataset.bootPlatform = 'android'
  else if (/\bChevoinkDesktop\/\d+\.\d+\.\d+\b/.test(navigator.userAgent)) root.dataset.bootPlatform = 'windows'
  // An immutable release restores its route in a deferred script, after this first paint.
  const route = location.pathname.startsWith('/api/app-releases/artifacts/')
    ? (new URLSearchParams(location.search).get('route') || '/')
    : location.pathname + location.search + location.hash
  const path = route.split(/[?#]/, 1)[0]
  const navigation = performance.getEntriesByType?.('navigation')[0]
  const entry = route === '/' && navigation?.type !== 'reload' && navigation?.type !== 'back_forward'
  if (!root.dataset.bootPlatform && (entry || /^\/(?:welcome|features|agent|legal|account\/(?:welcome|docs))\/?$/i.test(path))) {
    root.dataset.bootWelcome = ''
  }
  function applyTheme(theme) {
    root.classList.remove('light', 'dark')
    root.classList.add(theme)
    const background = getComputedStyle(root).getPropertyValue('--boot-background').trim()
    themeHint?.setAttribute('content', background)
    themeHint?.removeAttribute('media')

    // Match the native bars while the release bundle and account are still loading.
    if (android) {
      const appearance = window.Capacitor?.Plugins?.ImmersiveMode
      if (appearance?.setSystemBarAppearance) {
        void appearance.setSystemBarAppearance({ color: background, dark: theme === 'dark' })
          .catch(() => { /* Older shells retain their startup appearance until app initialization. */ })
      }
    }
  }

  applyTheme(preference === 'system' ? (systemTheme?.matches ? 'dark' : 'light') : preference)
  if (preference === 'system') {
    systemTheme?.addEventListener?.('change', function applyStartupSystemTheme(event) {
      if (document.getElementById('app-loading')) applyTheme(event.matches ? 'dark' : 'light')
      else systemTheme.removeEventListener('change', applyStartupSystemTheme)
    })
  }
})()

// The app-level resource recovery cannot run if the initial module itself
// never arrives. Only retry the current document's same-origin Vite entry
// script; leave old archived bootstraps and ordinary runtime errors alone.
;(function () {
  const root = document.documentElement
  if (root.dataset.sessionActivity !== 'native' || location.pathname.startsWith('/api/app-releases/artifacts/')) return
  const waits = [300, 900]
  let count = 0
  let entry
  let timer
  let notice

  function match(target) {
    if (!(target instanceof HTMLScriptElement) || target.type !== 'module' || !target.src) return false
    const url = new URL(target.src, location.href)
    return url.origin === location.origin && /^\/assets\/index-[\w-]+\.js$/.test(url.pathname)
  }
  function retry() {
    if (!entry?.isConnected) return
    // Cloning script elements can preserve their already-started flag.
    const replacement = document.createElement('script')
    for (const attribute of entry.attributes) replacement.setAttribute(attribute.name, attribute.value)
    if (entry.nonce) replacement.nonce = entry.nonce
    const previous = entry
    entry = replacement
    previous.replaceWith(replacement)
  }
  function exhausted() {
    const splash = document.getElementById('app-loading')
    if (!splash || notice) return
    notice = document.createElement('div')
    notice.setAttribute('role', 'alert')
    const message = document.createElement('p')
    message.textContent = '暂时无法加载应用，请检查网络连接。'
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = '重试'
    button.addEventListener('click', function () {
      count = 0
      notice.remove()
      notice = undefined
      retry()
    })
    notice.append(message, button)
    splash.append(notice)
  }
  function onError(event) {
    if (!match(event.target) || entry && entry !== event.target || timer !== undefined) return
    entry = event.target
    if (count >= waits.length) return exhausted()
    timer = setTimeout(function () {
      timer = undefined
      retry()
    }, waits[count++])
  }
  function onLoad(event) {
    if (!match(event.target) || entry && entry !== event.target) return
    clearTimeout(timer)
    notice?.remove()
    document.removeEventListener('error', onError, true)
    document.removeEventListener('load', onLoad, true)
  }
  document.addEventListener('error', onError, true)
  document.addEventListener('load', onLoad, true)
})()

// Loaded by the delivery layer for older documents; an already resident document
// can only install this listener on its next real navigation.
;(function () {
  const root = document.documentElement
  if (!root.dataset || root.dataset.sessionActivity) return
  document.documentElement.dataset.sessionActivity = 'legacy'

  const endpoint = '/api/auth/session/activity'
  let identity
  let expectedOwner
  let sessionChanged = false
  let lastSent = -Infinity
  let pendingAt = 0
  let timer
  let sending = false

  const key = 'chevoink-selected-device'
  function selection() {
    try { return JSON.parse(localStorage.getItem(key) || 'null')?.id } catch { return null }
  }
  const nativeFetch = window.fetch.bind(window)
  let generation = 0
  // An old module has no device header. Its normal bootstrap can rotate the
  // selected device's signed refresh credential even after the primary cookie expires.
  window.fetch = function (input, init) {
    const url = new URL(typeof input === 'string' ? input : input.url || input, location.href)
    if (url.origin !== location.origin) return nativeFetch(input, init)
    const method = (init?.method || input.method || 'GET').toUpperCase()
    if (method === 'GET' && (url.pathname === '/api/app-releases/bootstrap' || url.pathname === '/api/users/me')) {
      const device = identity?.deviceId || selection()
      if (device && (init?.credentials || input.credentials) !== 'omit') {
        const requestHeaders = new Headers(init?.headers ?? input.headers)
        if (!requestHeaders.has('X-Chevoink-Device')) requestHeaders.set('X-Chevoink-Device', device)
        return nativeFetch(input, { ...init, headers: requestHeaders })
      }
    }
    const result = nativeFetch(input, init)
    if (method === 'POST' && /^\/api\/auth\/(?:(?:email|sms)\/)?(?:login|register)$/.test(url.pathname)) {
      result.then(response => {
        if (response.ok) {
          generation++
          expectedOwner = undefined
          sessionChanged = false
          identity = undefined
          opened()
        }
      }, () => {})
    }
    return result
  }
  function headers() {
    const result = { 'Content-Type': 'application/json' }
    const device = identity?.deviceId || selection()
    if (device) result['X-Chevoink-Device'] = device
    try {
      const token = localStorage.getItem('chevoink-session-token')
      if (token && !/\bChevoinkDesktop\//.test(navigator.userAgent)) result.Authorization = 'Bearer ' + token
    } catch { /* Cookies are sufficient when storage is unavailable. */ }
    return result
  }

  async function flush() {
    clearTimeout(timer)
    timer = undefined
    if (sending || !pendingAt) return
    sending = true
    const observed = pendingAt
    pendingAt = 0
    lastSent = Date.now()
    try {
      const options = { credentials: 'same-origin', cache: 'no-store', headers: headers() }
      if (!identity) {
        const requestGeneration = generation
        const initialSelection = selection()
        const response = await nativeFetch(endpoint, options)
        if (!response.ok) return
        const { data } = await response.json()
        if (!data?.deviceId || !data.userId || requestGeneration !== generation || selection() !== initialSelection) return
        if (expectedOwner && expectedOwner !== data.userId) return
        identity = { deviceId: data.deviceId, userId: data.userId }
        try { localStorage.setItem(key, JSON.stringify({ id: data.deviceId, userId: data.userId })) } catch { /* Storage is optional. */ }
      }
      // Pin the document to its verified session. A late event from a different
      // tab cannot renew the newly selected account.
      const reportedIdentity = identity
      const report = await nativeFetch(endpoint, { ...options, headers: headers(), method: 'POST', keepalive: true,
        body: JSON.stringify({ ...identity, elapsedMs: Math.max(0, Date.now() - observed) }) })
      if (report.status === 409 && reportedIdentity === identity) sessionChanged = true
    } catch { /* The next foreground event can retry if the connection is lost. */ }
    finally {
      sending = false
      if (pendingAt) schedule()
    }
  }
  function schedule() {
    const delay = Math.max(0, 60_000 - (Date.now() - lastSent))
    if (!delay || document.visibilityState !== 'visible') void flush()
    else timer ??= setTimeout(flush, delay)
  }
  function opened() {
    if (document.visibilityState !== 'visible') return
    // Only a new foreground opening can follow a same-account login in another
    // tab. Delayed input and background flushes stay pinned to their original device.
    const selected = selection()
    if (identity && (sessionChanged || (selected && selected !== identity.deviceId))) {
      expectedOwner = identity.userId
      identity = undefined
      sessionChanged = false
      generation++
    }
    pendingAt = Date.now()
    void flush()
  }
  function input(event) {
    if (!event.isTrusted || document.visibilityState !== 'visible') return
    pendingAt = Date.now()
    schedule()
  }
  for (const type of ['pointerdown', 'keydown', 'input', 'wheel', 'touchmove', 'click']) {
    document.addEventListener(type, input, { capture: true, passive: true })
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') opened()
    else void flush()
  })
  window.addEventListener('pageshow', event => { if (event.persisted) opened() })
  window.addEventListener('pagehide', flush)
  opened()
})()
