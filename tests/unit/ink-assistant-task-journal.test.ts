import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { command, fixture, origin } from './ink-assistant.fixture.js'

it('prioritizes unfinished work over 1000 newer messages, isolates owners, versions and delayed receipts', async () => {
  const f = fixture()
  await f.adopt()
  const row = (phase: RecordEntry['phase'], work?: RecordEntry['work']): RecordEntry => ({
    phase, work, version: 1, epoch: 0, fingerprint: 'local', turn: { id: randomUUID(),
      at: new Date(origin).toISOString(), message: '不能转述的原始请求', reply: { text: '' } },
  })
  const active = row('pending', 'organizing')
  const late = row('unknown', 'checking')
  await f.store.locked('b', tx => tx.save(row('pending', 'reading')))
  await f.store.locked('a', async tx => {
    await tx.save(active)
    await tx.save(late)
    await tx.save({ ...row('pending', 'writing'), hidden: true })
    await tx.save({ ...row('pending', 'comparing'), epoch: 1 })
    for (let n = 0; n < 1000; n++) await tx.save(row('done'))
    expect((await tx.taskRows(origin)).map(e => e.turn.id)).toEqual([active.turn.id, late.turn.id])
  })
  const proposal = command({ kind: 'chat', text: '画一幅江景图' })
  queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'new', shape: 'wide' })]])
  await f.service.execute('a', proposal)
  const query = async () => {
    queueTools(f, [[discover('assistant_tasks')], [nativeCall('assistant_tasks')]])
    await f.say('我刚才交办的事情怎么样了？')
    return f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
  }
  const pending = await query()
  expect(pending).toContain('等待确认')
  expect(pending).toContain('organizing')
  expect(pending).toContain('unknown')
  expect(pending).not.toMatch(/writing|comparing|reading|不能转述|江景图/u)
  await f.store.locked('a', async tx => {
    tx.account.assistantMemoryDisabled = true
    tx.account.version++
    await tx.save({ ...late, phase: 'done', answeredBy: randomUUID() })
  })
  const after = await query()
  expect(after).toContain('organizing')
  expect(after).not.toMatch(/等待确认|unknown|不能转述|江景图/u)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.pictures.draw).not.toHaveBeenCalled()
})
