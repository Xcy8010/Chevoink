import { requestJson } from '@/app/api-client'
import { deviceRequestId } from '@/features/studio/agent/device-runtime-support'
import type { InkAction, InkCommand, InkInbox, InkReaction, InkReply, InkTag, InkView } from '../../../shared/contracts/ink-assistant'

export type InkIdentity = Omit<InkView, 'turns' | 'silence'> & Partial<Pick<InkView, 'silence'>>
type NoticeMode = 'off' | 'page' | 'push'
const base = '/api/ink-assistant'
function post<T>(path: string, payload: unknown) {
  return requestJson<T>(base + path, { method: 'POST', body: JSON.stringify(payload) })
}

export const inkApi = {
  identity: (signal?: AbortSignal) => requestJson<InkIdentity>(base + '/identity', { signal }),
  access: (signal?: AbortSignal) => requestJson<{ access: 'trial' | 'included' | 'unavailable' }>(base + '/access', { signal }),
  view: (signal?: AbortSignal, before?: string) => requestJson<InkView>(base + '/' +
    (before ? '?before=' + encodeURIComponent(before) : ''), { signal }),
  notices: (signal?: AbortSignal) => requestJson<{ mode: NoticeMode; publicKey: string | null; owner: string; binding: string }>(base + '/notices', { signal }),
  enroll: (binding: string, value: { mode: 'page' | 'off' } | { mode: 'push'; subscription: { endpoint: string; keys: { auth: string; p256dh: string } } }) =>
    post<{ ok: boolean }>('/notices', { ...value, binding }),
  nextNotice: (binding: string) => post<{ kind: 'agreed' | 'attention' | 'both' } | null>('/notices/next', { binding }),
  seen: (value: { epoch: number; through: number }) => post<InkInbox>('/seen', value),
  react: (input: InkReaction) => post<{ ok: boolean; tag?: InkTag }>('/reactions', input),
  execute: (command: InkCommand) => post<InkReply>('/commands', command),
  status: (id: string) => requestJson<InkReply>(base + '/status/' + encodeURIComponent(id)),
}

export function command(epoch: number, action: InkAction): InkCommand {
  return { epoch, action, id: deviceRequestId() }
}

export function assistantName(name?: string) {
  const value = name?.trim()
  return !value || value === '小墨' ? '你的小墨' : value
}

export function assistantRoute(path: string, search: string) {
  return /^\/studio(?:\/|$)/.test(path) && new URLSearchParams(search).get('assistant') === 'ink'
}

export type PetPreferences = { show: boolean; quiet: boolean; scope: 'all' | 'studio'; point?: [number, number] }
export function readPetPreferences(owner: string): PetPreferences {
  const fallback: PetPreferences = { show: true, quiet: false, scope: 'all' }
  try {
    const data = JSON.parse(localStorage.getItem('chevoink:ink:pet:' + owner) || 'null')
    if (!data) return fallback
    const point = data.point
    return {
      show: data.show !== false, quiet: data.quiet === true, scope: data.scope === 'studio' ? 'studio' : 'all',
      point: Array.isArray(point) && point.length === 2 && point.every(n => Number.isFinite(n) && n >= 0 && n <= 1)
        ? [point[0], point[1]] : undefined,
    }
  } catch { return fallback }
}
