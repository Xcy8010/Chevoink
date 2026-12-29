import { project } from '../unit/ink-assistant-personal.fixture.js'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { getModelAssignments } from '../../api/lib/agent/model-assignments.js'
import { getWindowConfiguration } from '../../api/lib/agent/window-configuration.js'
import { type AuthorModelRequest, runAuthorModel, type AuthorModelOffer } from '../../api/lib/ink-assistant/author-model.js'
import { authorChoices } from '../../api/lib/ink-assistant/author-model-catalog.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'

const now = Date.now()
const isolated = (test: (tx: Prisma.TransactionClient, owner: string, novelId: string) => Promise<void>) =>
  withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const discard = new Error('discard isolated model settings')
    await prisma.$transaction(async tx => {
      await test(tx, owner, novelId)
      throw discard
    }, { timeout: 20_000 }).catch(error => { if (error !== discard) throw error })
  })

async function model(tx: Prisma.TransactionClient, displayName: string, ownerUserId?: string, metadata: Prisma.InputJsonObject = {}) {
  const tier = ownerUserId ? null : 'builtin_' + randomUUID().replace(/-/gu, '').slice(0, 16)
  return tx.aiModelConfig.create({ data: {
    ownerUserId, displayName, tier, key: randomUUID(), provider: 'isolated-provider', modelName: 'private-route',
    baseUrl: 'https://example.invalid', apiKeyCiphertext: 'fixture-placeholder', multiplierBps: 12500,
    metadata: { reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low', ...metadata },
  } })
}

function client(tx: Prisma.TransactionClient, owner: string, novelId?: string, sessionId?: string) {
  async function ask(text: string, args: object, tool = 'writing_model_change') {
    const { request } = await project(text, tool, { task: 'chapter_writing', ...args })
    if (!request) throw new Error('Missing model request for ' + text)
    return runAuthorModel(tx, owner, request as AuthorModelRequest, { novelId, sessionId, turnId: randomUUID(), now })
  }
  const click = (offer: AuthorModelOffer | undefined, kind: 'confirm' | 'cancel' = 'confirm', elapsed = 0) => {
    if (!offer) throw new Error('Expected a confirmation card')
    const stored = JSON.parse(JSON.stringify(offer)) as AuthorModelOffer
    return runAuthorModel(tx, owner, { kind, offer: stored }, { turnId: randomUUID(), now: now + elapsed })
  }
  return { ask, click }
}

describe.runIf(available)('小墨对工作台默认模型和思考强度的设置', () => {
  it('filters by author, membership and model kind without disclosing raw configuration', () => isolated(async (tx, owner) => {
    const other = await tx.user.create({ data: { id: randomUUID(), nickname: '另一位作者', passwordHash: 'fixture-only' } })
    await model(tx, '工作台公开写作')
    await model(tx, '作者的备用模型', owner)
    await model(tx, '其他人的自定义', other.id)
    await model(tx, '需会员资格', undefined, { allowedPlans: ['plus'] })
    await model(tx, '绘图专用', undefined, { modelKind: 'image_generation' })
    await model(tx, '小墨')
    const choices = await authorChoices(tx, owner, now)
    const names = choices.map(item => item.label)
    expect(names).toContain('工作台公开写作')
    expect(names).toContain('作者的备用模型')
    expect(names).not.toContain('其他人的自定义')
    expect(names).not.toContain('需会员资格')
    expect(names).not.toContain('绘图专用')
    expect(names).not.toContain('小墨')
    const { ask } = client(tx, owner)
    const reply = await ask('查看可用写作模型', { scope: 'global' }, 'writing_model_get')
    const preview = await ask('默认写作模型改成「工作台公开写作」', { scope: 'global', label: '工作台公开写作' })
    expect(preview.reply.text).toContain('公开倍率 1.25x')
    expect(preview.reply.component).toMatchObject({ kind: 'authorModel', cancellable: true })
    expect(JSON.stringify([reply, choices, preview])).not.toMatch(/isolated-provider|private-route|example\.invalid|fixture-placeholder/u)
    expect(await tx.agentModelAssignment.count({ where: { userId: owner } })).toBe(0)
  }))

  it('updates only the intended scope, preserves explicit window overrides and undoes by revision', () => isolated(async (tx, owner, novelId) => {
    const custom = await model(tx, '晚灯', owner)
    const global = client(tx, owner)
    const preview = await global.ask('把默认写作模型改成「晚灯」，思考强度设为高', { scope: 'global', label: '晚灯', effort: 'high' })
    expect(preview.reply.text).toContain('全部作品')
    expect(preview.reply.text).toContain('费用由服务商收取')
    const cancelled = await global.click(preview.offer, 'cancel')
    expect(cancelled.reply.text).toContain('已取消')
    expect(cancelled.reply.settingsChanged).toBeUndefined()
    expect(await tx.agentModelAssignment.count({ where: { userId: owner } })).toBe(0)
    const approved = await global.ask('全局默认写作模型切换到「晚灯」，思考强度设为高', { scope: 'global', label: '晚灯', effort: 'high' })
    const saved = await global.click(approved.offer)
    expect(saved.reply.settingsChanged).toBe('library')
    expect(saved.reply.component).toMatchObject({ kind: 'authorModel', label: '撤销本次修改' })
    const selection = { modelTier: 'custom', customModelId: custom.id, reasoningEffort: 'high' }
    const assignments = () => getModelAssignments(owner, novelId, tx)
    expect((await assignments()).global).toMatchObject({ revision: 1, assignments: { chapter_writing: selection } })
    expect((await global.click(approved.offer)).reply.text).toContain('没有修改')
    expect((await assignments()).novel?.revision).toBe(0)
    const local = client(tx, owner, novelId)
    const effort = await local.ask('把这本书的思考强度设为低', { scope: 'novel', effort: 'low' })
    const changed = await local.click(effort.offer)
    expect((await assignments()).effective.chapter_writing).toMatchObject({
      source: 'novel', selection: { ...selection, reasoningEffort: 'low' },
    })
    const session = await tx.agentSession.create({ data: { userId: owner, novelId, title: '校对会话', toolPolicy: { contentWrite: 'deny' } } })
    const window = client(tx, owner, novelId, session.id)
    const chosen = await window.ask('把当前会话的模型换成「晚灯」，思考强度设为高', { scope: 'session', label: '晚灯', effort: 'high' })
    const windowResult = await window.click(chosen.offer)
    expect((await getWindowConfiguration(owner, session.id, tx)).configuration.model).toEqual(selection)
    expect((await tx.agentSession.findUniqueOrThrow({ where: { id: session.id } })).toolPolicy).toMatchObject({ contentWrite: 'deny' })
    expect((await local.click(changed.offer)).reply.text).toContain('已恢复')
    expect((await assignments()).effective.chapter_writing?.source).toBe('global')
    expect((await getWindowConfiguration(owner, session.id, tx)).configuration.model).toEqual(selection)
    await window.click(windowResult.offer)
    expect((await getWindowConfiguration(owner, session.id, tx)).configuration.model).toBeNull()
    expect((await global.click(saved.offer)).reply.settingsChanged).toBe('library')
    expect((await assignments()).global).toEqual({ revision: 2, assignments: {} })
    expect(await tx.agentRun.count({ where: { userId: owner } })).toBe(0)
    expect(await tx.aiUsageLog.count({ where: { userId: owner } })).toBe(0)
  }))

  it('rejects unsupported effort, changed availability, expired approvals, overwritten settings and revoked grants', () => isolated(async (tx, owner, novelId) => {
    const custom = await model(tx, '寒星', owner)
    const { ask, click } = client(tx, owner, novelId)
    const request = '把这本书的模型改成「寒星」'
    const unsupported = await ask(request + '，思考强度设为极高', { scope: 'novel', label: '寒星', effort: 'xhigh' })
    expect(unsupported.offer).toBeUndefined()
    expect(unsupported.reply.text).toContain('低、高')
    const initial = await ask(request, { scope: 'novel', label: '寒星' })
    expect((await click(initial.offer, 'confirm', 600_001)).reply.text).toContain('没有修改')
    expect((await client(tx, randomUUID()).click(initial.offer)).reply.text).toContain('没有修改')
    await tx.aiModelConfig.update({ where: { id: custom.id }, data: { revision: { increment: 1 } } })
    expect((await click(initial.offer)).reply.text).toContain('没有修改')
    const original = await ask(request, { scope: 'novel', label: '寒星' })
    const switched = await click(original.offer)
    await tx.agentModelAssignment.update({ where: { userId_scopeKey: { userId: owner, scopeKey: novelId } },
      data: { revision: { increment: 1 }, assignments: {} } })
    expect((await click(switched.offer)).reply.text).toContain('没有修改')
    const blocked = await ask(request, { scope: 'novel', label: '寒星' })
    await tx.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'model_assign', permission: 'deny' }] } })
    expect((await click(blocked.offer)).reply.text).toContain('不允许')
    expect((await getModelAssignments(owner, novelId, tx)).novel).toEqual({ revision: 2, assignments: {} })
  }))
})
