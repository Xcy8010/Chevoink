import { isDeepStrictEqual } from 'node:util'
import { addressedText } from '../../../shared/ink-work-intent.js'
import type { InkAction, InkReply, InkTarget } from '../../../shared/contracts/ink-assistant.js'
import type { Delivery, RecordEntry } from './store.js'
import { resumeIntent } from './resume-intent.js'
import type { StudioBridge } from './workspace.js'

type Chat = Extract<InkAction, { kind: 'chat' }>
type Choice = NonNullable<RecordEntry['targetQuestion']>
type Selection = { pending: Choice; options: InkTarget[] }
type Resolution = { reply: InkReply; selection?: Choice } | { delivery: Delivery }

const noTarget = { reply: { text: '想接手哪个会话？告诉我作品名和会话名就行。' } }
const status = {
  running: '这项任务还在执行，进度在原会话里。',
  queued: '这项任务已经在排队了，我没有再发一遍。',
  completed: '原任务已经完成了，可以直接看结果。',
  ended: '这项任务已经由作者结束了。',
  question: '还有一个问题等你回答，原会话里可以看到。',
  approval: '有一步等你确认，我先不往下做。',
  attention: '这个中断点需要在原会话里核对，我还没有重新启动。',
}

export async function resumeOffered(studio: StudioBridge, owner: string, prior: RecordEntry,
  chat: Chat, entry: RecordEntry, sender: string): Promise<Resolution | undefined> {
  const offer = prior.resumeOffer
  if (!offer || !/^(?:请你?|帮我|那就)?(?:继续|接着|接续|恢复)(?:之前的|这个|上次的?|原来?的?)?(?:任务|会话|断点|进度)(?:吧|继续|做完)?[。！!]*$/u.test(addressedText(chat.text, sender))) return
  const { target, point } = offer
  const actual = await studio.target(owner, target.novelId, target.sessionId)
  if (!actual || !isDeepStrictEqual(actual, target) ||
      !isDeepStrictEqual(point, await studio.resumeCandidate?.(owner, actual))) {
    return { reply: { text: '任务进度刚有变化，这次没恢复。请先核对原会话。' } }
  }
  entry.targetFrom = prior.turn.id
  return { delivery: { target, prompt: chat.text, mode: 'delegate', sender, resume: point, queueId: entry.turn.id } }
}

export async function takeover(studio: StudioBridge, owner: string, chat: Chat, entry: RecordEntry,
  sender: string, last?: InkTarget, choice?: Selection): Promise<Resolution | undefined> {
  const pending = choice?.pending
  if (pending && (pending.kind !== 'delegate' || !pending.resume)) return
  const prompt = pending ? pending.text : chat.text
  const request = resumeIntent(addressedText(prompt, sender))
  if (!request) return
  if (request.inspectOnly) {
    const tools = ['task_context_list']
    if (!await studio.accountAllowed(owner, tools)) return { reply: { text: '请先在创作区权限里允许查看任务列表。',
      links: [{ kind: 'settings', page: 'permissions' }] } }
    entry.readTools = tools
  }
  if (request.needsSupplement) return { reply: { text: '这句还带了新要求。请在原会话里连同补充一起发送，我先不恢复。' } }
  let options: InkTarget[]
  let book = pending?.novelId
  if (choice) options = choice.options
  else {
    if (request.book) {
      const ids = await studio.booksNamed(owner, request.book)
      if (ids.length !== 1) return { reply: { text: ids.length ? '有同名作品。请在要恢复的任务会话里告诉我。' : '没有找到你说的作品。' } }
      book = ids[0]
    }
    if (request.scope === 'current') {
      if (!chat.sessionId || !chat.novelId || book && book !== chat.novelId) return noTarget
      const here = await studio.target(owner, chat.novelId, chat.sessionId)
      options = here ? [here] : []
    } else if (request.scope === 'previous' && last && (!book || book === last.novelId)) {
      options = [last]
    } else {
      // Named sessions are resolved across all works. The open book is
      // not permission to substitute its active task for a homonym.
      if (!request.title && !book && request.scope === 'unspecified') return noTarget
      options = await studio.lookup(owner, request.title, book)
    }
  }
  if (!options.length) return { reply: { text: '没找到这个任务会话，再看一眼会话名吧。' } }
  if (options.length > 1) {
    return { reply: { text: '你说的是哪个会话？', component: { kind: 'target', options } },
      selection: { kind: 'delegate', text: prompt, resume: true, novelId: book, inspectOnly: request.inspectOnly } }
  }
  const selected = options[0]
  const target = await studio.target(owner, selected.novelId, selected.sessionId)
  if (!target || target.title !== selected.title || target.novelTitle !== selected.novelTitle ||
      request.book && request.book !== target.novelTitle || request.title && request.title !== target.title) return noTarget
  const point = await studio.resumeCandidate?.(owner, target)
  if (point === 'missing') return { reply: { text: '这个会话里没找到可接手的任务。' } }
  entry.scope = target.novelId
  if (!point || typeof point === 'string' || request.inspectOnly) {
    entry.sessionReference = { novelId: target.novelId, sessionId: target.sessionId }
    if (point && typeof point !== 'string' && request.inspectOnly) entry.resumeOffer = { target, point }
    const text = typeof point === 'string' ? status[point] : point
      ? '「' + target.title + '」有保存的进度。要从这里继续，回复“继续原任务”就行。' : status.attention
    return { reply: { text, component: { kind: 'session', sessionId: target.sessionId, novelId: target.novelId } } }
  }
  return { delivery: { target, prompt, mode: 'delegate', sender, resume: point, queueId: entry.turn.id } }
}
