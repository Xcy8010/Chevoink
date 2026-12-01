import type { AgentToolDisplayPayload } from './contracts/agent-events.js'
import { plainChapterTitle } from './structure/chapter-title.js'

type StoryCompilerDisplay = Extract<AgentToolDisplayPayload, { kind: 'storyCompiler' }>

const planPrefix = '冻结提纲（'
const volumeFormats = [
  { prefix: '已记录的卷安排：', separator: '；卷上下文：', suffix: '。按作者要求和真实剧情决定后续工具。' },
  { prefix: '本章卷处理决定：', separator: '；当前卷与计划：', suffix: '。仅章数增加不能作为收束。' },
] as const

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function readRecord(serialized: string) {
  try { return asRecord(JSON.parse(serialized)) } catch { return undefined }
}

function title(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function preparationItems(item: string, includeVolumePlans: boolean): string[] {
  if (item.startsWith(planPrefix)) {
    const start = item.indexOf('\n')
    const context = start === -1 ? undefined : readRecord(item.slice(start + 1))
    const outline = title(asRecord(context?.outline)?.title)
    const detail = title(asRecord(context?.detail)?.title)
    const names = [...new Set([outline, detail].filter(Boolean))].map(name => `《${name}》`)
    return names.length ? [`参考提纲：${names.join('、')}`] : []
  }
  const format = volumeFormats.find(candidate => item.startsWith(candidate.prefix))
  if (format) {
    const separator = item.indexOf(format.separator, format.prefix.length)
    if (separator === -1) return []
    const decision = readRecord(item.slice(format.prefix.length, separator))
    const contextText = item.slice(separator + format.separator.length)
    const tail = contextText.lastIndexOf(format.suffix)
    const context = readRecord(tail === -1 ? contextText : contextText.slice(0, tail))
    const name = title(context?.volumeTitle)
    const proposedName = title(asRecord(decision?.newVolume)?.title)
    const previous = asRecord(context?.previousChapter)
    const chapterName = plainChapterTitle(title(previous?.title))
    const chapterNumber = typeof previous?.orderIndex === 'number' && Number.isSafeInteger(previous.orderIndex) && previous.orderIndex > 0
      ? `第 ${previous.orderIndex} 章` : ''
    const reference = chapterNumber + (chapterName ? `《${chapterName}》` : '')
    const plans = includeVolumePlans && Array.isArray(context?.plans)
      ? [...new Set<string>(context.plans.map(plan => title(asRecord(plan)?.title)).filter(Boolean))].map(name => `《${name}》`) : []
    return [
      ...(decision?.kind === 'new_volume' ? [proposedName ? `卷安排：拟开新卷《${proposedName}》` : '卷安排：拟开新卷']
        : decision?.kind === 'continue' ? [name ? `卷安排：接续《${name}》` : '卷安排：接续原卷'] : []),
      ...(reference ? [`承接前文：${reference}`] : []),
      ...(plans.length ? [`参考计划：${plans.join('、')}`] : []),
    ]
  }
  if (!item.trim() || item === '前章无明确未完成动作' || item === '时空状态待 Scene Task 明确'
    || item === '情绪余波待 Scene Task 明确' || item === '无近期开篇样本' || item === '无已记录开放钩子') return []
  return [item.replace(/^连续时空：/u, '承接时空：')]
}

const reviewStatusLabels: Readonly<Record<string, string>> = {
  complete: '已完成',
  missing: '尚未检查',
  incomplete: '检查未完成',
  stale: '需按最新版核对',
  reviewed: '已核对',
  unknown: '尚未核对',
  '待核（冻结计划已变化）': '提纲变化后待核对',
}

const bridgeReport = /^连续性报告：([^；]+)；人类感质量报告：([^；]+)(?:；提纲一致性：(.+))?$/u
function bridgeItems(item: string): string[] {
  const match = bridgeReport.exec(item)
  if (!match) return [item]
  const labels = ['章节衔接', '行文自然度', '提纲一致性']
  return match.slice(1).flatMap((status, index) => status ? [`${labels[index]}：${reviewStatusLabels[status] ?? status}`] : [])
}

/** Share the same presentation for old receipts and newly generated display fields. */
export function presentStoryCompilerDetails(display: StoryCompilerDisplay): StoryCompilerDisplay {
  if (display.title === '准备章节写作' || display.phase === 'prepare' && display.items.some(item =>
    item.startsWith(planPrefix) || volumeFormats.some(format => item.startsWith(format.prefix)))) {
    const includeVolumePlans = !display.items.some(item => item.startsWith(planPrefix))
    return { ...display, items: display.items.flatMap(item => preparationItems(item, includeVolumePlans)) }
  }
  if (display.title === '章节桥' || display.title === '章节已提交') {
    const savedRevision = /^r(\d+)$/u.exec(display.detail)?.[1]
    if (savedRevision) {
      return { ...display, detail: `正文第 ${savedRevision} 版`,
        items: [`已保存正文第 ${savedRevision} 版`, ...display.items.filter(item => item !== '保留意见 0 条')] }
    }
    return {
      ...display,
      detail: bridgeReport.test(display.detail) ? '正文与检查进度' : display.detail,
      items: display.items.flatMap(bridgeItems),
    }
  }
  return display
}
