import { expect, it, vi } from 'vitest'
import { command, fixture } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { queue } from './ink-assistant-personal.fixture.js'

// Exercise discovery, operation review, journal and replay. The private
// service boundary returns synthetic receipts, never account data.
const model = { task: 'main', scope: 'global' }
const cases = [
  ['writing_model_get', model, '查看全局主助手配置', 'ok', 'inspect'],
  ['writing_model_change', { ...model, effort: 'high' }, '预览全局主助手高推理设置', 'pending', 'change'],
  ['craft_list', { shelf: 'skill', bookTitle: '潮汐表' }, '查看《潮汐表》的技能', 'ok', 'shelf'],
  ['craft_toggle', { shelf: 'skill', bookTitle: '潮汐表', name: '校时', enable: true }, '为《潮汐表》预览启用校时', 'pending', 'toggle'],
  ['style_sample', { bookTitle: '潮汐表', orders: [1, 2] }, '从《潮汐表》前两章提取文笔', 'pending', 'sample'],
  ['style_study', { bookTitle: '潮汐表', name: '雨夜' }, '预览学习《潮汐表》的雨夜文笔', 'pending', 'study'],
  ['writing_memory_list', {}, '查看写作助手记忆', 'ok', 'list'],
  ['writing_memory_save', { text: '偏好短句' }, '写作助手跨作品记住偏好短句', 'ok', 'save'],
  ['writing_memory_toggle', { enabled: false }, '关闭写作助手全局记忆', 'pending', 'toggle'],
  ['writing_memory_clear', {}, '预览清空写作助手全局记忆', 'pending', 'clear'],
  ['community_unread', {}, '站内未读数是多少？', 'ok', 'summary'],
  ['community_mark_read', { area: 'inbox', target: 'all' }, '把收件箱里的全部通知标记为已读', 'ok', 'mark'],
] as const

it.each(cases)('preserves the private %s receipt under a duplicate request', async (name, args, text, state, expected) => {
  const f = fixture()
  await f.adopt()
  const reply = { text: '合成私有结果' }
  const dispatch = vi.fn()
  const offer = (owner: string, ref: { turnId: string; now: number }, kind: string, stage: string) => ({
    reply: { ...reply, component: { kind } },
    offer: { version: 1, owner, turnId: ref.turnId, deadline: ref.now + 60000, stage },
  })
  Object.assign(f.studio, {
    authorModel: async (owner: string, req: { kind: string }, ref: { turnId: string; now: number }) => {
      dispatch(owner, req.kind)
      return req.kind === 'inspect' ? { reply, inspected: true } : offer(owner, ref, 'authorModel', 'apply')
    },
    craft: async (owner: string, req: { kind: string }, ref: { turnId: string; now: number }) => {
      dispatch(owner, req.kind)
      return req.kind === 'shelf' ? { reply, offer: { stage: 'page', command: req } } : offer(owner, ref, 'craft', 'preview')
    },
    memoryAccess: async () => ({ version: 1, epoch: 0, ask: false }),
    globalMemory: async (owner: string, req: { command: { action: string } }, now: number) => {
      const { action } = req.command
      dispatch(owner, action)
      if (action === 'save') return { text: reply.text, changed: true }
      if (action === 'list') return { text: reply.text, access: { version: 1, epoch: 0, approved: false },
        state: { owner, list: { version: 1, refs: [], page: 1, archived: false } } }
      const id = crypto.randomUUID()
      return { text: reply.text, state: { owner, pending: { at: now, id, command: req.command, phase: 'apply' } }, confirm: { id } }
    },
    communityRead: async (owner: string, req: { action: string }) => {
      dispatch(owner, req.action)
      return { reply, changed: req.action === 'mark' }
    },
  })
  if (name === 'writing_memory_save' || name === 'community_mark_read') directReview(f, { name, args })
  queue(f, name, args)
  const cmd = command({ kind: 'chat', text })
  await f.service.execute('a', cmd)
  await f.boot().execute('a', cmd)
  expect(dispatch.mock.calls).toEqual([['a', expected]])
  const row = f.store.read().entries.get(cmd.id)!
  expect(row.tools?.steps.at(-1)).toMatchObject({ name, state })
  expect(row.noArchive).toBe(true)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(JSON.stringify(f.model.prepare.mock.calls.map(([draft]) => draft.messages))).not.toContain(reply.text)
})

it('cancels a verified private community preview once after reopening and never sends it', async () => {
  const f = fixture()
  await f.adopt()
  const actions: string[] = []
  Object.assign(f.studio, { communitySend: async (owner: string, req: { kind: string }, ref: { turnId: string; now: number }) => {
    actions.push(req.kind)
    if (req.kind === 'cancel') return { reply: { text: '预览取消' }, choice: 'cancelled' }
    return {
      offer: { version: 1, owner, turnId: ref.turnId, deadline: ref.now + 60000, draft: { destination: { kind: 'post' } } },
      reply: { text: '预览', component: { kind: 'communitySend' } },
    }
  } })
  queue(f, 'community_send_preview', { destination: 'post', content: '潮水退了。' })
  await f.say('发一条帖子：潮水退了。')
  expect(actions).toEqual(['preview'])
  queue(f, 'community_send_cancel')
  const cmd = command({ kind: 'chat', text: '取消这条预览。' })
  await f.boot().execute('a', cmd)
  await f.boot().execute('a', cmd)
  expect(actions).toEqual(['preview', 'cancel'])
  expect(f.store.read().entries.get(cmd.id)?.tools?.steps.at(-1)).toMatchObject({ name: 'community_send_cancel', state: 'ok' })
})
