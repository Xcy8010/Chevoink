import type { InkTarget } from '../../../shared/contracts/ink-assistant.js'
import type { StudioBridge } from './workspace.js'
type Resolution = { target: InkTarget; newSession?: true } | { text: string; options?: InkTarget[] }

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
    if (matches.length > 1 && !input.fresh && !input.current) return { text: '有多个同名会话。', options: matches }
    if (matches.length !== 1 || input.fresh || matches[0].title !== input.session ||
        novelId && novelId !== matches[0].novelId || input.current && input.sessionId !== matches[0].sessionId) {
      return { text: matches.length ? '有重名的会话。请带上作品名再告诉我。' : '没找到这个会话，能核对一下名字吗？' }
    }
    return { target: matches[0] }
  }
  if (!novelId) return { text: '这次要处理哪本书？' }
  if (!input.fresh) {
    if (input.novelId === novelId && input.sessionId) {
      const target = await studio.target(owner, novelId, input.sessionId)
      return target ? { target } : { text: '刚才的会话已经不能用了。换哪个会话？' }
    }
    const targets = await studio.lookup(owner, undefined, novelId)
    if (targets.length > 1) return { text: '这本书有几个会话。要用哪个？', options: targets }
    if (targets[0]) return { target: targets[0] }
    return { text: '该作品暂无会话，可用 fresh 创建新会话。' }
  }
  const target = await studio.newTarget(owner, novelId, input.prompt)
  return target && target.novelId === novelId ? { target, newSession: true } : { text: '这本书暂时不能开新会话。' }
}
