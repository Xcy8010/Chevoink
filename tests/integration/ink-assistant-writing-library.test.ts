import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import * as ai from '../../api/lib/ai-service.js'
import { prisma } from '../../api/lib/prisma.js'
import { pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { getLearnedStyleDigest, processStyleChunk, startStyleLearning } from '../../api/lib/agent/style-learning.js'
import { admit, available, manuscript, nextOrder, reviewProvider, startWriting, withWriter } from '../support/ink-assistant-writing.js'

describe.runIf(available)('小墨交办中的私有文笔与技能', () => {
  it.each([false, true])('keeps private samples separate from learned rules and respects author approval (%s)', approved => withWriter(async owner => {
    const sample = '收报机嗒了一声。\n“几点了？”\n信号员把耳机放在桌上。\n'.repeat(45)
    const { novelId, first } = await manuscript(owner, sample)
    const delivery = await nextOrder(owner, novelId,
      '仅选这部作品的第一章作为我的私有样章，为本作品提取风格画像，名称用收报室对白。不要公开原文。')
    expect(await admit(owner, delivery)).toBe('queued')
    const work = await startWriting(owner, delivery)
    const title = '收报室对白'
    const decide = await work.approval('style_profile_extract', { title, chapterIds: [first.id], authorConfirmed: true })
    const scope = { userId: owner, novelId }
    expect(await prisma.styleProfile.count({ where: scope })).toBe(0)
    expect(await prisma.corpusSource.count({ where: scope })).toBe(0)
    const result = await decide(approved)
    if (!approved) {
      expect(await prisma.styleProfile.count({ where: scope })).toBe(0)
      expect(await prisma.corpusSource.count({ where: scope })).toBe(0)
      expect(await prisma.styleLearningJob.count({ where: { profile: scope } })).toBe(0)
      return
    }
    const profile = await prisma.styleProfile.findFirstOrThrow({ where: { ...scope, kind: 'author' }, include: { source: true, document: true } })
    expect(result.output).toContain(profile.id)
    expect(result.output).not.toContain(first.content.slice(0, 30))
    expect(profile).toMatchObject({ name: title, confirmed: true, sampleCount: 1,
      source: { ...scope, sourceClass: 'author_private', scope: 'novel' },
      document: { metadata: { chapters: [{ id: first.id, revision: first.revision }] } },
    })
    expect(await prisma.styleLearningJob.count({ where: { profileId: profile.id } })).toBe(0)
    expect(await getLearnedStyleDigest(owner, novelId)).toBe('')

    // The author explicitly starts a separate Studio learning job. A saved
    // statistical profile never implicitly grants permission to send samples.
    const rule = '用简短问话推动对话，紧接一个可见动作。'
    const provider = vi.spyOn(ai, 'generateTextCompletion').mockResolvedValue(JSON.stringify([{ dimension: '对白', rule, line: 1 }]))
    const input = { requestId: randomUUID(), profileId: profile.id, consent: true as const,
      model: { modelTier: 'speed' as const, customModelId: null, reasoningEffort: 'high' as const } }
    const job = await startStyleLearning(owner, novelId, input)
    expect((await startStyleLearning(owner, novelId, input)).id).toBe(job.id)
    for (let index = 0; index < job.total; index++) {
      const row = await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: job.id } })
      expect(row).toMatchObject({ status: 'queued', processed: index })
      await processStyleChunk(row)
    }
    expect(provider).toHaveBeenCalledTimes(job.total)
    expect(await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({ status: 'ready', enabled: true, processed: job.total })
    expect((await work.call('style_profile_get')).output).toContain(rule)
    const other = await manuscript(owner)
    expect(await getLearnedStyleDigest(owner, other.novelId)).toBe('')
    const trace = await work.call('craft_search', { genre: '都市', sceneType: '对话', limit: 3 })
    expect(trace.output).toContain(profile.id)
    expect(trace.output).not.toContain(first.content.slice(0, 30))
    expect(await prisma.retrievalTrace.findFirstOrThrow({ where: { ...scope, runId: work.runId } }))
      .toMatchObject({ profileId: profile.id })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: first.id } })).toEqual(first)
  }), 45_000)

  it('creates and tests a private skill, requires approval, then sends its actual instructions to a later review', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    const request = await nextOrder(owner, novelId,
      '请为本作品保存一个港口称谓复查技能，先测试，通过后发布到我的私有作品技能并启用。')
    expect(await admit(owner, request)).toBe('queued')
    const setup = await startWriting(owner, request)
    const instruction = '逐章核对报务员与信号员的称谓，原样保留电报中引用的称呼。'
    const draft = {
      name: '港口称谓复查', description: '在雾港故事中核对值班人员的称谓与来电署名。',
      intents: ['review'], modes: ['build', 'review'], phases: ['critique'], instructions: { critique: instruction },
      triggerPhrases: ['港口称谓复查'], negativeTriggerPhrases: ['只改错别字'], tokenBudget: 360, priority: 80,
    }
    const create = await setup.call('skill_create_draft', draft)
    const definition = await prisma.agentSkillDefinition.findFirstOrThrow({ where: { ownerUserId: owner, name: draft.name } })
    expect(definition).toMatchObject({ status: 'draft', visibility: 'private' })
    const skillId = definition.id, version = definition.defaultVersion
    expect(create.output).toContain(skillId)
    const installation = () => prisma.agentSkillInstallation.findFirstOrThrow({
      where: { userId: owner, skillId, scope: 'novel', scopeId: novelId },
    })
    expect((await installation()).enabled).toBe(false)
    const test = { skillId, version, intent: 'review', mode: 'build', phase: 'critique' }
    await setup.call('skill_test', { ...test, prompt: draft.triggerPhrases[0], expectMatch: true })
    await setup.call('skill_test', { ...test, prompt: draft.negativeTriggerPhrases[0], expectMatch: false })
    expect(await prisma.agentSkillEval.count({ where: { skillId, version, passed: true } })).toBe(2)
    const publish = await setup.approval('skill_publish', { skillId, version })
    expect((await installation()).enabled).toBe(false)
    await publish(true)
    expect(await installation()).toMatchObject({ enabled: true, lockedVersion: version })
    await setup.call('skill_enable', { skillId, enabled: true })
    await pauseDurableTask(owner, setup.runId)

    const review = await nextOrder(owner, novelId, '请用港口称谓复查技能批量复查前两章，并保留原文。')
    expect(await admit(owner, review)).toBe('queued')
    const work = await startWriting(owner, review)
    expect((await work.call('skill_load', { skillId, phase: 'critique' })).output).toContain(instruction)
    const provider = reviewProvider((system, content) => {
      expect(system).toContain(instruction)
      const input = JSON.parse(content)
      expect(input.sources).toEqual(expect.arrayContaining([
        expect.objectContaining({ chapterId: first.id, content: first.content, revision: first.revision }),
        expect.objectContaining({ chapterId: second.id, content: second.content, revision: second.revision }),
      ]))
      return { chapters: [first, second].map(row => ({ chapterId: row.id, findings: [] })) }
    })
    const batch = await work.call('chapter_review_batch', { chapterIds: [first.id, second.id], reviewType: 'custom', skillIds: [skillId] })
    expect(batch.display).toMatchObject({ kind: 'reviewBatch', reviewType: 'custom',
      chapters: [{ chapterId: first.id, status: 'complete' }, { chapterId: second.id, status: 'complete' }] })
    expect(provider).toHaveBeenCalledOnce()
    expect(await prisma.chapter.findMany({ where: { novelId, authorId: owner }, orderBy: { orderIndex: 'asc' } })).toEqual([first, second])
  }), 60_000)
})
