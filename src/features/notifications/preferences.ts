export const notifications = {
  done: { name: '任务完成', label: '任务完成通知', hint: '设置任务完成后何时提醒你', tone: 'kouzhu' },
  approval: { name: '需要授权', label: '启用授权通知', hint: '当墨域写作助手需要你授权时提醒', tone: 'modi' },
  question: { name: '需要回答', label: '启用问题通知', hint: '当墨域写作助手需要你回答问题时提醒', tone: 'modi' },
  failed: { name: '任务异常中止', label: '启用异常中止通知', hint: '当任务因错误意外中止时提醒', tone: 'chenyan' },
  ink: { name: '小墨新消息', label: '启用小墨通知', hint: '当小墨向你发送新消息时提醒', tone: 'kouzhu' },
} as const
export type NoticeKind = keyof typeof notifications
export const kinds = Object.keys(notifications) as NoticeKind[]
export const tones = {
  modi: ['墨滴', '轻快的两声水滴'],
  kouzhu: ['叩竹', '轻敲后再回应'],
  chenyan: ['沉砚', '短促下行的低音'],
  ciling: ['瓷铃', '清亮的短铃声'],
  luoyin: ['落印', '清脆的落印声'],
  liuying: ['流萤', '跳跃的电子音'],
  boxian: ['拨弦', '柔和的弦音'],
  qingfeng: ['清风', '轻盈上扬的双音'],
  mute: ['静音', '仅保留视觉提示'],
} as const
export type Tone = keyof typeof tones
export const toneIds = Object.keys(tones) as Tone[]
export type Preferences = {
  mode: '默认' | '自定义' | '静音'
  alerts: Record<NoticeKind, boolean>
  sounds: Record<NoticeKind, Tone>
  volume: number
}

export function defaults(): Preferences {
  return {
    mode: '默认', volume: 78,
    alerts: { done: true, approval: true, question: true, failed: true, ink: true },
    sounds: Object.fromEntries(kinds.map(kind => [kind, notifications[kind].tone])) as Record<NoticeKind, Tone>,
  }
}

export function parseSettings(raw: string | null): Preferences {
  const next = defaults()
  if (!raw) return next
  try {
    const value = JSON.parse(raw)
    if (value?.mode === '自定义' || value?.mode === '静音') next.mode = value.mode
    if (Number.isFinite(value?.volume)) next.volume = Math.min(100, Math.max(0, Math.round(value.volume)))
    for (const kind of kinds) {
      if (typeof value?.alerts?.[kind] === 'boolean') next.alerts[kind] = value.alerts[kind]
      if (next.mode !== '默认' && toneIds.includes(value?.sounds?.[kind])) next.sounds[kind] = value.sounds[kind]
    }
  } catch { return defaults() }
  return next
}

export const settingsKey = (owner: string) => 'chevoink:studio:notifications:v1:' + owner
const fallback = new Map<string, Preferences>()
export function readSettings(owner: string) {
  if (fallback.has(owner)) return fallback.get(owner)!
  try { return parseSettings(localStorage.getItem(settingsKey(owner))) } catch { return defaults() }
}
export function saveSettings(owner: string, value: Preferences) {
  try {
    localStorage.setItem(settingsKey(owner), JSON.stringify(value))
    fallback.delete(owner)
  } catch { fallback.set(owner, value) }
}
export function audible(settings: Preferences, kind: NoticeKind) {
  return settings.alerts[kind] && settings.mode !== '静音' && settings.volume > 0 && settings.sounds[kind] !== 'mute'
}
