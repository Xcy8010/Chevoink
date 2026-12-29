import { expect, it, vi } from 'vitest'
import { command, fixture, receipt } from './ink-assistant.fixture.js'

it('deduplicates concurrent original and recovered same-UUID chat after a genuine absent check', async () => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '我们聊一下' })
  expect(await f.service.status('a', input.id, input.epoch)).toEqual({ text: '', absent: true })
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  f.post.mockImplementationOnce(async () => { await waiting; return receipt('收到。') })
  const first = f.service.execute('a', input)
  await vi.waitFor(() => expect(f.post).toHaveBeenCalledOnce())
  const pending = (await f.view()).turns.find(row => row.id === input.id)
  expect(pending).toMatchObject({ pending: true, activity: { kind: 'thinking' } })
  expect(pending?.modelReadAt).toBeUndefined()
  // The original request reached the server just after the client checked
  // absent, while the recovery sends exactly the original command again.
  const duplicate = f.service.execute('a', input)
  release()
  await Promise.all([first, duplicate])
  await f.boot().execute('a', input)
  expect(f.post).toHaveBeenCalledOnce()
  expect(f.store.read().charges).toHaveLength(1)
  const turns = (await f.view()).turns.filter(row => row.id === input.id)
  expect(turns).toHaveLength(1)
  expect(turns[0].modelReadAt).toBeTruthy()
  expect(turns[0].pending).toBeUndefined()
})
