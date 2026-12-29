import { type fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'

// Independent synthetic reviewer, deliberately given no tool proposal or
// notebook. Tests must specify each decision separately from the main model.
export function memoryReview(f: ReturnType<typeof fixture>, ...decisions: {
  target: 'memory_consent' | 'memory_erasure' | 'memory_forget' | 'memory_save' | 'memory_correct' | 'user_address'
  subject: 'author_private' | 'fiction' | 'companion'
  value: string
  label?: string
  book?: string
}[]) {
  f.review.mockImplementationOnce(async () => {
    const source = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
    const changes = decisions.map(d => ({ ...d, source, speech: 'decision', effective: 'now', authority: 'speaker' }))
    return { ...receipt(''), calls: [nativeCall('report_identity_requests', { changes })] }
  })
}

export const closeMemory = { target: 'memory_consent', subject: 'companion', value: 'disable' } as const
export const erasePrevious = { target: 'memory_erasure', subject: 'companion', value: 'previous' } as const
export const eraseItem = (subject: 'author_private' | 'fiction', value: string, book?: string) =>
  ({ target: 'memory_forget', subject, value, book } as const)
export const personalNote = (label: string, value: string, target: 'memory_save' | 'memory_correct' = 'memory_save') =>
  ({ target, subject: 'author_private', label, value } as const)
export const workNote = (label: string, value: string, book?: string, target: 'memory_save' | 'memory_correct' = 'memory_save') =>
  ({ target, subject: 'fiction', label, value, book } as const)
