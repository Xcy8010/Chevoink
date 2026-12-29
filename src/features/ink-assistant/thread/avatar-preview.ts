import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader } from '@/lib/auth-token'
import { isTransientReadError, readApiBlobResponse, readOwnerGuard } from '@/app/read-recovery'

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
  const currentOwner = readOwnerGuard()
  let url = ''
  let timer: number | undefined
  let deadline: number | undefined
  let loading = false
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
  function live() {
    if (controller.signal.aborted) return false
    if (currentOwner()) return true
    clear()
    slot.replaceChildren()
    return false
  }
  function watchExpiry(serverDate?: string | null) {
    const serverTime = Date.parse(serverDate ?? '')
    const now = Date.now()
    if (Number.isFinite(serverTime)) deadline = now + Math.min(lifetime, at + lifetime - serverTime)
    deadline ??= at + lifetime
    const remaining = deadline - now
    if (!(remaining > 0)) { expired(); return false }
    window.clearTimeout(timer)
    timer = window.setTimeout(expired, remaining)
    return true
  }
  function retryPreview() {
    if (!live() || !watchExpiry()) return
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.textContent = '重试'
    retry.onclick = () => { void show() }
    slot.replaceChildren('头像暂时没加载出来。 ', retry)
    end()
  }
  async function show() {
    if (!offerId.test(id) || path !== '/api/ink-assistant/avatar-previews/' + id) return expired()
    if (loading || !live()) return
    loading = true
    slot.textContent = '正在加载头像…'
    try {
      const { response, blob } = await readApiBlobResponse(buildApiUrl(path), {
        signal: controller.signal, credentials: 'include', headers: buildAuthHeader(), cache: 'no-store', redirect: 'error',
      })
      if (!live() || !watchExpiry(response.headers.get('date'))) return
      if (!response.ok) {
        if ([401, 403, 404, 410].includes(response.status)) return expired()
        return retryPreview()
      }
      if (blob?.type !== 'image/webp') return expired()
      const image = document.createElement('img')
      image.alt = '公开头像预览'
      image.src = url = URL.createObjectURL(blob)
      await image.decode()
      if (!live()) return
      slot.replaceChildren(image)
      confirm.disabled = false
      end()
    } catch (error) {
      if (!live()) return
      if (isTransientReadError(error)) retryPreview()
      else expired()
    } finally { loading = false }
  }
  void show()
  return () => { clear(); slot.remove() }
}
