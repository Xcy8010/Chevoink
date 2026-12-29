import { expect } from 'vitest'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

// Even an over-eager model cannot authorize its own purchase, including
// on the follow-up to an unanswered image question.
export async function noImagePurchase(text: string, previous?: { request: string; shape: string }) {
  for (const question of previous ? [undefined, previous] : [undefined]) {
    const f = fixture()
    await f.adopt()
    if (question) {
      f.post.mockResolvedValueOnce(receipt('想画什么？'))
      await f.say(question.request)
    }
    queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'new', shape: question?.shape ?? 'square' })]])
    const req = command({ kind: 'chat', text })
    const reply = await f.service.execute('a', req)
    if (reply.component?.kind === 'action') await f.act({ kind: 'actionCancel', offerId: req.id })
    await f.boot().execute('a', req)
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.store.read().account.drawing).toBeUndefined()
  }
}

export async function imageApproval(text: string, shape: string, question?: string) {
  const f = fixture()
  await f.adopt()
  if (question) {
    f.post.mockResolvedValueOnce(receipt('想画什么？'))
    await f.say(question)
  }
  queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'new', shape })]])
  const req = command({ kind: 'chat', text })
  expect((await f.service.execute('a', req)).component?.kind).toBe('action')
  expect(f.pictures.draw).not.toHaveBeenCalled()
  await f.act({ kind: 'actionConfirm', offerId: req.id })
  expect(f.pictures.draw).toHaveBeenCalledOnce()
  expect(f.pictures.draw.mock.calls[0][1].shape).toBe(shape)
}
