import type { InkSilence } from './contracts/ink-assistant.js'

export function quietNow(silence: InkSilence, now: number, device: boolean, once?: { start: number; end: number }) {
  if (device || once && once.start <= now && now < once.end) return true
  if (!silence) return false
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: silence.zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(now))
  const read = (key: string) => Number(parts.find(p => p.type === key)?.value)
  const minutes = read('hour') * 60 + read('minute')
  const { start, end } = silence
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end
}
