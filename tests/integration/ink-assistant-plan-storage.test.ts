import { describe, expect, it } from 'vitest'
import { listNovelPlanArtifacts, updateNovelPlanArtifact, type NovelPlanArtifact } from '../../api/lib/agent/plan-artifacts.js'
import { inJournal } from '../../api/lib/ink-assistant/read-scope.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { prisma } from '../../api/lib/prisma.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'

const studio = studioBridge(prisma)
const outline = { planKind: 'outline', title: '全书大纲', content: '# 起点\n港口收到旧电文。', expectedBookTitle: '雾港来信' } as const
const revision = (item: NovelPlanArtifact) => ({ planId: item.id, expectedPlanHash: item.planHash, expectedUpdatedAt: item.updatedAt })
const detail = (parent: NovelPlanArtifact, order = 3) => ({
  planKind: 'detail' as const, title: `第${order}章细纲`, content: '拆读电文，发现日期有误。',
  target: { kind: 'future' as const, targetOrderIndex: order }, parentPlanId: parent.id, expectedParentPlanHash: parent.planHash,
})

describe.runIf(available)('小墨直接读写作品计划', () => {
  it('uses the manual plan folder, serializes concurrent creation and never queues a task', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner)
    const save = () => studio.savePlan!(owner, novelId, outline)
    const [parent, replay] = await Promise.all([save(), save()])
    expect(parent).toEqual(replay)
    const future = await studio.savePlan!(owner, novelId, detail(parent))
    const existing = await studio.savePlan!(owner, novelId, detail(parent, 1))
    expect(future).toMatchObject({ target: detail(parent).target,
      parentPlanId: parent.id, parentPlanHash: parent.planHash, reviewState: 'current', runId: parent.runId })
    expect(existing.target).toEqual({ kind: 'chapter', chapterId: first.id })
    expect(await studio.readPlans!(owner, novelId)).toEqual(expect.arrayContaining([parent, future, { ...existing, chapterOrderIndex: 1 }]))
    for (const order of [1, 3]) {
      await expect(studio.savePlan!(owner, novelId, { ...detail(parent, order), title: '异名细纲' }))
        .rejects.toMatchObject({ code: 'PLAN_REVISION_CONFLICT' })
    }
    expect((await listNovelPlanArtifacts(owner, novelId)).items).toEqual(expect.arrayContaining([parent, future, existing]))
    const runs = await prisma.agentRun.findMany({ where: { userId: owner }, include: { session: true } })
    expect(runs).toMatchObject([{ id: parent.runId, status: 'completed', inputSummary: '作者手工新建计划', session: { lastRunAt: null } }])
    expect(await prisma.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
    expect(await prisma.aiUsageLog.count({ where: { userId: owner } })).toBe(0)
  }), 30_000)

  it('shares the journal transaction, including rollback of the storage carrier', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    await expect(prisma.$transaction(tx => inJournal(prisma, tx, async () => {
      const saved = await studio.savePlan!(owner, novelId, outline)
      expect(await studio.readPlans!(owner, novelId)).toEqual([saved])
      throw Error('rollback receipt')
    }))).rejects.toThrow('rollback receipt')
    expect(await prisma.agentSession.count({ where: { userId: owner } })).toBe(0)
    expect(await studio.readPlans!(owner, novelId)).toEqual([])
  }))

  it('can commit a refusal without retaining an empty carrier or exposing an archived plan', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const parent = await studio.savePlan!(owner, novelId, outline)
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: parent.runId } })
    await prisma.agentSession.update({ where: { id: run.sessionId }, data: { status: 'archived' } })
    await prisma.$transaction(tx => inJournal(prisma, tx, async () => {
      expect(await studio.readPlans!(owner, novelId)).toEqual([])
      await expect(studio.savePlan!(owner, novelId, detail(parent))).rejects.toMatchObject({ code: 'PLAN_PARENT_INVALID' })
      await expect(studio.savePlan!(owner, novelId, outline)).rejects.toMatchObject({ code: 'PLAN_REVISION_CONFLICT' })
      expect(await tx.agentRun.count({ where: { userId: owner } })).toBe(1)
    }))
    expect(await prisma.agentSession.count({ where: { userId: owner } })).toBe(1)
    expect(await prisma.agentArtifact.count({ where: { run: { userId: owner } } })).toBe(1)
  }))

  it('checks both observed versions and does not replace a plan by title or redirect a detail', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const parent = await studio.savePlan!(owner, novelId, outline)
    const child = await studio.savePlan!(owner, novelId, detail(parent))
    const changed = { ...outline, content: '电文来自未来。' }
    for (const draft of [changed, { ...changed, planId: parent.id }, { ...changed, ...revision(parent), expectedPlanHash: '0'.repeat(64) },
      { ...changed, ...revision(parent), expectedUpdatedAt: new Date(0).toISOString() }]) {
      await expect(studio.savePlan!(owner, novelId, draft)).rejects.toMatchObject({ code: 'PLAN_REVISION_CONFLICT' })
    }
    await expect(studio.savePlan!(owner, novelId, { ...detail(parent, 4), title: child.title, ...revision(child) }))
      .rejects.toMatchObject({ code: 'PLAN_TARGET_CONFLICT' })
    const saves = await Promise.allSettled(['甲', '乙'].map(content =>
      studio.savePlan!(owner, novelId, { ...changed, ...revision(parent), content })))
    expect(saves.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(saves).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'PLAN_REVISION_CONFLICT' }) }))
    await expect(studio.savePlan!(owner, novelId, detail(parent, 4))).rejects.toMatchObject({ code: 'PLAN_PARENT_STALE' })
    await expect(studio.savePlan!(owner, novelId, { ...detail(parent), ...revision(child) })).rejects.toMatchObject({ code: 'PLAN_PARENT_STALE' })
    const items = await studio.readPlans!(owner, novelId)
    expect(items).toHaveLength(2)
    expect(items).toContainEqual({ ...child, reviewState: 'stale' })
    const current = items.find(item => item.id === parent.id)!
    const rewritten = await studio.savePlan!(owner, novelId, {
      ...detail(current), ...revision(child), content: `核对新大纲的线索：${current.content}`,
    })
    expect(rewritten).toMatchObject({ id: child.id, parentPlanHash: current.planHash, reviewState: 'current' })
    expect(await studio.readPlans!(owner, novelId)).toContainEqual(rewritten)
    await updateNovelPlanArtifact(owner, parent.id, { saved: false })
    await expect(studio.savePlan!(owner, novelId, detail(parent, 4))).rejects.toMatchObject({ code: 'PLAN_PARENT_INVALID' })
  }), 30_000)

  it('rechecks the selected book, session, account and policy before saving or reading', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const other = await manuscript(owner)
    const session = await prisma.agentSession.create({ data: { userId: owner, novelId, title: '选中窗口', sandboxMode: 'read_only' } })
    const save = () => studio.savePlan!(owner, novelId, outline, session.id)
    await expect(save()).rejects.toMatchObject({ code: 'PLAN_ACCESS_DENIED' })
    await expect(studio.readPlans!(owner, other.novelId, session.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await prisma.agentSession.update({ where: { id: session.id }, data: { sandboxMode: 'workspace', toolPolicy: { contentWrite: 'ask' } } })
    await expect(save()).rejects.toMatchObject({ code: 'PLAN_APPROVAL_REQUIRED' })
    await prisma.agentSession.update({ where: { id: session.id }, data: { toolPolicy: { contentWrite: 'allow' } } })
    await expect(studio.savePlan!(owner, novelId, { ...outline, expectedBookTitle: '另一部' })).rejects.toMatchObject({ code: 'PLAN_REVISION_CONFLICT' })
    const parent = await save()
    await expect(studio.savePlan!(owner, other.novelId, detail(parent))).rejects.toMatchObject({ code: 'PLAN_PARENT_INVALID' })
    await expect(studio.savePlan!(owner, other.novelId, { ...outline, ...revision(parent) })).rejects.toMatchObject({ code: 'PLAN_REVISION_CONFLICT' })
    await expect(studio.savePlan!(owner, novelId, { ...detail(parent), target: { kind: 'chapter', chapterId: other.first.id } }))
      .rejects.toMatchObject({ code: 'PLAN_TARGET_INVALID' })
    await prisma.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'plan_save', permission: 'deny' }] } })
    await expect(save()).rejects.toMatchObject({ code: 'PLAN_ACCESS_DENIED' })
    expect(await studio.readPlans!(owner, novelId, session.id)).toEqual([parent])
    await prisma.agentPersonalization.update({ where: { userId: owner }, data: { toolRules: [{ toolName: 'plan_read', permission: 'ask' }] } })
    await expect(studio.readPlans!(owner, novelId)).rejects.toMatchObject({ code: 'PLAN_APPROVAL_REQUIRED' })
    await expect(save()).rejects.toMatchObject({ code: 'PLAN_APPROVAL_REQUIRED' })
    expect(await prisma.agentArtifact.count({ where: { run: { userId: owner } } })).toBe(1)
  }), 30_000)
})
