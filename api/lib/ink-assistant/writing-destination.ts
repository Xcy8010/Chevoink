import { randomUUID } from 'node:crypto'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { addressedText, requestsWritingAttachments } from '../../../shared/ink-work-intent.js'
import type { InkAction, InkReply, InkTarget } from '../../../shared/contracts/ink-assistant.js'
import type { Delivery } from './store.js'
import type { StudioBridge } from './workspace.js'
import { sensitiveOrder } from './work-orders.js'
import { creationRequest, initializeDraft } from './writing-admission.js'

type Chat = Extract<InkAction, { kind: 'chat' }>
type Resolution = { target: InkTarget; newSession?: true } | { text: string }

// A book or conversation name is always resolved in the signed-in author's
// visible library. A stale selection never silently creates a replacement.
export async function resolveWritingDestination(studio: StudioBridge, owner: string, input: {
  book?: string; session?: string; novelId?: string; sessionId?: string; current?: boolean; fresh?: boolean; prompt: string
}): Promise<Resolution> {
  const ids = input.book ? await studio.booksNamed(owner, input.book) : undefined
  if (ids && ids.length !== 1) return { text: ids.length ? '有几本书同名。请在想处理的那本书里告诉我。' : '作品里没找到这个书名，能核对一下吗？' }
  const novelId = ids?.[0] ?? (!input.session ? input.novelId : undefined)
  if (input.current && (!input.sessionId || !input.novelId || input.fresh || input.novelId !== novelId)) {
    return { text: '想交给哪个会话？告诉我会话名，或者从要处理的会话里发给我。' }
  }
  if (input.session) {
    const matches = await studio.lookup(owner, input.session, novelId)
    if (matches.length !== 1 || input.fresh || input.current && input.sessionId !== matches[0].sessionId) {
      return { text: matches.length ? '有重名的会话。请带上作品名再告诉我。' : '没找到这个会话，能核对一下名字吗？' }
    }
    return { target: matches[0] }
  }
  if (!novelId) return { text: '这次要处理哪本书？把书名放在《》里告诉我吧。' }
  if (!input.fresh) {
    if (input.novelId === novelId && input.sessionId) {
      const target = await studio.target(owner, novelId, input.sessionId)
      return target ? { target } : { text: '刚才的会话已经不能用了。换哪个会话？' }
    }
    const targets = await studio.lookup(owner, undefined, novelId)
    if (targets.length > 1) return { text: '这本书有几个会话。要用哪个？把会话名放在「」里告诉我就行。' }
    if (targets[0]) return { target: targets[0] }
  }
  const target = await studio.newTarget(owner, novelId, input.prompt)
  return target && target.novelId === novelId ? { target, newSession: true } : { text: '这本书暂时不能开新会话。' }
}

export async function attachedOrder(studio: StudioBridge, owner: string, action: Chat, sender: string): Promise<Delivery | InkReply> {
  const text = addressedText(action.text, sender)
  if (!action.attachments?.length || !studio.bindAttachments || action.replyTo || action.image || action.document || action.drawing ||
      action.deviceCheck || action.coverQuestionId || sensitiveOrder(text) || !requestsWritingAttachments(text)) {
    return { text: '这份原件还没交给写作会话。请告诉我交给哪个会话、要处理什么。' }
  }
  const { masked, quoted } = maskAuthorQuotations(text)
  const names = quoted.filter(item => item.kind === 'quotation' &&
    /(?:会话|对话|交给|发给|转交给|让|窗口|派给)\s*$/u.test(text.slice(0, item.start)))
  const title = quoted.find(item => item.kind === 'title')
  const session = names[0] && text.slice(names[0].contentStart, names[0].contentEnd).trim()
  const book = title && text.slice(title.contentStart, title.contentEnd).trim()
  if (names.length > 1 || names.length && !session || title && !book || !book && /(?:导入|录入|写入)(?:到|至)?(?!这本|本书|当前|原稿|文档|文件|附件|[，,。！!、；;\s]|$)[\p{L}\p{N}]{2}/u.test(masked)) {
    return { text: '请把要用的书名放在《》里，会话名放在「」里。' }
  }
  let draft: Delivery
  if (creationRequest(action.text, sender)) {
    if (session) return { text: '是新建作品，还是把附件交给已有会话？' }
    draft = initializeDraft(action.text, sender)
  } else {
    const resolution = await resolveWritingDestination(studio, owner, {
      book, session, novelId: action.novelId, sessionId: action.sessionId, prompt: action.text,
      current: /(?:这个|当前的?|原来?的?)(?:写作|创作|任务)?(?:会话|窗口|对话)/u.test(masked),
      fresh: /(?:新开|另开|单独开|新建|创建)(?:一?[个条])?(?:新的?)?(?:写作|创作|任务)?(?:会话|窗口|对话)/u.test(masked),
    })
    if ('text' in resolution) return resolution
    draft = { mode: 'delegate', protocol: 1, prompt: action.text, sender, ...resolution, queueId: randomUUID() }
  }
  const attachments = await studio.bindAttachments(owner, action.attachments)
  if (!attachments?.length) return { text: '有份原件已经无法读取，任务还没发出。请重新选择文件。' }
  return { ...draft, attachments }
}
