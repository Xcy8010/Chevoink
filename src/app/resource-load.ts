// A lazy import is a read-only resource load, unlike an API mutation. Do not
// reload the document, repeat arbitrary component errors or retry forever.
const delays = [300, 900]
const cssFailure = /^Unable to preload CSS for (.+)$/
const repairs = new Map<string, Promise<void>>()
const repairedLinks = new WeakSet<HTMLLinkElement>()
const pendingCss = new WeakMap<() => Promise<unknown>, Set<string>>()
const loads = new WeakMap<() => Promise<unknown>, Promise<unknown>>()

export function isResourceNetworkFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return cssFailure.test(error.message) ||
    /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk [^ ]+ failed/i.test(error.message)
}

function cssUrl(value: string) {
  if (typeof document === 'undefined') return undefined
  try {
    const url = new URL(value, document.baseURI)
    if (url.origin === location.origin && url.pathname.endsWith('.css')) return url.href
  } catch { /* The error remains an ordinary failed import. */ }
}

function repairStylesheet(href: string): Promise<void> {
  const running = repairs.get(href)
  if (running) return running
  const old = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).find(link => link.href === href)
  // Chromium can expose an empty CSSStyleSheet even after an HTTP error.
  // Only a repair's own load event proves the replacement actually loaded.
  if (old && repairedLinks.has(old)) return Promise.resolve()
  const task = new Promise<void>((resolve, reject) => {
    const link = old ? old.cloneNode(false) as HTMLLinkElement : document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.crossOrigin = old?.crossOrigin ?? ''
    if (old?.nonce) link.nonce = old.nonce
    const finish = (success: boolean) => {
      clearTimeout(timer)
      link.removeEventListener('load', loaded)
      link.removeEventListener('error', failed)
      if (success) { repairedLinks.add(link); old?.remove(); resolve() }
      else { link.remove(); reject(new Error('Unable to preload CSS for ' + href)) }
    }
    const loaded = () => finish(true)
    const failed = () => finish(false)
    link.addEventListener('load', loaded, { once: true })
    link.addEventListener('error', failed, { once: true })
    const timer = setTimeout(failed, 8_000)
    if (old?.parentNode) old.parentNode.insertBefore(link, old.nextSibling)
    else document.head.appendChild(link)
  }).finally(() => repairs.delete(href))
  repairs.set(href, task)
  return task
}

function stylesheetLinks() {
  return typeof document === 'undefined' ? [] :
    Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][crossorigin]'))
}

async function loadOwnedStyles<T>(load: () => Promise<T>, failedStyles: Set<string>): Promise<T> {
  // Vite's preload helper synchronously inserts its own CSS links, waits for
  // every dependency to settle, then throws only the first failed CSS URL.
  // Attribute the other failures to these exact new nodes, not to an error
  // happening anywhere in the document during overlapping lazy imports.
  const before = new Set(stylesheetLinks())
  const pending = load()
  const owned = stylesheetLinks().filter(link => !before.has(link))
  const onError = (event: Event) => {
    const link = event.currentTarget as HTMLLinkElement
    const href = cssUrl(link.href)
    if (href) failedStyles.add(href)
  }
  owned.forEach(link => link.addEventListener('error', onError, { once: true }))
  try { return await pending }
  finally { owned.forEach(link => link.removeEventListener('error', onError)) }
}

async function recoverLoad<T>(load: () => Promise<T>): Promise<T> {
  const failedStyles = pendingCss.get(load) ?? new Set<string>()
  pendingCss.set(load, failedStyles)
  for (let attempt = 0; ; attempt++) {
    try {
      if (failedStyles.size) {
        const pending = Array.from(failedStyles)
        const results = await Promise.allSettled(pending.map(repairStylesheet))
        results.forEach((result, index) => { if (result.status === 'fulfilled') failedStyles.delete(pending[index]) })
        const failed = results.find(result => result.status === 'rejected')
        if (failed?.status === 'rejected') throw failed.reason
      }
      return await loadOwnedStyles(load, failedStyles)
    } catch (error) {
      if (!isResourceNetworkFailure(error)) throw error
      const css = error instanceof Error ? cssFailure.exec(error.message)?.[1] : undefined
      if (css) {
        const href = cssUrl(css)
        if (!href) throw error
        failedStyles.add(href)
      }
      if (attempt >= delays.length) throw error
      await new Promise<void>(resolve => setTimeout(resolve, delays[attempt]))
    }
  }
}

export function loadWithNetworkRetry<T>(load: () => Promise<T>): Promise<T> {
  // A prefetch and lazy render can request the same entry at once. Share its
  // in-flight recovery so Vite's seen-dependency cache cannot let the second
  // invocation bypass the first one's failed CSS.
  const active = loads.get(load)
  if (active) return active as Promise<T>
  const pending = recoverLoad(load).finally(() => loads.delete(load))
  loads.set(load, pending)
  return pending
}
