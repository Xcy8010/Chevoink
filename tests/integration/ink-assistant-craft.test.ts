import { queue } from '../unit/ink-assistant-personal.fixture.js'
import { randomUUID } from 'node:crypto'
import { temporaryJournal } from '../support/ink-assistant-journal.js'
import type { PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import * as ai from '../../api/lib/ai-service.js'
import * as credits from '../../api/lib/credits.js'
import { skillCatalog } from '../../api/lib/agent/skills/index.js'
import { resolveEnabledRuntimeSkills } from '../../api/lib/agent/skills/service.js'
import { getLearnedStyleDigest, processStyleChunk } from '../../api/lib/agent/style-learning.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { command, fixture } from '../unit/ink-assistant.fixture.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'

const text = '收报机嗒了一声。\n“几点了？”\n信号员把耳机放在桌上。\n'.repeat(45)
const collect = '从第一章提取私人文笔，命名为「港口对白」'

function expectPrivateCraft(f: ReturnType<typeof fixture>) {
  const calls = f.model.prepare.mock.calls
  expect(JSON.stringify(calls)).not.toContain(skillCatalog[0].name + ' · ' + skillCatalog[0].version)
  const tools = calls.flatMap(([request]) => request.messages.filter(message => message.role === 'tool'))
  const receipts = tools.map(message => JSON.parse(message.content)).filter(value => value.data?.privateReceipt)
  expect(receipts.length).toBeGreaterThan(0)
  for (const result of receipts) {
    expect(result.data).toEqual(result.status === 'pending'
      ? { privateReceipt: true, awaitingUser: true, executed: false } : { privateReceipt: true })
  }
}

async function assistant(db: PrismaClient, owner: string, novelId: string) {
  const f = fixture()
  const store = postgresInkStore(db)
  const service = createInkService({ ...f, studio: studioBridge(db), store, now: () => f.state.now })
  await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
  const ask = async (message: string, tool: string, args: object, book = novelId, sessionId?: string) => {
    queue(f, tool, args)
    const chat = command({ kind: 'chat', text: message, novelId: book, sessionId })
    const reply = await service.execute(owner, chat)
    return { id: chat.id, ...reply }
  }
  const confirm = async (offerId: string, id = randomUUID()) => {
    const before = f.post.mock.calls.length
    const reply = await service.execute(owner, command({ kind: 'craftConfirm', offerId }, 0, id))
    expect(f.post).toHaveBeenCalledTimes(before)
    return reply
  }
  const original = (id: string) => store.locked(owner, journal => journal.entry(id))
  return { ask, confirm, original, f, service }
}

describe.runIf(available)('小墨文笔与技能确认卡的工作台操作', () => {
  it('reads an actual catalog without provisioning installs and toggles only the named skill after approval', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    await temporaryJournal(owner, async db => {
      const { ask, confirm, original, f } = await assistant(db, owner, novelId)
      const skill = skillCatalog[0]
      const scope = { userId: owner, scope: 'novel', scopeId: novelId }
      expect(await db.agentSkillInstallation.count({ where: scope })).toBe(0)
      expect((await ask('查看我的技能清单', 'craft_list', { shelf: 'skill' })).statusText).toContain(skill.name)
      expect((await ask('搜索技能「' + skill.name + '」', 'craft_list', { shelf: 'skill', search: skill.name })).statusText).toContain(skill.version)
      const off = await ask('停用技能「' + skill.name + '」', 'craft_toggle', { shelf: 'skill', name: skill.name, enable: false })
      expect(off.component).toMatchObject({ kind: 'craft' })
      expect(await db.agentSkillInstallation.count({ where: scope })).toBe(0)
      const click = randomUUID()
      const copies = await Promise.allSettled([confirm(off.id, click), confirm(off.id, click)])
      for (const item of copies) {
        if (item.status === 'rejected') throw item.reason
        expect(item.value.text).toContain('已停用')
      }
      expect((await original(off.id))?.craftOffer).toBeUndefined()
      expect(await db.agentSkillInstallation.findMany({ where: { ...scope, enabled: false } })).toMatchObject([{ skillId: skill.id }])
      expect((await resolveEnabledRuntimeSkills(owner, novelId, undefined, db)).some(row => row.id === skill.id)).toBe(false)
      const on = await ask('启用技能「' + skill.name + '」', 'craft_toggle', { shelf: 'skill', name: skill.name, enable: true })
      expect((await confirm(on.id)).text).toContain('已启用')
      expect(await resolveEnabledRuntimeSkills(owner, novelId, undefined, db)).toContainEqual(expect.objectContaining({ id: skill.id, version: skill.version }))
      await confirm(off.id)
      expect(await db.agentSkillInstallation.count({ where: { ...scope, enabled: false } })).toBe(0)
      expectPrivateCraft(f)
    })
  }), 45_000)

  it('requires fresh permission for each shelf read and never reuses an approved page as model context', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    await temporaryJournal(owner, async db => {
      const { ask, confirm, original, f, service } = await assistant(db, owner, novelId)
      const toolName = 'skill_catalog'
      await db.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName, permission: 'ask' }] } })
      const question = await ask('查看我的技能清单', 'craft_list', { shelf: 'skill' })
      expect(question.component).toMatchObject({ kind: 'craft', label: '确认查看' })
      const id = randomUUID()
      const list = await confirm(question.id, id)
      expect(list.text).toContain(skillCatalog[0].name)
      expect((await original(id))?.craftOffer).toMatchObject({ stage: 'page', readApproved: true })
      expect(JSON.stringify(await service.view(owner))).toContain(skillCatalog[0].name)
      expect((await ask('查看我的技能清单', 'craft_list', { shelf: 'skill' })).component).toMatchObject({ kind: 'craft', label: '确认查看' })
      await service.execute(owner, command({ kind: 'chat', text: '列一下这些名称', replyTo: { turnId: id, side: 'ink' } }))
      expectPrivateCraft(f)
      await db.agentPersonalization.update({ where: { userId: owner }, data: {
        toolRules: [{ toolName, permission: 'deny' }], revision: { increment: 1 },
      } })
      expect(JSON.stringify(await service.view(owner))).not.toContain(skillCatalog[0].name)
      expect((await confirm(question.id, id)).text).not.toContain(skillCatalog[0].name)
    })
  }), 45_000)

  it('fences stale chapters, changed write permissions, another owner, expired cards and disabled private samples', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner, text)
    await temporaryJournal(owner, async db => {
      const { ask, confirm, original, f } = await assistant(db, owner, novelId)
      const scope = { userId: owner, novelId }
      const stale = await ask(collect, 'style_sample', { orders: [1], name: '港口对白' })
      expect(stale.component).toMatchObject({ kind: 'craft' })
      expect(JSON.stringify(await original(stale.id))).not.toContain(text.slice(0, 20))
      const other = await db.user.create({ data: { id: randomUUID(), nickname: '另一位作者', passwordHash: 'fixture-only' } })
      try {
        await db.$executeRaw`INSERT INTO ink_test_authors VALUES (${other.id})`
        const outsider = await assistant(db, other.id, novelId)
        expect((await outsider.confirm(stale.id)).text).not.toContain('已保存私人文笔')
        expect(JSON.stringify(await outsider.ask('查看文笔清单', 'craft_list', { shelf: 'style' }))).not.toContain('雾港来信')
      } finally {
        await db.user.delete({ where: { id: other.id } })
      }
      expect((await original(stale.id))?.craftOffer).toBeDefined()
      await db.chapter.update({ where: { id: first.id }, data: { content: text + '校订', revision: { increment: 1 } } })
      expect((await confirm(stale.id)).text).toContain('没有执行')
      const expired = await ask(collect, 'style_sample', { orders: [1], name: '港口对白' })
      f.state.now += 600_001
      expect((await confirm(expired.id)).text).toContain('没有执行')
      const session = await db.agentSession.create({ data: { ...scope, title: '文笔核验' } })
      const before = await ask(collect, 'style_sample', { orders: [1], name: '港口对白' }, novelId, session.id)
      expect(before.component).toMatchObject({ kind: 'craft' })
      await db.agentSession.update({ where: { id: session.id }, data: { sandboxMode: 'read_only' } })
      expect((await confirm(before.id)).text).toContain('不允许')
      expect((await ask(collect, 'style_sample', { orders: [1], name: '港口对白' }, novelId, session.id)).component).toBeUndefined()
      await db.agentDataControl.create({ data: { ...scope, privateStyleEnabled: false } })
      expect((await ask(collect, 'style_sample', { orders: [1], name: '港口对白' })).statusText).toContain('已关闭')
      expect(await db.styleProfile.count({ where: scope })).toBe(0)
      expect(await db.corpusSource.count({ where: scope })).toBe(0)
      expect(await db.styleLearningJob.count({ where: { profile: scope } })).toBe(0)
      expectPrivateCraft(f)
    })
  }), 45_000)

  it('rechecks author read rules separately from permission to save a private sample', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner, text)
    await temporaryJournal(owner, async db => {
      const { ask, confirm, original, f } = await assistant(db, owner, novelId)
      const initial = await ask(collect, 'style_sample', { orders: [1], name: '港口对白' })
      await db.agentPersonalization.create({ data: {
        userId: owner, toolRules: [{ toolName: 'chapter_read', permission: 'ask' }],
      } })
      const requestId = randomUUID()
      const permission = await confirm(initial.id, requestId)
      expect(permission.component).toMatchObject({ kind: 'craft', label: '确认查看' })
      expect((await confirm(requestId)).component).toMatchObject({ kind: 'craft', label: '确认有权使用并保存' })
      const fresh = await ask(collect, 'style_sample', { orders: [1], name: '港口对白' })
      expect(fresh.component).toMatchObject({ kind: 'craft', label: '确认查看' })
      expect(JSON.stringify(fresh)).not.toMatch(/第[一1]章|版本\s*\d+|收报机嗒了一声/u)
      const consentId = randomUUID()
      await confirm(fresh.id, consentId)
      expect((await original(consentId))?.craftOffer).toMatchObject({ stage: 'apply', readApproved: true })
      await db.agentPersonalization.update({ where: { userId: owner }, data: {
        toolRules: [{ toolName: 'style_profile_extract', permission: 'deny' }], revision: { increment: 1 },
      } })
      expect((await confirm(consentId)).text).toContain('不允许')
      expect(await db.styleProfile.count({ where: { userId: owner, novelId } })).toBe(0)
      expectPrivateCraft(f)
    })
  }), 45_000)

  it('persists samples once, separately consents to a frozen learning model, then uses and removes the learned rules across books', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner, text)
    const scope = { userId: owner, novelId }
    const work = await temporaryJournal(owner, async db => {
      const { ask, confirm, original, f } = await assistant(db, owner, novelId)
      const offer = await ask(collect, 'style_sample', { orders: [1], name: '港口对白' })
      expect(offer.statusText).toContain('版本 ' + first.revision)
      expect(await db.styleProfile.count({ where: scope })).toBe(0)
      expect((await confirm(offer.id)).text).toContain('已保存私人文笔')
      await confirm(offer.id)
      const profiles = await db.styleProfile.findMany({ where: scope, include: { document: true } })
      expect(profiles).toMatchObject([{ name: '港口对白', document: { metadata: { chapters: [{ id: first.id, revision: first.revision }] } } }])
      const profileId = profiles[0].id
      const jobs = () => db.styleLearningJob.findMany({ where: { profileId } })
      expect((await ask('查看文笔库', 'craft_list', { shelf: 'style' })).statusText).toContain('港口对白')
      expect((await ask('学习文笔「港口对白」', 'style_study', { name: '港口对白' })).statusText).toContain('选定模型')
      expect(await jobs()).toEqual([])
      const model = await db.aiModelConfig.create({ data: {
        ownerUserId: owner, key: randomUUID(), provider: 'fixture', displayName: '隔离样章分析', modelName: 'isolated',
      } })
      await db.agentModelAssignment.create({ data: { ...scope, scopeKey: novelId, assignments: {
        style_learning: { modelTier: 'custom', customModelId: model.id, reasoningEffort: 'high' },
      } } })
      // This synthetic runtime has no real key. Only the model boundary is
      // replaced. The official queue, chunk worker and persisted rules are real.
      const runtime = vi.mocked(credits.getModelTierRuntime)
      const study = '学习文笔「港口对白」'
      const outdated = await ask(study, 'style_study', { name: '港口对白' })
      expect(outdated.component).toMatchObject({ kind: 'craft' })
      expect(outdated.statusText).toContain('隔离样章分析')
      const current = await db.aiModelConfig.update({ where: { id: model.id }, data: { revision: { increment: 1 } } })
      expect((await confirm(outdated.id)).text).toContain('没有执行')
      expect(runtime).not.toHaveBeenCalled()
      runtime.mockResolvedValue({
        tier: 'custom', customModelRevision: current.revision, multiplierBps: 0, provider: 'fixture', modelName: 'isolated',
        baseUrl: 'https://example.invalid', apiKey: 'synthetic-only', reasoningEffort: 'high',
        reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: 64_000,
      })
      const agreed = await ask(study, 'style_study', { name: '港口对白' })
      expect(JSON.stringify(await original(agreed.id))).not.toMatch(/synthetic-only|example\.invalid|收报机嗒了一声/u)
      expect(runtime).not.toHaveBeenCalled()
      expect(await jobs()).toEqual([])
      const clicks = await Promise.allSettled([confirm(agreed.id), confirm(agreed.id)])
      for (const item of clicks) if (item.status === 'rejected') throw item.reason
      expect(clicks.filter(item => item.status === 'fulfilled' && item.value.text.includes('已加入学习队列'))).toHaveLength(1)
      const work = await jobs()
      expect(work).toMatchObject([{ status: 'queued', selection: { modelTier: 'custom', customModelId: model.id }, processed: 0 }])
      expect(JSON.stringify(work[0].modelIdentity)).not.toMatch(/synthetic-only|example\.invalid/u)
      expect((await ask(study, 'style_study', { name: '港口对白' })).statusText).toContain('已有学习记录')
      expect(await jobs()).toHaveLength(1)
      expectPrivateCraft(f)
      return work
    })
    const rule = '短问句后紧接一个可见动作。'
    const provider = vi.spyOn(ai, 'generateTextCompletion').mockResolvedValue(JSON.stringify([{ dimension: '对白', rule, line: 1 }]))
    const chunks = work[0].chunks
    if (!Array.isArray(chunks)) throw new Error('Expected sample chunks')
    for (const _chunk of chunks) await processStyleChunk(await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: work[0].id } }))
    expect(provider).toHaveBeenCalledTimes(chunks.length)
    expect(await getLearnedStyleDigest(owner, novelId)).toContain(rule)
    const other = await manuscript(owner)
    const { profileId } = work[0]
    await temporaryJournal(owner, async db => {
      const { ask, confirm, f } = await assistant(db, owner, novelId)
      const off = await ask('停用当前文笔', 'craft_toggle', { shelf: 'style', enable: false })
      expect((await confirm(off.id)).text).toContain('已停用')
      expect(await getLearnedStyleDigest(owner, novelId, db)).toBe('')
      const on = await ask('启用文笔「港口对白」', 'craft_toggle', { shelf: 'style', name: '港口对白', enable: true })
      expect((await confirm(on.id)).text).toContain('已启用')
      expect(await getLearnedStyleDigest(owner, novelId, db)).toContain(rule)
      await db.novel.update({ where: { id: other.novelId }, data: { title: '夜航' } })
      const editor = await db.agentSession.create({ data: { userId: owner, novelId: other.novelId, title: '夜航的会话' } })
      const shelf = await ask('查看《雾港来信》的文笔库', 'craft_list', { shelf: 'style', bookTitle: '雾港来信' }, other.novelId, editor.id)
      expect(shelf.statusText).toContain('港口对白')
      expect((await ask('查看《雾港来信》的文笔库', 'craft_list', { shelf: 'style', bookTitle: '雾港来信' }, novelId, editor.id)).statusText).toContain('不允许')
      const open = await db.agentSession.create({ data: { userId: owner, novelId, title: '雾港的会话' } })
      const link = await ask('给《夜航》启用文笔「港口对白」', 'craft_toggle', { shelf: 'style', name: '港口对白', enable: true, bookTitle: '夜航' }, novelId, open.id)
      expect(link.statusText).toContain('来自《雾港来信》')
      expect(await getLearnedStyleDigest(owner, other.novelId, db)).toBe('')
      expect((await confirm(link.id)).text).toContain('已启用')
      const digest = await getLearnedStyleDigest(owner, other.novelId, db)
      expect(digest).toContain(rule)
      expect(digest).not.toContain(text.slice(0, 20))
      expect(await db.corpusDocument.count({ where: { source: { userId: owner, novelId: other.novelId } } })).toBe(0)
      const remove = await ask('停用当前文笔', 'craft_toggle', { shelf: 'style', enable: false }, other.novelId)
      expect((await confirm(remove.id)).text).toContain('已停用')
      expect(await getLearnedStyleDigest(owner, other.novelId, db)).toBe('')
      expect(await getLearnedStyleDigest(owner, novelId, db)).toContain(rule)
      expect(await db.styleLearningJob.count({ where: { profileId } })).toBe(1)
      expectPrivateCraft(f)
    })
  }), 45_000)
})
