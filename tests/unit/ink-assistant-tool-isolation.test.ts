import { expect, it } from 'vitest'
import { nativeTools, toolRegistry } from '../../api/lib/ink-assistant/tool-loop.js'
import { command, fixture } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const visible = new Set(nativeTools().map(tool => tool.function.name))
const names = new Set([...toolRegistry.map(tool => tool.definition.function.name), ...visible])

// A provider may reuse its call ids in separate requests. Duplicate prevention
// is per user operation, never per tool name or across independently sent turns.
it.each([...names])('isolates repeated rejected %s calls from later turns and reconnects', async name => {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockResolvedValue({ facts: { 作品: { 总数: 4 } }, dependencies: [] })
  const rejected = nativeCall(name, { owner: 'b' })
  const lookup = nativeCall('account_books_count')
  for (let i = 0; i < 4; i++) {
    const invalid = i < 2
    const rounds = invalid ? visible.has(name) ? [[rejected]] : [[discover(name)], [rejected]] : [[lookup]]
    queueTools(f, rounds)
    f.state.now += 16000
    const cmd = command({ kind: 'chat', text: invalid ? '核实这项操作能否执行。' : '重新查一下当前书架的作品数。' })
    await f.boot().execute('a', cmd)
    const before = f.model.prepare.mock.calls.length
    const step = f.store.read().entries.get(cmd.id)?.tools?.steps.at(-1)
    expect(step).toMatchObject(invalid ? { name, state: 'failed' } : { name: 'account_books_count', state: 'ok' })
    await f.boot().execute('a', cmd)
    expect(f.model.prepare.mock.calls).toHaveLength(before)
    expect(f.studio.library).toHaveBeenCalledTimes(Math.max(0, i - 1))
  }
  expect(f.store.read('b').entries.size).toBe(0)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.studio.redeem).not.toHaveBeenCalled()
  expect(f.pictures.draw).not.toHaveBeenCalled()
})
