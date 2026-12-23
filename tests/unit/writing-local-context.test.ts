import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../api/lib/prisma.js', () => ({ prisma: { agentArtifact: { findMany: vi.fn() }, chapter: { findFirst: vi.fn() } } }))
import { prisma } from '../../api/lib/prisma.js'
import { novelPlanHash } from '../../api/lib/agent/novel-plan-contract.js'
import { namedDraftSources, readWritingLocalContext } from '../../api/lib/agent/writing-local-context.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'

function spec(chapterId: string | null = 'target') {
  const value = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'editor', prompt: '修改全书第四章' })
  value.scope.capabilityCatalog = { version: 1, requestHash: 'a'.repeat(64), kind: 'writing', names: ['chapter_read'] }
  value.scope.writing = { version: 1, kind: 'bounded', targets: [{ chapterId, orderIndex: 4 }], titleAndBodyOnly: false, repairAuthorized: true }
  return value
}
afterEach(() => vi.resetAllMocks())
describe('bounded writing reading aid', () => {
  it('uses the frozen target and nearest preceding global chapter, never the editor or latest bridge', async () => {
    const value = spec()
    value.scope.capabilityCatalog!.kind = 'full'
    const content = '开场'.padEnd(1000, '首') + '中段'.padEnd(1000, '中') + '收束'.padEnd(2000, '尾')
    vi.mocked(prisma.chapter.findFirst).mockResolvedValueOnce({ id: 'target', title: '目标', orderIndex: 4, revision: 8, content } as never)
      .mockResolvedValueOnce({ id: 'previous', title: '前章', orderIndex: 3, revision: 2, content: '前文'.repeat(1500) } as never)
    const text = await readWritingLocalContext('owner', 'novel', value)
    expect(prisma.chapter.findFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: expect.objectContaining({ authorId: 'owner', novelId: 'novel', id: 'target', orderIndex: 4 }) }))
    expect(prisma.chapter.findFirst).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: expect.objectContaining({ authorId: 'owner', novelId: 'novel', orderIndex: { lt: 4 } }), orderBy: { orderIndex: 'desc' } }))
    expect(text).toContain('chapterId=target，revision=8')
    expect(text).toContain('[0,1000)/全文4000')
    expect(text).toContain('[2000,4000)/全文4000')
    expect(text).toContain(content.slice(0, 1000))
    expect(text).toContain(content.slice(2000))
    expect(text).not.toContain('中段')
    expect(text).toContain('[1000,3000)/全文3000')
    expect(text).toContain('仅为局部原文')
    expect(text).toContain('不是写入基线或复核通过证明')
    expect(text).not.toContain('chapterId=editor')
  })
  it('includes a target within the character budget in one piece', async () => {
    const content = '短章'.repeat(1500)
    vi.mocked(prisma.chapter.findFirst).mockResolvedValueOnce({ id: 'target', title: '目标', orderIndex: 4, revision: 1, content } as never)
      .mockResolvedValueOnce(null)

    const text = await readWritingLocalContext('owner', 'novel', spec())

    expect(text).toContain('[0,3000)/全文3000；本段覆盖全文')
    expect(text?.split('<source_text>')).toHaveLength(2)
    expect(text).toContain(content)
  })
  it('does not replace a missing target with the editor or fabricate a new chapter baseline', async () => {
    vi.mocked(prisma.chapter.findFirst).mockResolvedValue(null)
    expect(await readWritingLocalContext('owner', 'novel', spec())).toContain('冻结目标当前不可核实')
    vi.clearAllMocks()
    expect(await readWritingLocalContext('owner', 'novel', spec(null))).toContain('尚无冻结 chapterId')
    expect(prisma.chapter.findFirst).toHaveBeenCalledTimes(1)
  })
  it('never treats the first of multiple targets as all chapters', async () => {
    const value = spec()
    value.scope.writing!.targets.push({ chapterId: 'next', orderIndex: 5 })
    expect(await readWritingLocalContext('owner', 'novel', value)).toContain('逐章按本任务实际编译进度')
    expect(prisma.chapter.findFirst).not.toHaveBeenCalled()
  })
  it.each(['legacy', 'local', 'selection', 'native selection', 'research', 'unbound', 'review'] as const)('does not inject whole-chapter text into %s', async kind => {
    const value = spec()
    if (kind === 'legacy') delete value.scope.capabilityCatalog
    if (kind === 'local') value.scope.localEditBoundary = { version: 1, kind: 'bounded', regions: [] }
    if (kind === 'selection') value.scope.selection = { chapterId: 'target', start: 0, end: 2 }
    if (kind === 'native selection') value.scope.selectionBoundary = { version: 1, chapterId: 'target', revision: 1,
      contentHash: 'a'.repeat(64), start: 0, end: 2, prefix: '', suffix: '' }
    if (kind === 'research') value.scope.capabilityCatalog!.kind = 'research'
    if (kind === 'unbound') delete value.scope.writing
    if (kind === 'review') value.intent = 'review'
    expect(await readWritingLocalContext('owner', 'novel', value)).toBeNull()
    expect(prisma.chapter.findFirst).not.toHaveBeenCalled()
  })
})

describe('explicit detail-plan reading aid', () => {
  const parent = { id: 'parent', title: '卷纲', content: '大纲', metadata: { savedAsPlan: true, planKind: 'outline' } }
  const plan = { id: 'plan', title: '细纲', content: '下一幕原文', metadata: { savedAsPlan: true, planKind: 'detail',
    parentPlanId: parent.id, parentPlanHash: novelPlanHash(parent), target: { kind: 'future', targetOrderIndex: 27 } } }
  const read = (budget = 8000, tools = ['chapter_read', 'plan_read']) => namedDraftSources('owner', 'book', '细纲', tools, budget)
  it('prefetches exact current source and only the adjacent tail within scope and budget', async () => {
    vi.mocked(prisma.agentArtifact.findMany).mockResolvedValueOnce([plan] as never).mockResolvedValueOnce([parent] as never)
    vi.mocked(prisma.chapter.findFirst).mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'previous', title: '前章', orderIndex: 26, revision: 2, content: '旧起点' + '字'.repeat(3000) + '尾声',
    } as never)
    const result = await read()
    expect(result).toHaveLength(2)
    expect(result[0].content).toContain(plan.content)
    expect(result[1].content).toContain('尾声')
    expect(result[1].content).not.toContain('旧起点')
    expect(prisma.agentArtifact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ title: '细纲', run: { userId: 'owner', novelId: 'book' } }), take: 2 }))
    expect(prisma.chapter.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ authorId: 'owner', novelId: 'book', orderIndex: 26 }) }))
  })
  it('skips unapproved, ambiguous, stale and oversized sources', async () => {
    expect(await read(900, ['chapter_read'])).toEqual([])
    expect(prisma.agentArtifact.findMany).not.toHaveBeenCalled()
    vi.mocked(prisma.chapter.findFirst).mockResolvedValue(null)
    vi.mocked(prisma.agentArtifact.findMany).mockResolvedValueOnce([plan, plan] as never)
      .mockResolvedValueOnce([plan] as never).mockResolvedValueOnce([{ ...parent, content: '变更' }] as never)
      .mockResolvedValueOnce([plan] as never).mockResolvedValueOnce([parent] as never)
    expect(await read()).toEqual([])
    expect(await read()).toEqual([])
    expect(await read(1)).toEqual([])
  })
})
