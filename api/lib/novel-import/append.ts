import type { NovelImportPreview } from '../../../shared/contracts/novel-import.js'
import { normalizeImportTitle } from './content-routing.js'

type Metadata = NovelImportPreview['metadata']
type Memory = NonNullable<NovelImportPreview['memories']>[number]

// Preserve the author's title, cover and profile. An alternative blurb is still
// useful, so retain it as a separate card rather than replacing the public text.
export function appendBookInfo(book: { summary: string; tagNames: string[] }, source: Metadata) {
  const selection: Metadata = {}
  const cards: Memory[] = []
  const summary = source.summary?.trim()
  if (summary && !book.summary.trim()) selection.summary = summary
  else if (summary && summary !== book.summary.trim()) {
    cards.push({ memoryType: 'storyBible', title: '导入简介', content: summary })
  }
  const tags = source.tags?.filter(tag => tag.trim() && !book.tagNames.includes(tag))
  if (tags?.length) {
    const combined = [...new Set([...book.tagNames, ...tags])]
    if (combined.length <= 20) selection.tags = combined
    else cards.push({ memoryType: 'storyBible', title: '导入标签', content: tags.join('、') })
  }
  return { selection, cards }
}

export function importTitleAllocator(existing: string[]) {
  const used = new Set(existing.map(normalizeImportTitle))
  return (name: string) => {
    const base = name.trim()
    let title = base
    for (let n = 1; used.has(normalizeImportTitle(title)); n++) {
      const suffix = n === 1 ? '（导入）' : '（导入' + n + '）'
      title = base.slice(0, 160 - suffix.length) + suffix
    }
    used.add(normalizeImportTitle(title))
    return title
  }
}
