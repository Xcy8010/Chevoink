import { deviceGrantLifetime, type DevicePlan } from '../../shared/ink-device-plan.js'
import type { InkReply } from '../../shared/contracts/ink-assistant.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import type { fixture } from './ink-assistant.fixture.js'

export function approval(request: string, epoch: number, plan: DevicePlan): InkReply {
  const issuedAt = Date.now()
  return { text: '', deviceReady: true, devicePlan: { request, epoch, ticket: crypto.randomUUID(), plan,
    issuedAt, deadline: issuedAt + deviceGrantLifetime } }
}

type Fixture = ReturnType<typeof fixture>
export function nominate(f: Fixture, plan: DevicePlan) {
  queueTools(f, [[discover('device_settings_apply')], [nativeCall('device_settings_apply', plan)]])
}
export const due = { due: '2026-12-19T08:00:00+08:00', zone: 'Asia/Shanghai' }
export function askSubject(f: Fixture) {
  queueTools(f, [[discover('reminder_question')], [nativeCall('reminder_question', due)]], '到时要提醒你做什么？')
}
export function respondSubject(f: Fixture, text: string, book?: string) {
  queueTools(f, [[discover('reminder_create')], [nativeCall('reminder_create', { ...due, text, book })]], '我会按约定提醒你。')
}
