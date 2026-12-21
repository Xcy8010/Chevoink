import { beforeEach, expect, it, vi } from 'vitest'
import { liveImportHandoff } from '../../src/features/studio/lib/import-handoff.js'
import { directNovelImport } from '../../api/lib/novel-import/direct-import.js'
import { createHash } from 'node:crypto'
import { WORKER_VERSION } from '../../workers/document-import/protocol.js'
import { adaptNativeNovelImportResult } from '../../api/lib/novel-import/native-parser.js'
import { parseNovelImportDocument, buildNovelImportReport } from '../../api/lib/novel-import/pipeline.js'
import { applySourceReview, applyStructureEdit, assertNovelImportPreviewComplete, refreshPreviewWarnings, reportHash } from '../../api/lib/novel-import/preview.js'
import { novelImportReviewSchema, novelImportStructureSchema, type NovelImportEvidencePreview } from '../../shared/contracts/novel-import-preview.js'
import { docx, paragraph, pdf, zipFiles } from './novel-import-parser.fixtures.js'

const mocks = vi.hoisted(() => ({ chat: vi.fn(), model: vi.fn(), verify: vi.fn(), commit: vi.fn(), find: vi.fn() }))
vi.mock('../../api/lib/ai-service.js', () => ({ chatWithTools: mocks.chat }))
vi.mock('../../api/lib/credits.js', () => ({ getModelTierRuntime: mocks.model }))
vi.mock('../../api/lib/novel-import-origin.js', () => ({ verifyNovelImportOrigin: mocks.verify }))
vi.mock('../../api/lib/prisma.js', () => ({ DataAccessError: class extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}, prisma: {
  novelImportJob: { findFirstOrThrow: async () => job, findUnique: async () => job },
  novelImportSuggestion: { update: async ({ data }: { data: object }) => ({ ...row, ...data }) },
} }))
vi.mock('../../api/lib/novel-import-service.js', () => ({
  assertNovelImportHuman: vi.fn(), novelImportCapabilities: () => ({ enabled: true }),
  novelImportTransaction: (work: (tx: unknown) => unknown) => work({
    novelImportJob: { findFirst: async () => job },
    novelImportSuggestion: { findFirst: mocks.find, count: async () => 0, create: async () => row },
  }),
  getNovelImportPreview: async () => preview,
  reviewNovelImportSources: async (_h: unknown, _id: string, value: unknown) =>
    preview = applySourceReview(preview, novelImportReviewSchema.parse(value)),
  editNovelImportStructure: async (_h: unknown, _id: string, value: unknown) =>
    preview = applyStructureEdit(preview, novelImportStructureSchema.parse(value)),
  commitDirectImport: mocks.commit,
}))
const human = { userId: 'u', novelId: 'n' } as Parameters<typeof directNovelImport>[0]
const input = { targetHash: 'a'.repeat(64), manifestHash: 'b'.repeat(64), sourceHash: 'c'.repeat(64) }
const job = { ...input, id: 'job', status: 'ready', expiresAt: new Date('2099-01-01'), agentRunId: '', agentToolCallId: '',
  modelSelection: { kind: 'custom', customModelId: 'composer', reasoningEffort: 'high' } }
const row = { id: 'claim', status: 'pending', createdAt: new Date() }
let preview: NovelImportEvidencePreview
const md = '# 第一卷 夜雨\n## 第一章 长街\n这是原文。\n【02】渡口\n后文。\n## 第三章 灯火\n第三章原文。'
const files: [string, Buffer, number][] = [
  ['book.md', Buffer.from(md), 3],
  ['book.txt', Buffer.from('第一卷 夜雨\n第一章 初见\n原文。\n第二章 雨停\n原文二。'), 2],
  ['converted.doc', docx(paragraph('第一章 初见', 'Heading1') + paragraph('转换后的原文。')), 1],
  ['book.docx', docx(paragraph('第一章 开始', 'Heading1') + paragraph('这是正文。')), 1],
  ['book.pdf', pdf(['Chapter 1 The night', 'Chapter 2 The river']), 2],
  ['book.zip', zipFiles({ '第一卷/第一章.md': '# 第一章\n开头。', '第二卷/第二章.txt': '第二章\n结尾。' }), 2],
  ['agent.md', Buffer.from(md), 3],
  ['人物卡.md', Buffer.from('# 人物卡：林舟\n渡口的船夫。'), 0],
  ['单章.txt', Buffer.from('第九章 归来\n雨停了。'), 1],
]
beforeEach(() => {
  vi.resetAllMocks()
  job.agentRunId = job.agentToolCallId = ''
  mocks.model.mockResolvedValue({ tier: 'custom', provider: 'openai', modelName: 'qwen3-local',
    baseUrl: 'http://127.0.0.1:18149/v1', reasoningEfforts: ['high', 'low'], contextWindowTokens: 8192 })
  mocks.chat.mockResolvedValue({ content: '{"chapters":[1]}', finishReason: 'stop' })
  mocks.commit.mockImplementation(async () => {
    assertNovelImportPreviewComplete(preview)
    expect(preview.warnings.filter(w => w.blocking)).toEqual([])
    return { jobId: 'job' }
  })
})
// Fixture starts at the isolated converter boundary. The DOCX bytes are
// parsed by the normal document parser, never by a model or an external app.
async function converted(filename: string, bytes: Buffer) {
  const source = { sourceId: 'sample', sourceHash: 'c'.repeat(64), format: 'doc' as const, filename }
  const { parsed } = await adaptNativeNovelImportResult({
    version: WORKER_VERSION, requestId: 'req1', sourceId: source.sourceId, sourceHash: source.sourceHash,
    format: 'doc', parserVersion: 'lo25.2-pymupdf1.25-tesseract5.5-prototype1', outcome: 'converted', error: null,
    warnings: ['DOC_CONVERSION_REQUIRES_DOCX_PARSER', 'DOC_FIDELITY_REVIEW_REQUIRED'], totalPages: null, pages: [], convertedArtifactId: 'converted1',
    coverage: { complete: false, processedPages: 0, counts: { native: 0, ocr: 0, needs_review: 0, failed: 0, verified_blank: 0 } },
    artifacts: [{ id: 'converted1', bytes, byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }],
  }, source)
  return { parsed, report: buildNovelImportReport(parsed, filename, source.sourceId, source.sourceHash) }
}
async function prepare(filename: string, bytes: Buffer) {
  const { parsed, report } = filename.endsWith('.doc') ? await converted(filename, bytes) : await parseNovelImportDocument(bytes, filename, { sourceId: 'sample' })
  input.sourceHash = report.sourceHash
  preview = refreshPreviewWarnings({ ...input, manifestRevision: 1, metadataSelection: {}, parserVersion: parsed.parserVersion,
    report, reportHash: reportHash(report), warnings: parsed.warnings,
    memories: parsed.memories?.map(card => ({ ...card, source: { memberPath: card.source } })),
    volumes: parsed.volumes.map(v => ({ ...v, chapters: v.chapters.map(c => ({ ...c, source: { memberPath: c.source } })) })),
  })
}
it('does not treat the footer on an image page as complete body text', async () => {
  await prepare('scan.pdf', pdf(['Chapter 1', 'Page two'], { imagePages:[1] }))
  await expect(directNovelImport(human, job.id, input)).rejects.toMatchObject({ code:'IMPORT_PDF_IMAGE_REVIEW' })
  expect(mocks.commit).not.toHaveBeenCalled()
  expect(mocks.chat).not.toHaveBeenCalled()
})
const allText = () => preview.volumes.flatMap(v => v.chapters.map(c => c.content)).join('')
it.each(files)('recognizes %s before committing exactly once', async (filename, bytes, count) => {
  await prepare(filename, bytes)
  const original = allText()
  if (filename === '人物卡.md') expect(preview.memories).toMatchObject([{ title: '林舟', content: '渡口的船夫。' }])
  if (filename === 'agent.md' || filename === '人物卡.md') {
    job.agentRunId = 'run'; job.agentToolCallId = 'call'
    mocks.model.mockResolvedValue({ ...(await mocks.model()), reasoningEfforts: ['none'], thinkingEnabled: true })
  }
  await directNovelImport(human, job.id, input)
  expect(mocks.model).toHaveBeenCalledWith('custom', 'u', 'composer')
  expect(mocks.chat).toHaveBeenCalledOnce()
  expect(mocks.chat.mock.calls[0][0]).toMatchObject({ model: 'qwen3-local', ...(job.agentRunId
    ? { reasoningEffort: 'none', thinkingEnabled: false } : { reasoningEffort: 'low' }) })
  expect(mocks.verify).toHaveBeenCalledTimes(job.agentRunId ? 1 : 0)
  expect(mocks.commit).toHaveBeenCalledOnce()
  expect(allText()).toBe(original)
  expect(preview.volumes.flatMap(v => v.chapters)).toHaveLength(count)
}, 30000)

it('does not charge or append after agent cancellation or a change of target', async () => {
  await prepare('book.md', Buffer.from(md))
  await expect(directNovelImport(human, job.id, { ...input, targetHash: 'd'.repeat(64) })).rejects.toThrow()
  job.agentRunId = 'run'; job.agentToolCallId = 'call'
  mocks.verify.mockRejectedValue(new Error('stopped'))
  await expect(directNovelImport(human, job.id, input)).rejects.toThrow('stopped')
  expect(mocks.chat).not.toHaveBeenCalled()
  expect(mocks.commit).not.toHaveBeenCalled()
})

it('only acts on a live import request for the attached file in this work and run', () => {
  const url = '/api/uploads/agent-attachments/sample.md'
  const event = { type: 'tool.call', toolName: 'novel_import', runId: 'r', callId: 'c', importWaiting: {
    url: '/studio/novel/n?importRunId=r&importCallId=c&importAttachmentUrl=' + encodeURIComponent(url),
    expiresAt: '2099-01-01T00:00:00Z',
  } } as Parameters<typeof liveImportHandoff>[1]
  const attempt = (text: string, file = url, novelId = 'n') => liveImportHandoff(novelId, event, [{
    id: 'm', runId: 'r', role: 'user', createdAt: new Date().toISOString(),
    parts: [{ type: 'text', text }, { type: 'attachment', kind: 'file', name: 'sample.md', url: file }],
  }])
  expect(attempt('把这个附件一键导入当前作品')).toEqual({ url, runId: 'r', callId: 'c' })
  for (const text of ['创建新作品并导入', '导入到另一本书', '先评估导入效果，等我确认再动手', '不要导入', '如何导入？', '帮我读一下原文', '导入前请先征得我的同意', '导入到《月光》那本书，当前这本不要动']) expect(attempt(text)).toBeNull()
  expect(attempt('导入', url, 'other')).toBeNull()
  expect(attempt('导入', url + '.txt')).toBeNull()
  const batch = (text:string) => liveImportHandoff('n',event,[{
    id:'m', runId:'r', role:'user', createdAt:new Date().toISOString(), parts:[
      { type:'text', text }, { type:'attachment', kind:'file', name:'sample.md', url },
      { type:'attachment', kind:'file', name:'other.zip', url: url+'.zip' },
    ],
  }])
  expect(batch('将两个附件都导入当前作品')).toMatchObject({url})
  expect(batch('只导入 ZIP，MD 留着参考')).toBeNull()
  event.importWaiting!.expiresAt = '2000-01-01T00:00:00Z'
  expect(attempt('导入')).toBeNull()
})
