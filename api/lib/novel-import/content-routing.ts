import { limit } from './parsers/limits.js'
import type { NovelImportVolume, ParsedNovelImport } from './parsers/types.js'

/**
 * 标题关键词启发式路由：把解析产物里的计划/设定段落从章节桶分流出去，
 * 提交时分别写入计划文件夹与创作记忆，避免设定资料被当成正文导入或覆盖原作品。
 * 纯确定性字符串匹配，不调用 AI、不扣模型额度。
 */
const PLAN_TITLE = /(大纲|细纲|章纲|计划|规划|梗概|主线|剧情线|outline|plan)/i
const MEMORY_TITLE = /(创作记忆|记忆卡|设定|人物|角色|世界观|背景|资料|设定集|worldbuilding|character|setting)/i
const CHARACTER_MEMORY = /(人物|角色|character)/i
const WORLD_MEMORY = /(世界观|背景|设定|worldbuilding|setting)/i
// A narrative chapter may mention a plan/character in its title; that alone is
// not evidence that the source is a planning document or a memory card.
const CHAPTER_TITLE = /^(?:第\s*[零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟０-９\d]+\s*[章回节集]|chapter\s+[\divxlcdm]+\b)/i
const EXPORT_CHAPTER_SOURCE = /!\/(?:[^/]+\/)?正文\/[^/]+\/第\d+章\s+[^/]+\.txt$/i

export type RoutedImportPlan = { title: string; content: string; source?: string }
export type RoutedImportMemory = { memoryType: 'characterCard' | 'worldbuilding' | 'storyBible'; title: string; content: string; source?: string }

/** 与提交期章节合并使用同一归一口径：trim + 小写 + 压缩空白。 */
export function normalizeImportTitle(title: string): string {
  return title.trim().toLocaleLowerCase('zh-CN').replace(/\s+/g, '')
}

export function nativeMetadata(text: string): ParsedNovelImport['metadata'] {
  const title = /^作品名称[：:](.*)$/m.exec(text)?.[1].trim()
  const summary = /(?:^|\n)(?:作品|小说|内容|故事)?简介[：:]([\s\S]*?)(?=\n(?:作者|作品标签|标签)[：:]|$)/.exec(text)?.[1].trim()
  const tags = /^(?:作品)?标签[：:](.*)$/m.exec(text)?.[1].trim()
  return {
    ...(title ? { title } : {}),
    ...(summary && summary !== '（暂无简介）' ? { summary } : {}),
    ...(tags && tags !== '（暂无标签）' ? { tags: tags.split(/[、，,]/).map(tag => tag.trim()).filter(Boolean) } : {}),
  }
}

const summaryTitle = /^(?:作品|小说|内容|故事)?简介$/u
const summaryLine = /^(?:作品|小说|内容|故事)?简介(?:[：:]|\n)\s*/u
const cardLabel = /^(?:人物卡|角色卡|创作记忆(?:卡)?|记忆卡)(?:片)?(?:[：: ·—-]|$)/u

export function routeImportContent(parsed: ParsedNovelImport): ParsedNovelImport {
  const metadata = { ...parsed.metadata }
  const plans: RoutedImportPlan[] = [...(parsed.plans ?? [])]
  const memories: RoutedImportMemory[] = [...(parsed.memories ?? [])]
  const volumes: NovelImportVolume[] = []
  for (const volume of parsed.volumes) {
    const chapters: NovelImportVolume['chapters'] = []
    for (const chapter of volume.chapters) {
      const title = chapter.title.trim()
      // 空正文段落没有路由价值，保持原样交给既有完整性报告处理。
      const explicitDetail = CHAPTER_TITLE.test(title) && /^[\s:：·—-]*(?:细纲|章纲|章节大纲)(?:[：: ·—-]|$)/u.test(title.replace(CHAPTER_TITLE, ''))
      if (chapter.content.trim() && !EXPORT_CHAPTER_SOURCE.test(chapter.source) && !/(?:^|\/)正文\//.test(chapter.source) &&
          (explicitDetail || !CHAPTER_TITLE.test(title) && !/(?:^|\/)第[零〇一二两三四五六七八九十百千万０-９\d]+[章回节集]/.test(chapter.source))) {
        const filename = chapter.source.split('/').pop()!.replace(/#(?:char|page)=.*$/, '').replace(/\.[^.]+$/, '')
        const body = chapter.content.trim()
        const single = volume.chapters.length === 1
        if (title === '作品信息' || (single && filename === '作品信息') || /^(?:作品)?标签$/.test(title)) {
          const info = nativeMetadata(/^(?:作品)?标签$/.test(title) && !/^(?:作品)?标签[：:]/.test(body) ? '标签：' + body : body)
          if (info.summary || info.tags?.length) {
            if (info.summary && !metadata.summary) metadata.summary = info.summary
            else if (info.summary && info.summary !== metadata.summary) {
              limit(memories.length < 500, '识别出的设定段落超过 500 个，请拆分文件。')
              memories.push({ memoryType: 'storyBible', title: '导入简介', content: info.summary, source: chapter.source })
            }
            if (info.tags?.length) metadata.tags = [...new Set([...(metadata.tags ?? []), ...info.tags])]
            continue
          }
        }
        if (summaryTitle.test(title) || (single && (summaryTitle.test(filename) || summaryLine.test(body)))) {
          const summary = body.replace(summaryLine, '').trim()
          if (summary && !metadata.summary && summary.length <= 20_000) {
            metadata.summary = summary
            continue
          }
          if (summary) {
            limit(memories.length < 500, '识别出的设定段落超过 500 个，请拆分文件。')
            memories.push({ memoryType: 'storyBible', title: '导入简介', content: chapter.content, source: chapter.source })
            continue
          }
        }
        const exportedCard = /^\d{4,}-(characterCard|worldbuilding|storyBible) (.+)$/u.exec(filename)
        const cardFolder = /\/(创作记忆|人物卡|角色卡|记忆卡|世界观)\//u.exec(chapter.source)
        const firstLine = single ? body.split('\n', 1)[0].trim() : ''
        const card = cardLabel.test(title) ? title : cardLabel.test(filename) ? filename
          : cardLabel.test(firstLine) && firstLine.length < 120 ? firstLine : cardFolder?.[1]
        if (exportedCard || card) {
          limit(memories.length < 500, '识别出的设定段落超过 500 个，请拆分文件。')
          const type = exportedCard?.[1] ?? card
          const memoryType = type === 'worldbuilding' || type === '世界观' ? 'worldbuilding'
            : CHARACTER_MEMORY.test(type ?? '') ? 'characterCard' : 'storyBible'
          const name = exportedCard?.[2] ?? (card === firstLine ? firstLine : title).replace(cardLabel, '').trim()
          memories.push({ memoryType, title: name || title, content: chapter.content, source: chapter.source })
          continue
        }
        if (PLAN_TITLE.test(title)) {
          limit(plans.length < 200, '识别出的计划段落超过 200 个，请拆分文件。')
          plans.push({ title, content: chapter.content, source: chapter.source })
          continue
        }
        if (MEMORY_TITLE.test(title)) {
          limit(memories.length < 500, '识别出的设定段落超过 500 个，请拆分文件。')
          memories.push({
            memoryType: CHARACTER_MEMORY.test(title) ? 'characterCard' : WORLD_MEMORY.test(title) ? 'worldbuilding' : 'storyBible',
            title, content: chapter.content, source: chapter.source,
          })
          continue
        }
      }
      chapters.push(chapter)
    }
    // 被完全路由空的卷不再进入预览，避免留下空卷噪音。
    if (chapters.length) volumes.push({ ...volume, chapters })
  }
  return { ...parsed, metadata, volumes, ...(plans.length ? { plans } : {}), ...(memories.length ? { memories } : {}) }
}
