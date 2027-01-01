import type { InkLink } from '../../../shared/contracts/ink-assistant'

type Page = Extract<InkLink, { kind: 'settings' }>['page']
type Target = { to: string; label: string; aliases: string[]; sessionId?: string }
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,64}$/u.test(value)
const documents = ['chapter', 'plan', 'memory'] as const
export type InkDocument = { kind: typeof documents[number]; id: string }

export function inkDocument(params: URLSearchParams): InkDocument | undefined {
  const keys = documents.filter(key => params.has(key))
  if (keys.length !== 1 || params.getAll(keys[0]).length !== 1) return
  const id = params.get(keys[0])
  if (validId(id)) return { kind: keys[0], id }
}
const plain = (value: unknown) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 240) : ''

const settings: Record<Page, [string, string, ...string[]]> = {
  personalization: ['personalization', '个性化设置', '个性化'],
  security: ['/account/profile#security', '账号安全', '账户安全', '登录与安全'],
  usage: ['/account/usage', '使用情况', '用量页', '创作区用量', '用量设置'],
  cards: ['/account/usage#reset-cards', '重置卡'],
  subscription: ['/plan', '订阅套餐', '套餐页', '升级套餐'],
  packs: ['/packs', '购买额度', '额度包'],
  styles: ['styles', '文笔库'],
  skills: ['skills', '技能', '技能页', '技能管理'],
  memory: ['memory', '全局记忆', '已保存的记忆'],
  model: ['models', '模型设置', '模型选择', '创作模型', '写作模型'],
  'model-assignments': ['model-assignments', '模型分工', '写作模型', '推理强度'],
  appearance: ['appearance', '外观设置', '外观'],
  permissions: ['permissions', '权限规则', '自定义权限'],
  archive: ['archives', '归档', '已归档'],
  profile: ['profile', '个人资料', '公开资料'],
  'work-memory': ['work-memory', '作品记忆', '记忆中心', '创作记忆'],
  cover: ['cover', '作品封面', '封面设置'],
  meta: ['meta', '作品信息', '作品资料'],
  export: ['export', '导出选项', '一键导出'],
  'import-history': ['import-history', '导入记录', '导入历史'],
  invite: ['invite', '邀请好友', '邀请奖励'],
  companion: ['companion', '智能伙伴', '伙伴设置', '小墨设置'],
}

export function studioDestination(value: string | null) {
  switch (value) {
    case 'cover': case 'meta': case 'export': case 'invite': case 'import-history':
      return { surface: value } as const
    case 'styles': case 'skills': case 'work-memory':
      return { panel: value } as const
    case 'permissions': case 'memory':
      return { section: 'personalization', focus: value } as const
    case 'global-model-assignments':
      return { section: 'model-assignments', focus: 'global-models' } as const
    case 'model-assignments': case 'personalization': case 'appearance': case 'models': case 'archives': case 'profile': case 'companion':
      return { section: value } as const
  }
}

// Only server-provided references are actionable. Neither assistant text nor
// a label can provide a URL, router state, or a command to create a session.
export function inkDestination(link: InkLink, pathname = '', legacy = false): Target | undefined {
  if (!link || typeof link !== 'object') return
  if (link.kind === 'workFile') return
  const supplied = plain(link.label)
  const target = (to: string, label: string, aliases: string[] = [], sessionId?: string) =>
    ({ to, label: supplied || label, aliases: [...new Set([supplied, label, ...aliases].filter(Boolean))], sessionId })
  if (link.kind === 'settings') {
    if (typeof link.page !== 'string' || !Object.prototype.hasOwnProperty.call(settings, link.page) ||
      link.novelId !== undefined && !validId(link.novelId)) return
    const [key, label, ...aliases] = settings[link.page]
    if (key.startsWith('/')) return target(key, label, aliases)
    const novelId = link.novelId ?? /^\/studio\/novel\/([\w-]{1,64})\/?$/u.exec(pathname)?.[1]
    if (!novelId && (studioDestination(key)?.surface || key === 'work-memory')) return
    const studio = novelId ? '/studio/novel/' + novelId : '/studio'
    if (link.page === 'memory' && link.novelId) return target(studio + '?settings=work-memory', '记忆中心', ['作品记忆'])
    if (link.page === 'model-assignments' && !link.novelId) return target(studio + '?settings=global-model-assignments', label, aliases)
    return target(studio + '?settings=' + key, label, aliases)
  }
  const title = plain(link.title)
  if (link.kind === 'post') {
    if (!validId(link.postId) || link.commentId !== undefined && !validId(link.commentId)) return
    return target('/post/' + link.postId + (link.commentId ? '?commentId=' + link.commentId : ''),
      title || (link.commentId ? '查看评论' : '查看帖子'))
  }
  if (link.kind === 'message') {
    if (link.conversationId !== undefined && !validId(link.conversationId) ||
      link.messageId !== undefined && (!link.conversationId || !validId(link.messageId))) return
    return target('/messages?preview=ink' + (link.conversationId ? '&conversationId=' + link.conversationId : '') +
      (link.messageId ? '&messageId=' + link.messageId : ''), title || '消息中心')
  }
  if (link.kind === 'notification') {
    if (link.source !== 'personal' && link.source !== 'announcement' ||
      link.notificationId !== undefined && !validId(link.notificationId)) return
    return target('/messages?preview=ink&inbox=' + link.source + (link.notificationId ? '&notificationId=' + link.notificationId : ''),
      title || (link.source === 'personal' ? '个人通知' : '站内公告'))
  }
  // Early task result components sometimes carry segmented references. Keep
  // encoding the entire value into one segment, only for those old results.
  const id = (value: unknown): value is string => validId(value) || legacy && typeof value === 'string' &&
    value.length <= 64 && /^[\w-]+(?:\/[\w-]+)+$/u.test(value)
  if (!id(link.novelId)) return
  const path = '/studio/novel/' + encodeURIComponent(link.novelId)
  const label = title?.startsWith('《') ? title : '《' + title + '》'
  const aliases = title ? [...new Set([title, label, '「' + title + '」'])] : []
  switch (link.kind) {
    case 'book':
      return target(path, title ? '《' + title + '》' : '查看作品', aliases)
    case 'chapter': case 'plan': case 'memory': {
      const value = link.kind === 'chapter' ? link.chapterId : link.kind === 'plan' ? link.planId : link.memoryId
      if (!id(value) || link.sessionId !== undefined && (!validId(link.sessionId) || link.sessionId === 'new')) return
      const session = link.sessionId ? '&session=' + link.sessionId : ''
      const fallback = link.kind === 'chapter' ? '打开章节' : link.kind === 'plan' ? '打开计划' : '查看作品记忆'
      return target(path + '?' + link.kind + '=' + encodeURIComponent(value) + session,
        title ? label : fallback, aliases, link.sessionId)
    }
    case 'session':
      if (id(link.sessionId) && link.sessionId !== 'new') {
        return target(path + '?session=' + encodeURIComponent(link.sessionId), title ? '「' + title + '」' : '查看会话', aliases, link.sessionId)
      }
  }
}
