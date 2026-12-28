import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader } from '@/lib/auth-token'

const offerId = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu
const lifetime = 300_000

// The confirm control lives only as long as the most recent offer. Fetching a
// private preview must never open the image viewer or run a confirmation.
export function avatarPreview(node: HTMLElement, options: HTMLElement, path: string, id: string, at: number, end: () => void) {
  const confirm = options.querySelector<HTMLButtonElement>('button')!
  const slot = document.createElement('div')
  slot.className = 'avatar-preview'
  slot.setAttribute('role', 'status')
  slot.textContent = '正在加载头像…'
  node.append(slot)
  confirm.disabled = true
  const controller = new AbortController()
  let url = ''
  let timer: number | undefined
  function clear() {
    controller.abort()
    window.clearTimeout(timer)
    confirm.disabled = true
    if (url) URL.revokeObjectURL(url)
    url = ''
  }
  function expired() {
    clear()
    slot.textContent = '头像预览已失效，请重新选择图片。'
    end()
  }
  async function show() {
    if (!offerId.test(id) || path !== '/api/ink-assistant/avatar-previews/' + id) return expired()
    try {
      const response = await fetch(buildApiUrl(path), {
        signal: controller.signal, credentials: 'include', headers: buildAuthHeader(), cache: 'no-store', redirect: 'error',
      })
      if (controller.signal.aborted) return
      const now = Date.parse(response.headers.get('date') ?? '') || Date.now()
      const remaining = Math.min(lifetime, at + lifetime - now)
      if (!response.ok || !(remaining > 0)) return expired()
      timer = window.setTimeout(expired, remaining)
      const blob = await response.blob()
      if (controller.signal.aborted) return
      if (blob.type !== 'image/webp') return expired()
      const image = document.createElement('img')
      image.alt = '公开头像预览'
      image.src = url = URL.createObjectURL(blob)
      await image.decode()
      if (controller.signal.aborted) return
      slot.replaceChildren(image)
      confirm.disabled = false
      end()
    } catch {
      if (!controller.signal.aborted) expired()
    }
  }
  void show()
  return () => { clear(); slot.remove() }
}
