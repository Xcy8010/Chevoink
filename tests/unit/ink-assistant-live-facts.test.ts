import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { address, command, fixture, iso, receipt } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { askSubject, due } from './ink-assistant-device.fixture.js'
import { discover, nativeCall } from './ink-assistant-native.fixture.js'

function record(phase: RecordEntry['phase'], offset = -100): RecordEntry {
  return { phase, version: 1, epoch: 0, fingerprint: 'local-only', work: 'checking',
    turn: { id: randomUUID(), at: iso(offset), message: '不可透传的旧业务指令', reply: { text: '' } } }
}

function facts(f: ReturnType<typeof fixture>, index: number) {
  return JSON.parse(f.model.prepare.mock.calls.at(index)![0].messages[1].content.slice('参考资料\n'.length)).墨域资料
}

it('binds unresolved work to its journal and drops a late completion on the next model round', async () => {
  const f = fixture()
  await f.adopt()
  const late = record('unknown')
  const drawing = record('pending', -80)
  drawing.picture = { operation: randomUUID(), stamp: 'private-stamp', prompt: '仅限画图的提示词', shape: 'square' }
  await f.store.locked('a', async tx => {
    await tx.save(late)
    await tx.save(drawing)
    await tx.save(record('cancel-pending', -60))
    await tx.save(record('done', -40))
  })
  f.post.mockImplementationOnce(async () => {
    await f.store.locked('a', tx => tx.save({ ...late, phase: 'done' }))
    return { ...receipt(''), calls: [discover('assistant_tasks')] }
  })
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_tasks')] })
  await f.say('刚才卡住的那件事有回音吗？')
  expect(facts(f, 0).未决请求.记录).toEqual([
    { 时间: iso(-100), 状态: 'unknown', 步骤: 'checking', 类型: '请求类型未核实' },
    { 时间: iso(-80), 状态: 'pending', 步骤: 'checking', 类型: '图像' },
    { 时间: iso(-60), 状态: 'cancel-pending', 步骤: 'checking', 类型: '消息' },
  ])
  expect(facts(f, 0).正在画图).toBeUndefined()
  expect(facts(f, 1).未决请求.记录).toHaveLength(2)
  expect(JSON.stringify(facts(f, 1))).not.toContain(iso(-100))
  const sent = JSON.stringify(f.model.prepare.mock.calls)
  expect(sent).not.toMatch(/不可透传|仅限画图|private-stamp|local-only/u)
  for (const id of [late.turn.id, drawing.turn.id, drawing.picture.operation]) expect(sent).not.toContain(id)
  expect(f.pictures.draw).not.toHaveBeenCalled()
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.store.read().entries.get(drawing.turn.id)?.phase).toBe('pending')
})

it('omits another owner, scope, version, epoch, private and revoked work from the ambient summary', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('b', tx => tx.save(record('unknown')))
  await f.store.locked('a', async tx => {
    for (const exclusion of [{ hidden: true }, { epoch: 1 }, { version: 0 }, { memoryRevision: 2 }, { scope: 'book' },
      { noArchive: true }, { accountContext: true }, { tools: { private: true as const, steps: [] } },
      { readTools: ['chapter_read'] }, { outcome: 'cancelled' as const }]) await tx.save({ ...record('unknown'), ...exclusion })
    await tx.save(record('pending', 1))
  })
  f.studio.accountAllowed.mockResolvedValue(false)
  await f.say('还有哪些没结束？')
  expect(facts(f, 0).未决请求).toBeUndefined()
  await f.store.locked('a', async tx => {
    tx.account.assistantMemoryDisabled = true
    await tx.save(record('unknown'))
  })
  await f.say('再查查。')
  expect(facts(f, -1).未决请求).toBeUndefined()
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('不可透传')
})

it.each([true, false])('rechecks live facts before a transport retry, completed=%s', async completed => {
  const f = fixture()
  await f.adopt()
  const first = record('unknown')
  await f.store.locked('a', tx => tx.save(first))
  const input = command({ kind: 'chat', text: '前面的请求如何了？' })
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  await f.service.execute('a', input)
  const retry = { request: input.id, attempt: input.id, epoch: 0 }
  if (completed) await f.store.locked('a', tx => tx.save({ ...first, phase: 'done' }))
  const result = await f.boot().retry('a', retry)
  if (completed) expect(result.failure).toBe('stale')
  else expect(facts(f, -1).未决请求.记录[0].状态).toBe('unknown')
  expect(f.post).toHaveBeenCalledTimes(completed ? 1 : 2)
  expect(f.store.read().charges).toHaveLength(completed ? 0 : 1)
})

it.each(['current', 'notification', 'late', 'expired during lookup', 'different work', 'cancelled', 'changed topic'] as const)(
  'limits the main model reminder reference to an eligible question, %s', async mode => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_question', args: due })
    askSubject(f)
    await f.say('明天早上八点提醒我')
    const id = f.store.read().account.reminderQuestionId!
    expect(id).toBeTruthy()
    if (mode === 'late') f.state.now += 600001
    if (mode === 'changed topic') await f.say('先说别的事情')
    if (mode === 'notification') await f.store.locked('a', tx => tx.save({ ...record('done', 0),
      notification: 'agreed', turn: { id: randomUUID(), at: iso(0), reply: { text: '合成通知' } } }))
    if (mode === 'cancelled') await f.store.locked('a', async tx => {
      const row = (await tx.entry(id))!
      await tx.save({ ...row, outcome: 'cancelled' })
    })
    if (mode === 'expired during lookup') f.post.mockImplementationOnce(async () => {
      f.state.now += 600001
      return { ...receipt(''), calls: [discover('reminder_create')] }
    })
    const start = f.model.prepare.mock.calls.length
    await f.say('喝水', mode === 'different work' ? 'book' : undefined)
    if (['current', 'notification', 'expired during lookup'].includes(mode)) {
      expect(facts(f, start).待补提醒).toMatchObject({ kind: 'subject', due: Date.parse(due.due) })
    } else expect(facts(f, start).待补提醒).toBeUndefined()
    if (mode === 'expired during lookup') expect(facts(f, -1).待补提醒).toBeUndefined()
    expect(f.store.read().account.agreements).toHaveLength(0)
  })

it('keeps an accepted writing task visible through cosmetic settings changes until its real terminal status', async () => {
  const f = fixture()
  await f.adopt()
  const msg = command({ kind: 'delegate', ...address, text: '核对章节' })
  await f.service.execute('a', msg)
  const row = f.store.read().entries.get(msg.id)!
  expect(row.turn.reply.component).toMatchObject({ kind: 'task', status: 'queued' })
  await f.say('任务怎么样了？', row.scope)
  expect(facts(f, -1).未决请求.记录).toEqual(expect.arrayContaining([
    expect.objectContaining({ 状态: 'queued', 类型: '创作任务' })
  ]))
  f.state.now += 100
  f.state.status = 'running'
  await f.boot().status('a', msg.id)
  await f.act({ kind: 'profile', name: '小墨', look: 'fish', version: f.store.read().account.version })
  expect(f.store.read().account.version).toBeGreaterThan(row.version)
  await f.say('任务还在执行吗？', row.scope)
  expect(facts(f, -1).未决请求.记录).toEqual(expect.arrayContaining([
    expect.objectContaining({ 状态: 'running', 类型: '创作任务' })
  ]))
  f.state.status = 'done'
  await f.boot().status('a', msg.id)
  await f.say('现在还有什么未决任务？', row.scope)
  expect(facts(f, -1).未决请求).toBeUndefined()
  expect(f.studio.send).toHaveBeenCalledOnce()
})

it('bounds ambient task receipts and does not expose forbidden work', async () => {
  const f = fixture()
  await f.adopt()
  const base = record('done', -100)
  await f.store.locked('a', async tx => {
    for (let i = 0; i < 6; i++) await tx.save({
      ...record('done', -100 + i), turn: { ...base.turn, id: randomUUID(), at: iso(-100 + i),
        reply: { text: '', component: { kind: 'task', target: { ...address, title: '任务', novelTitle: '作品' },
          by: '小墨', status: 'running' } } }
    })
  })
  await f.say('还有几个任务？')
  expect(facts(f, -1).未决请求.记录).toHaveLength(4)
  f.state.allowed = false
  await f.say('现在还有任务吗？')
  expect(facts(f, -1).未决请求).toBeUndefined()
})
