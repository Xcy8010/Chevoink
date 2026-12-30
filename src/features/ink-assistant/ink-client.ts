import { requestJson } from '@/app/api-client'
import type { DeviceDecision, DeviceResolution } from '../../../shared/ink-device-plan'
import type { InkApplied, InkReceived } from '../../../shared/contracts/ink-assistant'
import { deviceRequestId } from '@/features/studio/agent/device-runtime-support'
import type { InkAction, InkCommand, InkHistoryCheck, InkHistoryDelta, InkInbox, InkMemories, InkReaction, InkReply, InkTag, InkView } from '../../../shared/contracts/ink-assistant'

export type InkIdentity = Omit<InkView, 'turns' | 'silence'> & Partial<Pick<InkView, 'silence'>> & {
  serverNow?: string
  lastDelivery?: { sequence: number; at: string; kind: 'ack' | 'message' | 'reminder' | 'result' | 'attention'; body?: string }
}
type NoticeMode = 'off' | 'page' | 'push'
export type InkNoticeSetting = { mode: NoticeMode; publicKey: string | null; owner: string; binding: string }
export type InkNotice = { kind: 'agreed' | 'attention' | 'both' | 'result'; result?: true }
const base = '/api/ink-assistant'
const controls = { 'X-Ink-Controls': '2' }
const deviceControls = { ...controls, 'X-Ink-Device': '1' }
function post<T>(path: string, payload: unknown) {
  return requestJson<T>(base + path, { method: 'POST', body: JSON.stringify(payload),
    ...((path === '/commands' || path === '/device') ? { headers: deviceControls } : path === '/retry' && { headers: controls }) })
}

export const inkApi = {
  receipt: (value: InkApplied | InkReceived) => post<{ ok: boolean }>('/receipt', value),
  retryOne: (epoch: number, request: string, attempt: string) => post<InkReply>('/retry', { epoch, request, attempt }),
  identity: (signal?: AbortSignal) => requestJson<InkIdentity>(base + '/identity', { signal }),
  access: (signal?: AbortSignal) => requestJson<{ access: 'trial' | 'included' | 'unavailable' }>(base + '/access', { signal }),
  view: (signal?: AbortSignal, before?: string) => requestJson<InkView>(base + '/' +
    (before ? '?before=' + encodeURIComponent(before) : ''), { signal, headers: deviceControls }),
  memories: (signal?: AbortSignal, before?: string) => requestJson<InkMemories>(base + '/memories' +
    (before ? '?before=' + encodeURIComponent(before) : ''), { signal, cache: 'no-store' }),
  notices: (signal?: AbortSignal) => requestJson<InkNoticeSetting>(base + '/notices', { signal }),
  enroll: (binding: string, value: { mode: 'page' | 'off' } | { mode: 'push'; subscription: { endpoint: string; keys: { auth: string; p256dh: string } } }) =>
    post<{ ok: boolean }>('/notices', { ...value, binding }),
  nextNotice: (binding: string) => post<InkNotice | null>('/notices/next?results=1', { binding }),
  seen: (value: { epoch: number; through: number }) => post<InkInbox>('/seen', value),
  react: (input: InkReaction) => post<{ ok: boolean; tag?: InkTag; review?: boolean }>('/reactions', input),
  review: (input: InkReaction) => post<{ ok: boolean }>('/reactions/review', input),
  checkHistory: (input: InkHistoryCheck, signal?: AbortSignal) =>
    requestJson<InkHistoryDelta>(base + '/history/check', { method: 'POST', body: JSON.stringify(input), signal, headers: controls, cache: 'no-store' }),
  execute: (command: InkCommand) => post<InkReply>('/commands', command),
  device: (decision: DeviceDecision) => post<DeviceResolution>('/device', decision),
  status: (id: string, epoch?: number) => requestJson<InkReply>(base + '/status/' + encodeURIComponent(id) +
    (epoch === undefined ? '' : '?epoch=' + epoch), { headers: controls, cache: 'no-store' }, { retryRead: false }),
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
