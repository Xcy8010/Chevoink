import { z } from 'zod'
import { CREATIVE_FREEDOM_LABELS } from './contracts/agent-window-configuration.js'
import { deviceOutcome, deviceUndoRequest, type DeviceUndo, type DisplayField } from './ink-device-settings-undo.js'

export { deviceUndoRequest }
export type { DisplayField, InkDeviceField, InkDeviceOutcome } from './ink-device-settings-undo.js'

const fontSizes = [15, 16, 18] as const
const heights = [1.65, 1.8, 2] as const
const widths = [720, 880, 1040] as const
const windowResult = z.union([
  z.strictObject({ perspective: z.enum(['work', 'ide']) }),
  z.strictObject({ creativeFreedom: z.enum(['stable', 'balanced', 'bold']) }),
  z.strictObject({ perspective: z.enum(['work', 'ide']), creativeFreedom: z.enum(['stable', 'balanced', 'bold']) }),
  z.strictObject({ issue: z.enum(['missing', 'busy', 'disabled', 'changed', 'unverified', 'temporary']) }),
])
export type InkWindowResult = z.infer<typeof windowResult>
export type InkWindowRequest =
  | { field: 'perspective'; value?: 'work' | 'ide' }
  | { field: 'creativeFreedom'; value?: keyof typeof CREATIVE_FREEDOM_LABELS }
  | { field: 'clarify'; choice: 'work' | 'writing' | 'both' }

// Only values exposed by Studio's settings. Native shells do not expose the
// browser's fullscreen preference. No device identifier or account fields.
export const inkDeviceState = z.strictObject({
  theme: z.enum(['system', 'light', 'dark']),
  bodyFont: z.enum(['sans', 'serif']),
  fontSize: z.literal(fontSizes),
  lineHeight: z.literal(heights),
  contentWidth: z.literal(widths),
  reducedMotion: z.boolean(),
  autoFollow: z.boolean(),
  fullscreenEnabled: z.boolean().optional(),
  window: windowResult.optional(),
  undoOf: z.uuid().optional(),
  modified: z.literal(true).optional(),
  outcome: deviceOutcome.optional(),
})
export type InkDeviceState = z.infer<typeof inkDeviceState>
type Field = DisplayField
export type InkModeAction = Exclude<InkWindowRequest, { field: 'clarify' }>
type Value = Required<InkDeviceState>[Field]
type Edit = { key: Field; value?: Value; step?: number }
export type DisplayPatch = Partial<Pick<InkDeviceState, Field>>
type Settings = { facts: Record<string, unknown>; patch?: DisplayPatch; modes?: InkModeAction[]; undo?: DeviceUndo }

const names = {
  theme: '主题', bodyFont: '正文字体', fontSize: '正文字号', lineHeight: '行间距', contentWidth: '编辑器宽度',
  reducedMotion: '减少动态效果', autoFollow: '正文自动追踪', fullscreenEnabled: '沉浸全屏',
}
const defaults: Required<Pick<InkDeviceState, Field>> = {
  theme: 'system', bodyFont: 'sans', fontSize: 16, lineHeight: 1.8, contentWidth: 880,
  reducedMotion: false, autoFollow: true, fullscreenEnabled: false,
}
const choices = {
  theme: '跟随系统、浅色或深色', bodyFont: '系统字体或宋体', fontSize: '15、16 或 18px', lineHeight: '1.65、1.8 或 2',
  contentWidth: '专注（720px）、均衡（880px）或宽屏（1040px）', reducedMotion: '开启或关闭', autoFollow: '开启或关闭', fullscreenEnabled: '开启或关闭',
}
const fields: [Field, RegExp][] = [
  ['theme', /^(?:界面主题|主题模式|颜色模式|主题颜色|配色模式|主题|配色)/u],
  ['fontSize', /^(?:正文字体大小|正文文字大小|正文字号|文字大小|字体大小|字号)/u],
  ['bodyFont', /^(?:正文字体|字体)/u],
  ['lineHeight', /^(?:正文)?(?:行间距|行距|行高)/u],
  ['contentWidth', /^(?:编辑器|编辑区|正文|写作区|版心|内容区?)?宽度/u],
  ['reducedMotion', /^(?:减少动态效果|减少动效|减少动画|减少动态|动态效果|动效|动画)/u],
  ['autoFollow', /^(?:正文(?:自动)?(?:追踪|跟随|跟踪)|自动(?:追踪|跟随|跟踪)(?:正文)?)/u],
  ['fullscreenEnabled', /^(?:沉浸式?全屏(?:模式)?|全屏模式|全屏)/u],
]
const theme = { system: '跟随系统', light: '浅色', dark: '深色' }
const width = { 720: '专注', 880: '均衡', 1040: '宽屏' }
function describe(key: Field, state: InkDeviceState) {
  if (key === 'theme') return theme[state.theme]
  if (key === 'bodyFont') return state.bodyFont === 'serif' ? '宋体' : '系统字体'
  if (key === 'fontSize') return state.fontSize + 'px'
  if (key === 'lineHeight') return String(state.lineHeight)
  if (key === 'contentWidth') return width[state.contentWidth] + '（' + state.contentWidth + 'px）'
  return state[key] === undefined ? '当前客户端不提供此选项' : state[key] ? '开启' : '关闭'
}

const scope = /^(?:我的|当前的?|现在的?|目前的?|本机的?|创作区的?|工作区的?|墨域的?|studio的?|设置里的?|界面的?)+/iu
const request = /^(?:请你?|麻烦你?|帮我|替我|给我|我想要?|我要|帮忙|把|将|再)+/u
const change = /^(?:切换|切|修改|更换|更改|更正|调整|设置|设定|改|换|调|设|选择|选|使用|用)(?:一下)?(?:为|成|到|至|回)?/u
const toggle = /^(开启|打开|启用|开|关闭|关掉|关上|禁用|关)$/u
const split = /(?:[,、;。]|然后|并且|同时|以及|还有|并|和|跟(?!随)|与)+/u

function field(text: string) {
  for (const [key, pattern] of fields) {
    const match = pattern.exec(text)
    if (match) return { key, name: match[0], arg: text.slice(match[0].length) }
  }
}

// An incomplete display request still belongs to the editor preferences.
export function isBodyDisplayRequest(text: string) {
  const subject = text.replace(/\s/gu, '').replace(request, '').replace(scope, '').replace(change, '')
    .replace(request, '').replace(scope, '').replace(/^正文的/u, '正文')
  return subject.startsWith('正文') && Boolean(field(subject))
}

function lookup(text: string) {
  const keys = new Set<Field>()
  const ask = /^(?:请问|请你?|想知道|能否|能|可以|帮我|麻烦|给我|看一下|查看|查询|查一下|看看|告诉我|说一下|列出|读一下|检查一下|查查|我|现在|当前|目前|正在|本机|创作区|工作区|墨域|studio|界面|使用|用|的|是|什么|多少|哪种|哪个|多大)+/iu
  const end = /^(?:分别|各自|都|各|设置|开关|目前|现在|当前|用的|的|状态|是|为|有没有|开没开|开着|关着|开启|关闭|打开|启用|多少|多大|什么|哪种|哪个|怎样|怎么样|如何|样|了|吗|呢|呀|啊|[?])*$/u
  for (const part of text.split(split)) {
    const item = part.replace(ask, '')
    if (/^(?:外观|显示|正文排版|排版)(?:设置)?(?:是什么|怎么样|如何)?[?]?$/u.test(item)) {
      if (item.startsWith('外观') || item.startsWith('显示')) { keys.add('theme'); keys.add('reducedMotion') }
      for (const name of ['bodyFont', 'fontSize', 'lineHeight', 'contentWidth'] as const) keys.add(name)
      continue
    }
    if (/^(?:设置|偏好)(?:是什么|有哪些|怎么样)?[?]?$/u.test(item) && /(?:本机|创作区|工作区|studio)/iu.test(part)) {
      for (const [name] of fields) keys.add(name)
      continue
    }
    const found = field(item)
    if (!found || !end.test(found.arg)) return
    keys.add(found.key)
  }
  return keys
}

function exact(key: Field, raw: string): Value | undefined {
  if (/^(?:默认(?:值|设置|档|大小)?|初始值)$/u.test(raw)) return defaults[key]
  if (key === 'theme') {
    const value = raw.replace(/(?:模式|主题)$/u, '')
    if (/^(?:深色|暗色|夜间|黑夜|黑色|暗黑|深色系|dark)$/iu.test(value)) return 'dark'
    if (/^(?:浅色|亮色|白天|日间|白色|明亮|light)$/iu.test(value)) return 'light'
    if (/^(?:跟随系统|随系统|系统|自动|system)$/iu.test(value)) return 'system'
  }
  if (key === 'bodyFont') {
    if (/^(?:宋体|衬线字体|serif)$/iu.test(raw)) return 'serif'
    if (/^(?:系统|系统默认|默认|无衬线)(?:字体)?$/u.test(raw)) return 'sans'
  }
  if (key === 'fontSize') {
    const value = raw.replace(/(?:px|像素|号字?)$/iu, '').replace('十五', '15').replace('十六', '16').replace('十八', '18')
    return fontSizes.find(n => value === String(n))
  }
  if (key === 'lineHeight') {
    const value = raw.replace(/倍(?:行距)?$/u, '').replace('一点六五', '1.65').replace('一点八', '1.8').replace(/^(?:二|两)$/u, '2')
    if (/^\d+(?:\.\d+)?$/u.test(value)) return heights.find(n => n === Number(value))
  }
  if (key === 'contentWidth') {
    const value = raw.replace(/(?:px|像素|模式)$/iu, '')
    return widths.find(n => value === width[n] || value === String(n))
  }
}

function scale(key: Field) {
  return key === 'lineHeight' ? heights : key === 'contentWidth' ? widths : fontSizes
}

function adjustment(key: Field, arg: string): Edit | undefined {
  if (key === 'bodyFont') key = 'fontSize'
  if (key !== 'fontSize' && key !== 'lineHeight' && key !== 'contentWidth') return
  const value = arg.replace(/^(?:再|都|稍微|稍|再稍微)+/u, '')
  const options = scale(key)
  if (/^(?:最[大宽高松]|最大档|最宽档)$/u.test(value)) return { key, value: options[options.length - 1] }
  if (/^(?:最[小窄低紧]|最小档|最窄档)$/u.test(value)) return { key, value: options[0] }
  const move = /^(?:调|放|增|变|缩|提|加|拉|扩|降|减|收)?(大|小|宽|窄|高|低|松|紧|多|少|增加|降低|减少|放大|缩小)(?:一?点儿?|一些|一下|([一两二12])(?:档|级|号))?$/u.exec(value)
  if (!move) return
  const up = /^(?:大|宽|高|松|多|增加|放大)$/u.test(move[1])
  return { key, step: (up ? 1 : -1) * (move[2] && /[两二2]/u.test(move[2]) ? 2 : 1) }
}

function edit(part: string, continuation: boolean): Edit | undefined {
  const text = part.replace(request, '').replace(scope, '')
  const before = /^(开启|打开|启用|关闭|关掉|禁用|开|关|恢复默认|恢复|重置|调大|调小|放大|缩小|增大|减小|调高|调低|加宽|缩窄)/u.exec(text)?.[0]
  const verb = before ?? change.exec(text)?.[0] ?? ''
  const subject = text.slice(verb.length).replace(scope, '').replace(/^正文的/u, '正文')
    .replace(/^(?:正文的?)?(?:字|文字)(?!体|号)/u, '正文字号')
    .replace(/^(?:编辑器|编辑区|版心)(?!宽度)/u, '编辑器宽度')
    .replace(/^正文(?!字体)(?=.*(?:宋体|系统字体)$)/u, '正文字体')
  const found = field(subject)
  if (!found) {
    if (!verb) return
    if (/^(?:深色|浅色|暗色|亮色|夜间|白天|日间|暗黑|跟随系统)(?:模式|主题)?$/u.test(subject)) {
      if (/^(?:关闭|禁用|关掉|关)$/u.test(verb)) return { key: 'theme' }
      return { key: 'theme', value: exact('theme', subject) }
    }
    if (/^(?:宋体|系统字体|默认字体)$/u.test(subject)) return { key: 'bodyFont', value: exact('bodyFont', subject) }
    return
  }
  const { name } = found
  const tail = found.arg.replace(/^(?:都|再|给我|帮我|稍微)+/u, '')
  const arg = verb ? tail.replace(change, '').replace(/^(?:为|成|到|至)/u, '') : tail.replace(change, '')
  // “字体调到十八号” is a size request, even for an unsupported preset.
  const key = found.key === 'bodyFont' && /^(?:\d+(?:\.\d+)?|十[一二三四五六七八九]?)(?:px|像素|号字?)?$/iu.test(arg)
    ? 'fontSize' : found.key
  if (/^(?:恢复|重置)(?:到|为|成)?默认(?:值|设置|大小)?$/u.test(tail) ||
      /^(?:恢复|恢复默认|重置)$/u.test(verb) && !tail) return { key, value: defaults[key] }
  if (key === 'reducedMotion' || key === 'autoFollow' || key === 'fullscreenEnabled') {
    if (verb && toggle.test(verb) && arg) return
    const action = arg || verb
    if (key === 'reducedMotion' && name.startsWith('减少') && !action) return { key, value: true }
    if (!toggle.test(action)) return
    const enabled = /^(?:开启|打开|启用|开)$/u.test(action)
    return { key, value: key === 'reducedMotion' && !name.startsWith('减少') ? !enabled : enabled }
  }
  const relative = adjustment(key, before ? before + tail : arg)
  if (relative) return relative
  if (!verb && arg === tail && (!continuation || !arg)) return
  const value = exact(key, arg)
  // An unsupported number or conflicting choice calls for clarification.
  // Never round to a neighbouring preset or execute part of a compound edit.
  if (value === undefined && !/^(?:[\d.]+(?:px|像素|号字?|倍)?|[\u4e00-\u9fa5]{1,8})$/iu.test(arg)) return
  return { key, value }
}

function parse(text: string, state: InkDeviceState, confirmed: boolean): Settings | undefined {
  if (/[“”‘’"'「」『』《》`\r\n]|(?:如果|假如|假设|比如|例如|举例|不要|不用|不是|不想|(?<!分)别|勿|如何改|怎么改|是否|或者|还是)/u.test(text)) return
  let raw = text.normalize('NFKC').replace(/\s+/gu, '').replace(/^小墨[,:]?/u, '')
    .replace(/(?:谢谢你?|吧|啦|呀|哦|[。!~,])+$/u, '')
  if (/^(?:能否|能|可以)帮我/u.test(raw)) raw = raw.replace(/^(?:能否|能|可以)/u, '').replace(/吗[?]?$/u, '')
  const facts: Record<string, unknown> = {}
  if (/[?吗呢]|^(?:请问|想知道|查|我想知道|我想看看|帮我查|查看|请告诉我|告诉我|看看|帮我看|列出|当前|目前|现在)|(?:多少|多大|什么|哪个|如何|怎样|怎么样|开没开)$/u.test(raw)) {
    const keys = lookup(raw.replace(/^我想看看/u, '看看'))
    if (keys?.size) {
      for (const key of keys) facts[names[key]] = describe(key, state)
      return { facts }
    }
    if (/[?吗呢]/u.test(raw)) return
  }
  const edits: Edit[] = []
  const parts = raw.split(split)
  for (const [index, part] of parts.entries()) {
    let item = edit(part, edits.length > 0)
    if (!item && parts[index + 1]) {
      const first = field(part.replace(request, '').replace(scope, ''))
      const next = edit(parts[index + 1], true)
      if (first && !first.arg && next?.step && ['fontSize', 'lineHeight', 'contentWidth'].includes(first.key)) {
        item = { key: first.key, step: next.step }
      }
    }
    if (!item) return
    edits.push(item)
  }
  const patch: Partial<InkDeviceState> = {}
  let issue = ''
  for (const { key, value, step } of edits) {
    const label = names[key]
    if (label in facts) issue = '同一项有多个要求，请先确认要用哪个值。'
    facts[label] = describe(key, state)
    if (state[key] === undefined) issue = '当前客户端不提供' + label + '。'
    else if (step) {
      if (!confirmed) {
        const list: readonly number[] = scale(key)
        const index = list.findIndex(n => n === state[key])
        const next = list[Math.max(0, Math.min(list.length - 1, index + step))]
        Object.assign(patch, { [key]: next })
      }
    } else if (value === undefined) issue = label + '可选' + choices[key] + '。'
    else if (confirmed && state[key] !== value) issue = label + '未切换到指定值。'
    else Object.assign(patch, { [key]: value })
  }
  if (issue) return { facts: { ...facts, 设置结果: '未完成更改。' + issue } }
  if (confirmed) return { facts: { ...facts, 设置结果: '本机设置已确认，以上为实际档位。' } }
  return { facts, patch }
}

const windowScope = /^(?:(?:我?(?:当前|现在|目前)|这个|本|现有)(?:任务窗口|任务|窗口|作品|设备|机)?的?|创作区的?|我的)+/u
const workNames = { work: 'Studio', ide: 'Editor' }
const modeIssues = {
  missing: '未找到当前任务窗口，请先打开要设置的创作任务。',
  busy: '当前窗口还没准备好，请等它载入后再确认。',
  disabled: '当前创作区未启用 Studio，请确认是否使用 Editor。',
  changed: '作品或任务窗口发生变化，无法确认当前设置。请先确认要调整的窗口。',
  unverified: '暂时无法确认设置结果，请先检查当前窗口的写作偏好。',
  temporary: '本次只在当前窗口生效，未能保存到本机。',
}

// Accept only a complete question or an explicit choice. A request for a
// writing style, a quoted example or a reference to another task is not one.
export function windowModeRequest(text: string): InkWindowRequest | undefined {
  if (text.length > 160 || /[\r\n]/u.test(text)) return
  let raw = text.normalize('NFKC').replace(/\s+/gu, '').replace(/^小墨[,:]?/u, '')
    .replace(/(?:谢谢你?|吧|啦|呀|哦|[。!~])+$/u, '')
  if (/^(?:能否|能|可以)帮我/u.test(raw)) raw = raw.replace(/^(?:能否|能|可以)/u, '').replace(/吗[?]?$/u, '')
  const read = raw.replace(/^(?:请问|请你?|帮我|我想|想|查看|看看|看一下|查一下|查询|知道|告诉我)+/u, '')
    .replace(windowScope, '').replace(/^(?:用的|使用的|是)?(?:什么|哪种|哪个)?/u, '')
  const query = /^(工作|创作)模式(?:现在|当前|目前)?(?:是|为|用的|用的是)?(?:什么|哪种|哪个|怎样)?(?:呢|呀)?[?]?$/u.exec(read)
  if (query) return query[1] === '工作' ? { field: 'perspective' } : { field: 'creativeFreedom' }
  if (/[?吗呢]/u.test(raw)) return
  raw = raw.replace(request, '').replace(windowScope, '')
  const verb = /^(?:切换|切|改|换|更改|调整|调|设置|设|选择|选|使用|用|打开)(?:一下)?(?:到|为|成|回|至)?/u
  const head = verb.exec(raw)?.[0]
  const rest = raw.slice(head?.length ?? 0).replace(windowScope, '')
  const field = /^(工作|创作)模式/u.exec(rest)
  const tail = rest.slice(field?.[0].length ?? 0)
  if (!head && !(field && verb.test(tail))) return
  const value = tail.replace(verb, '').replace(/^(?:为|到|成|回|至)/u, '').replace(/模式$/u, '')
  if (field?.[1] !== '创作') {
    if (/^(?:studio|工作台)$/iu.test(value)) return { field: 'perspective', value: 'work' }
    if (/^(?:editor|编辑器)$/iu.test(value)) return { field: 'perspective', value: 'ide' }
  }
  if (field?.[1] !== '工作') {
    for (const option of ['stable', 'balanced', 'bold'] as const) {
      const label = CREATIVE_FREEDOM_LABELS[option]
      if (value === label || field && value === label.slice(0, 2)) return { field: 'creativeFreedom', value: option }
    }
  }
  if (field && /^[\p{L}]{0,12}$/u.test(value)) return { field: 'clarify', choice: field[1] === '工作' ? 'work' : 'writing' }
  if (!field && rest === '模式') return { field: 'clarify', choice: 'both' }
}

function modeFacts(intent: InkWindowRequest, result?: InkWindowResult): Record<string, unknown> {
  if (intent.field === 'clarify') {
    const options = intent.choice === 'work' ? '工作模式选 Studio 还是 Editor？' :
      intent.choice === 'writing' ? '创作模式选平衡创作、严谨创作还是大胆创作？' : '需要切换工作模式还是当前窗口的创作模式？'
    return { 设置结果: '未更改，请确认。' + options }
  }
  if (!result || 'issue' in result) return { 设置结果: modeIssues[result?.issue ?? 'missing'] }
  if (intent.field === 'perspective' && 'perspective' in result && (!intent.value || intent.value === result.perspective)) {
    return { 当前工作模式: workNames[result.perspective] }
  }
  if (intent.field === 'creativeFreedom' && 'creativeFreedom' in result && (!intent.value || intent.value === result.creativeFreedom)) {
    return { 当前窗口的创作模式: CREATIVE_FREEDOM_LABELS[result.creativeFreedom] }
  }
  return { 设置结果: modeIssues.unverified }
}

function receiptFacts(state: InkDeviceState, undo?: DeviceUndo) {
  const outcome = state.outcome
  if (!outcome) return { 设置结果: '还没有收到本机的确认，不能判断是否撤销。' }
  if (outcome.status !== 'undone') {
    return { 设置结果: {
      missing: '本机没有可以撤销的这项设置更改，未改动任何选项。',
      conflict: '设置后来又有变化，已保留当前设置，未覆盖后来的修改。',
      busy: '上一项设置还在处理中，请稍后再说一次。',
      failed: '无法确认保存结果，请先检查当前设置。',
      window: '原任务窗口已经切换或关闭，请回到原窗口核对。本次没有更改。',
    }[outcome.status] }
  }
  const facts: Record<string, unknown> = {}
  if (!undo || undo.field && (outcome.fields.length !== 1 || outcome.fields[0] !== undo.field)) {
    return { 设置结果: '无法确认本次撤销的范围，请先检查当前设置。' }
  }
  for (const key of outcome.fields) {
    if (key === 'perspective' || key === 'creativeFreedom') {
      Object.assign(facts, modeFacts({ field: key }, state.window))
    } else facts[names[key]] = describe(key, state)
  }
  return { 设置结果: '已撤销本机刚才的设置更改。', ...facts }
}

function withModes(state: InkDeviceState, modes: InkModeAction[], display: Record<string, unknown> = {}): Settings {
  const facts = { ...display }
  for (const item of modes) Object.assign(facts, modeFacts(item, state.window))
  return { facts, modes }
}

// Local stores and the current Studio task have different commit boundaries.
// Lookups can span both, but no part of a mixed write is applied on its own.
function grouped(text: string, state: InkDeviceState): Settings | undefined {
  if (text.length > 300 || /[\r\n“”‘’"'「」『』《》]/u.test(text)) return
  const raw = text.normalize('NFKC').replace(/\s+/gu, '').replace(/^小墨[,:]?/u, '')
    .replace(/(?:谢谢你?|吧|啦|呀|哦|[。!~])+$/u, '')
  if (/^(?:请问|请你?|我想|帮我|看看|查看|看一下|查询|告诉我|显示|列出|我的?|当前|本机)*(?:创作区|工作区|本机|studio)的?(?:所有|全部|当前)?(?:设置|偏好)(?:是什么|有哪些|怎么样)?[?]?$/iu.test(raw)) {
    const facts = Object.fromEntries(fields.map(([key]) => [names[key], describe(key, state)]))
    return withModes(state, [{ field: 'perspective' }, { field: 'creativeFreedom' }], facts)
  }
  const parts = raw.split(split)
  if (parts.length < 2 || parts.length > 12) return
  const modes = new Map<string, InkModeAction>()
  const display: Record<string, unknown> = {}
  let edit = false
  for (const part of parts) {
    const item = part.replace(/^(?:顺便|再|也)/u, '').replace('分别是', '是')
    const mode = windowModeRequest(item)
    if (mode) {
      if (mode.field === 'clarify' || mode.value) edit = true
      if (mode.field !== 'clarify') modes.set(mode.field, mode)
      continue
    }
    const keys = lookup(item)
    if (keys?.size) {
      for (const key of keys) display[names[key]] = describe(key, state)
    } else if (parse(item, state, false)) edit = true
    else return
  }
  if (!modes.size) return
  if (edit) return { facts: { 设置结果: '这次没有更改。工作模式、当前窗口的创作模式和本机外观分别保存，请分开告诉我。' } }
  return withModes(state, [...modes.values()], display)
}

function plan(text: string, state: InkDeviceState, confirmed: boolean): Settings | undefined {
  const undo = deviceUndoRequest(text)
  if (undo) return { undo, facts: receiptFacts(state, undo) }
  const mode = windowModeRequest(text)
  if (mode) return mode.field === 'clarify' ? { facts: modeFacts(mode) } : withModes(state, [mode])
  return grouped(text, state) ?? parse(text, state, confirmed)
}

export function deviceSettings(text: string, state: InkDeviceState): Settings | undefined {
  return plan(text, state, false)
}

// The same words can also be an inert reminder subject, title or follow-up.
// A server-side context check must precede writes and scoped window reads.
export function requiresDeviceCheck(text: string, state: InkDeviceState): boolean {
  const task = plan(text, state, false)
  return !!(task?.patch || task?.modes?.length || task?.undo)
}

// The client already applied a relative request once. Report the resulting
// values, without advancing another step on the server or during a retry.
export function deviceFacts(text: string, state: InkDeviceState) {
  const task = plan(text, state, true)
  if (task && state.outcome && !task.undo) return receiptFacts(state)
  return task?.facts
}
