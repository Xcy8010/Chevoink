import { type fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'

// A second synthetic provider response. Its test author specifies the
// decisions explicitly. No proposal, journal or existing tool output is read.
export function directReview(f: ReturnType<typeof fixture>, ...decisions: {
  name: string; args: object; basis?: import('../../api/lib/ink-assistant/direct-review.js').TimingEvidence
}[]) {
  f.review.mockImplementationOnce(async () => {
    const source = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
    const operations = decisions.map(d => ({ ...d, source, speech: 'decision', effective: 'now', authority: 'speaker' }))
    return { ...receipt(''), calls: [nativeCall('report_identity_requests', { changes: [], operations })] }
  })
}
