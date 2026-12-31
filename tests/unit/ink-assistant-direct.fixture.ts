import { type fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'

// A second synthetic provider response. Its test author specifies the
// decisions explicitly. No proposal, journal or existing tool output is read.
export function directReview(f: ReturnType<typeof fixture>, ...decisions: {
  name: string; args: object; basis?: import('../../api/lib/ink-assistant/direct-review.js').TimingEvidence
}[]) {
  // Existing fixtures still nominate some owner-bound operations; these now
  // execute without a reviewer. Never leave an unconsumed mock that contaminates
  // a subsequent operation that genuinely requires independent review.
  const autonomouslyBound = new Set(['device_settings_cancel', 'book_watch', 'book_attention_set',
    'studio_task_manage', 'ink_pending_cancel', 'image_stop', 'community_send_cancel',
    'reminder_reschedule', 'agreement_cancel'])
  const independent = decisions.filter(d => !autonomouslyBound.has(d.name) || d.name === 'book_watch' && 'milestone' in d.args)
  if (decisions.length && !independent.length) return
  f.review.mockImplementationOnce(async () => {
    const source = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
    const operations = independent.map(d => ({ ...d, source, speech: 'decision', effective: 'now', authority: 'speaker' }))
    return { ...receipt(''), calls: [nativeCall('report_identity_requests', { changes: [], operations })] }
  })
}
