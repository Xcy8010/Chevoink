import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { renderQualityReportFindings } from '../../api/lib/agent/tools/humanity-quality-tools.js'
import type { getQualityReport } from '../../api/lib/agent/humanity-quality.js'

const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const quote = 'He did not give the warning.'
function report() {
  return { id: 'report', chapterId: 'chapter', chapterRevision: 4, status: 'needs_repair', repairRound: 0,
    chapter: { revision: 4, content: quote + ' She left.' },
    deterministicMetrics: { independentCheck: 'complete', contentHash: sha(quote + ' She left.') },
    findings: [{ id: 'finding', signal: 'explanation_echo', severity: 'warning', disposition: 'pending', authorFeedback: null,
      startOffset: 0, endOffset: quote.length, evidenceHash: sha(quote), evidenceExcerpt: quote,
      explanation: 'He repeated the warning.', suggestion: 'Remove the warning.' }] } as unknown as Awaited<ReturnType<typeof getQualityReport>>
}
const payload = (text: string) => JSON.parse(text.slice(text.indexOf('\n') + 1))
describe('model-facing immutable quality judgments', () => {
  it('exposes an incorrect explanation alongside its precise valid quote without changing either', () => {
    const source = report(), before = structuredClone(source)
    const output = payload(renderQualityReportFindings(source))
    expect(output.findings[0]).toMatchObject({ source: 'quality', reportId: 'report', findingId: 'finding', start: 0,
      end: quote.length, evidence: quote, evidenceHash: sha(quote), explanation: 'He repeated the warning.', currentEvidence: true,
      sourceRevision: 4, before: '', after: ' She left.', disposition: 'pending' })
    expect(source).toEqual(before)
  })
  it('shares overlapping context once without losing evidence or the independent priority', () => {
    const r = report()
    const content = quote + '门口的风很凉。'.repeat(30) + '两百整。'
    const end = content.length, start = end - 4
    r.chapter.content = content
    r.deterministicMetrics = { independentCheck: 'complete', contentHash: sha(content), reviewPriority: { signal: 'causal_gap', start, end } }
    r.findings.push({ ...r.findings[0], id: 'second', signal: 'causal_gap', startOffset: start, endOffset: end,
      evidenceExcerpt: '两百整。', evidenceHash: sha('两百整。') })
    const out = payload(renderQualityReportFindings(r))
    expect(out.原文对照).toEqual([{ start: 0, end, text: content }])
    expect(out.首要复核).toBe('second')
    expect(out.findings[0]).toMatchObject({ findingId: 'second', start, end, currentEvidence: true, evidence: '两百整。' })
    expect(out.findings[1].findingId).toBe('finding')
    expect(r.findings[0].id).toBe('finding')
    expect(out.findings[0]).not.toHaveProperty('after')
    r.chapter.revision++
    const stale = payload(renderQualityReportFindings(r))
    expect(stale.原文对照).toBeUndefined()
    expect(stale.首要复核).toBeUndefined()
    expect(stale.findings[0].findingId).toBe('finding')
  })
  it('labels repaired source offsets honestly and does not borrow current surroundings for old evidence', () => {
    const source = report()
    source.chapterRevision = 5; source.chapter.revision = 5; source.status = 'repaired'
    source.deterministicMetrics = { ...source.deterministicMetrics as object, sourceRevision: 4 }
    const finding = payload(renderQualityReportFindings(source)).findings[0]
    expect(finding).toMatchObject({ sourceRevision: 4, evidence: quote, currentEvidence: false })
    expect(finding).not.toHaveProperty('before')
    expect(finding).not.toHaveProperty('after')
  })
})
