import { z } from 'zod'

export const displayFields = ['theme', 'bodyFont', 'fontSize', 'lineHeight', 'contentWidth',
  'reducedMotion', 'autoFollow', 'fullscreenEnabled'] as const
export type DisplayField = typeof displayFields[number]
export const modeFields = ['perspective', 'creativeFreedom'] as const
const settings = [...displayFields, ...modeFields] as const
export type InkDeviceField = typeof settings[number]

export const deviceOutcome = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('undone'), fields: z.array(z.enum(settings)).min(1).max(settings.length) }),
  z.strictObject({ status: z.enum(['missing', 'conflict', 'busy', 'failed', 'window']) }),
])
export type InkDeviceOutcome = z.infer<typeof deviceOutcome>
export type DeviceUndo = { field?: InkDeviceField; explicit: boolean }

const undoFields: [InkDeviceField, RegExp][] = [
  ['theme', /^(?:界面)?(?:主题|配色)(?:模式|颜色)?$/u],
  ['fontSize', /^(?:正文)?(?:字号|字体大小|文字大小)$/u],
  ['bodyFont', /^(?:正文)?字体$/u],
  ['lineHeight', /^(?:正文)?(?:行距|行高|行间距)$/u],
  ['contentWidth', /^(?:正文|编辑区|版心|内容区|编辑器)?宽度$/u],
  ['reducedMotion', /^(?:减少)?(?:动态效果|动画|动效)$/u],
  ['autoFollow', /^(?:正文)?自动(?:追踪|跟随)(?:正文)?$/u],
  ['fullscreenEnabled', /^(?:沉浸式?)?全屏(?:模式)?$/u],
  ['perspective', /^工作模式$/u],
  ['creativeFreedom', /^(?:当前窗口的?)?创作模式$/u],
]
const preceding = /^(?:刚才|刚刚|刚|上一次|上次|最近一次|上一条|上一步|最后一次|之前)(?:你|我)?(?:帮我|替我)?的?/u
const change = /^(?:修改|改动|调整|改|变更|更改|切换|设置)(?:过|好|了)?的?/u
const local = /^(?:这台设备|当前设备|本机|本地|设备|本窗口|当前窗口|界面|外观|排版)的?/u

function scope(raw: string, anchored: boolean): DeviceUndo | undefined {
  const previous = preceding.test(raw)
  let subject = raw.replace(preceding, '').replace(/^对/u, '')
  if (change.test(subject) && !/^(?:设置|设置修改|设置调整|设置改动)$/u.test(subject)) subject = subject.replace(change, '')
  const device = local.test(subject)
  subject = subject.replace(local, '').replace(/^创作区的?/u, '')
  const name = subject.replace(/(?:的?(?:设置|偏好))?(?:的?(?:修改|调整|改动|更改|变更|切换))?$/u, '')
  if (!name) {
    if (!device && !previous) return
    return { explicit: device }
  }
  const field = undoFields.find(([, pattern]) => pattern.test(name))?.[0]
  if (field && (previous || anchored)) return { field, explicit: true }
}

// Deliberately separate "恢复默认" from restoring a specific recent change.
// Quotes, conditions, references to arbitrary operations and extra clauses
// are never treated as authority to undo local edits.
export function deviceUndoRequest(text: string): DeviceUndo | undefined {
  if (text.length > 96 || /[\r\n\p{Cf}]/u.test(text)) return
  const raw = text.normalize('NFKC').replace(/\s+/gu, '').replace(/^小墨[,:]?/u, '')
    .replace(/(?:谢谢你?|吧|啦|呀|哦|[。!~])+$/u, '')
    .replace(/^(?:请你?|帮我|替我|麻烦你?|我想|我要|把|将)+/u, '')
  const prefix = /^(?:撤销|撤回|还原|取消)(?:一下)?(.+)$/u.exec(raw)
  if (prefix) {
    if (/^(?:取消|撤回)/u.test(raw) && (!preceding.test(prefix[1]) || !/(?:设置|调整|修改|改动|变更|更改|偏好)/u.test(prefix[1]))) return
    if (preceding.test(prefix[1]) && !prefix[1].replace(preceding, '') && prefix[1] !== '上一步') return
    return scope(prefix[1], true)
  }
  const previous = /^(?:恢复|还原|改回|调回|换回|切回)(?:到|成)?((?:刚才|刚刚|上次|上一次|之前).+)$/u.exec(raw)
  if (previous) return scope(previous[1], false)
  const back = /^(.+?)(?:撤销|还原|恢复原样|改回去|调回去|换回去|切回去|(?:恢复|调回|改回|切回|换回)(?:到|成)?(?:之前|原来|刚才)(?:的?(?:样子|设置|状态))?)$/u.exec(raw)
  if (back) return scope(back[1], true)
}
