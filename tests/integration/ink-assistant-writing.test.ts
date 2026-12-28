import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { novelPlanHash } from '../../api/lib/agent/novel-plan-contract.js'
import { initializeDraft } from '../../api/lib/ink-assistant/writing-admission.js'
import { BOOTSTRAP_NOVEL_SUMMARY } from '../../shared/contracts/novel-publish.js'
import { admit, available, nextOrder, startWriting, withWriter } from '../support/ink-assistant-writing.js'

const title = '潮汐收发室'
const summary = '一位值夜的报务员每天都能收到明天的潮位表。'
const skill = {
  name: '潮声短对白',
  instructions: '适用场景\n写正文、报务员对话\n写作要求\n先给一个可听见的动作，再用一句简短的问话推动冲突。\n自检\n对话前必须先有声音，避免额外解释情绪。',
}

describe.runIf(available)('小墨向写作 Agent 交办后的实际工具效果', () => {
  it('admits a single private first book, installs a confirmed skill, then plans, writes and verifies the saved revision', () => withWriter(async owner => {
    expect(await prisma.novel.count({ where: { authorId: owner } })).toBe(0)
    const request = initializeDraft('请新建一部科幻小说《' + title + '》，保存书名、简介和标签。' + summary
      + '请为本作品安装并启用潮声短对白写作技能，然后写大纲、细纲和第一章正文，对话前先写声音。', '小墨')
    const novelId = request.target.novelId
    const requestId = randomUUID()
    // Wait for both transactions before assertions or cleanup even on failure.
    const copies = await Promise.allSettled([admit(owner, request, requestId), admit(owner, request, requestId)])
    for (const copy of copies) {
      if (copy.status === 'rejected') throw copy.reason
      expect(copy.value).toBe('queued')
    }
    expect(await prisma.user.findUniqueOrThrow({ where: { id: owner } })).toMatchObject({ novelCount: 1 })
    expect(await prisma.novel.findMany({ where: { authorId: owner } })).toMatchObject([{
      id: novelId, title: '未命名作品', visibility: 'private', status: 'draft', summary: BOOTSTRAP_NOVEL_SUMMARY, chapterCount: 0,
    }])
    expect(await prisma.agentSession.count({ where: { userId: owner } })).toBe(1)
    expect(await prisma.agentQueuedRequest.count({ where: { userId: owner } })).toBe(1)
    expect(await prisma.volume.count({ where: { novelId } })).toBe(1)

    const setup = await startWriting(owner, request)
    await setup.call('novel_create', { title, summary, tags: ['科幻'] })
    expect(await prisma.novel.findFirstOrThrow({ where: { id: novelId, authorId: owner } }))
      .toMatchObject({ title, displayTitle: title, summary, tagNames: ['科幻'], visibility: 'private' })
    expect(await admit(owner, initializeDraft(request.prompt, request.sender))).toBe('uncreated')
    expect(await prisma.novel.count({ where: { authorId: owner } })).toBe(1)
    expect(await prisma.agentSession.count({ where: { userId: owner } })).toBe(1)

    const decide = await setup.approval('skill_install_writing', skill)
    expect(await prisma.agentSkillDefinition.count({ where: { ownerUserId: owner } })).toBe(0)
    await decide(true)
    const installed = await prisma.agentSkillDefinition.findFirstOrThrow({ where: { name: skill.name, ownerUserId: owner } })
    expect(installed.status).toBe('active')
    expect(await prisma.agentSkillEval.count({ where: { skillId: installed.id, passed: true } })).toBe(2)
    expect(await prisma.agentSkillInstallation.findFirstOrThrow({ where: { userId: owner, skillId: installed.id, scopeId: novelId } }))
      .toMatchObject({ enabled: true, lockedVersion: installed.defaultVersion })
    // No new native calls, effects or silent skill re-pinning in the old run.
    expect(await setup.step()).toMatchObject({ kind: 'idle' })
    expect((await setup.call('skill_catalog')).output).not.toContain(installed.id)
    await pauseDurableTask(owner, setup.runId)

    const write = await nextOrder(owner, novelId, '使用潮声短对白写作技能，查找适合科幻对话的文笔技法。保存全书大纲和第一章细纲，'
      + '修改大纲后再写细纲。新建一卷并改名为夜班，写第一章正文，追加一段，再把铜铃改成银铃并核对成稿。')
    expect(await admit(owner, write)).toBe('queued')
    const work = await startWriting(owner, write)
    expect(work.initial.configuration.pinnedSkillVersions).toContainEqual({ id: installed.id, version: installed.defaultVersion })
    expect((await work.call('skill_catalog', { phase: 'draft' })).output).toContain(installed.id)
    const loaded = await work.call('skill_load', { skillId: installed.id, phase: 'draft' })
    expect(loaded.output).toContain('先给一个可听见的动作')
    expect(await prisma.agentSkillRun.findUniqueOrThrow({ where: { runId: work.runId } })).toMatchObject({
      loaded: expect.arrayContaining([expect.objectContaining({ id: installed.id, version: installed.defaultVersion, phase: 'draft' })]),
    })
    const cards = await work.call('craft_search', { genre: '科幻', sceneType: '对话', limit: 3 })
    const trace = await prisma.retrievalTrace.findFirstOrThrow({ where: { userId: owner, novelId, runId: work.runId } })
    expect(trace.selected).toHaveLength(3)
    expect(cards.output).toContain(trace.id)
    expect((await work.call('retrieval_trace_read', { traceId: trace.id })).output).toContain('对话')

    const plans = { runId: work.runId, artifactType: 'chapterPlan' as const }
    const outline = { title: '全书大纲', planKind: 'outline', content: '潮表先于海潮抵达，报务员循电报追查来源。' }
    await work.call('plan_save', outline)
    const parent = await prisma.agentArtifact.findFirstOrThrow({ where: { ...plans, title: outline.title } })
    expect((await work.call('plan_read', { planId: parent.id })).output).toContain(outline.content)
    const amended = outline.content + '最后一封电报来自撤空的灯塔。'
    await work.call('plan_save', { ...outline, planId: parent.id, mode: 'replace', content: amended })
    const current = await prisma.agentArtifact.findUniqueOrThrow({ where: { id: parent.id } })
    expect(current.content).toBe(amended)
    expect(novelPlanHash(current)).not.toBe(novelPlanHash(parent))
    const target = { kind: 'future', targetOrderIndex: 1 }
    const detail = { title: '第一章细纲', content: '收发室的铃声打断值班。报务员读出明天的潮时。', planKind: 'detail',
      target, parentPlanId: parent.id, expectedParentPlanHash: novelPlanHash(current) }
    await work.call('plan_save', detail)
    const child = await prisma.agentArtifact.findFirstOrThrow({ where: { ...plans, title: detail.title } })
    expect(child).toMatchObject({ content: detail.content, metadata: { target, parentPlanId: parent.id, parentPlanHash: novelPlanHash(current) } })
    expect((await work.call('plan_read', { planId: child.id })).output).toContain(detail.content)
    expect(await prisma.agentArtifact.count({ where: plans })).toBe(2)

    await work.call('volume_create', { title: '值班室' })
    const volume = await prisma.volume.findFirstOrThrow({ where: { novelId, title: '值班室' } })
    await work.call('structure_outline')
    await work.call('volume_update', { volumeId: volume.id, title: '夜班', expectedRevision: volume.revision })
    expect((await work.call('volume_list')).output).toContain('夜班')
    expect(await prisma.volume.findUniqueOrThrow({ where: { id: volume.id } }))
      .toMatchObject({ title: '夜班', revision: volume.revision + 1 })
    await work.call('chapter_create', { volumeId: volume.id, title: '未到的潮' })
    const chapter = await prisma.chapter.findFirstOrThrow({ where: { novelId, authorId: owner, volumeId: volume.id } })
    const chapterId = chapter.id
    expect(chapter.content).toBe('')
    const opening = '铜铃响了两声。\n“几点涨潮？”\n报务员扯下纸带。上面竟是明天的日期。'
    const ending = '门外的水已经漫过了台阶。'
    await work.call('chapter_read', { chapterId })
    const written = await work.call('chapter_write', { chapterId, content: opening })
    expect(written.display).toMatchObject({ kind: 'chapterDiff', chapterId, before: '', after: opening, revision: chapter.revision + 1 })
    await work.call('chapter_read', { chapterId })
    const appended = await work.call('chapter_append', { chapterId, content: ending })
    expect(appended.display).toMatchObject({ kind: 'chapterDiff', chapterId, before: opening,
      after: opening + '\n\n' + ending, revision: chapter.revision + 2 })
    await work.call('chapter_read', { chapterId })
    const final = opening.replace('铜铃', '银铃') + '\n\n' + ending
    const edited = await work.call('chapter_edit_range', { chapterId, oldText: '铜铃响了两声。', newText: '银铃响了两声。' })
    expect(edited.display).toMatchObject({ kind: 'chapterDiff', chapterId, after: final, revision: chapter.revision + 3 })
    const readback = await work.call('chapter_read', { chapterId })
    expect(readback.display).toMatchObject({ kind: 'chapterRef', chapterId, revision: chapter.revision + 3 })
    expect(readback.output).toContain('银铃响了两声。')
    expect(await prisma.chapter.findMany({ where: { novelId, authorId: owner } }))
      .toMatchObject([{ id: chapterId, volumeId: volume.id, content: final, revision: chapter.revision + 3 }])
    expect(await prisma.novel.findUniqueOrThrow({ where: { id: novelId } })).toMatchObject({ chapterCount: 1, wordCount: final.length })
    const actions = ['chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range']
    const committed = await prisma.agentOperation.findMany({ where: { taskRootId: work.lease.taskRootId, kind: 'tool',
      action: { in: actions }, status: 'succeeded' }, include: { effectReceipt: true } })
    expect(committed.map(row => row.action).sort()).toEqual(actions.sort())
    expect(committed.every(row => row.effectReceipt)).toBe(true)
  }), 90_000)
})
