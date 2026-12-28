import type { AgentSession, Novel } from '../../../shared/contracts'
import type { NovelFormState } from '@/features/studio/types'
import type { AgentTaskWindowState } from '@/features/studio/lib/workspace-types'

export function canOpenBookDraft(book: Novel) {
  return book.status === 'draft' && book.chapterCount === 0 && book.wordCount === 0
}

// Merge just the authenticated title into an open editor. In particular, a
// fresh library row must never replace an author's pending summary or tags.
export function newerBookTitle(current: Novel, form: NovelFormState, remote: Novel, owner: string) {
  if (current.id !== remote.id || remote.author?.id !== owner || current.author?.id !== owner ||
    remote.status === 'archived' || !(Date.parse(remote.updatedAt) > Date.parse(current.updatedAt)) ||
    current.title === remote.title && current.displayTitle === remote.displayTitle ||
    form.title !== current.title || form.displayTitle !== (current.displayTitle ?? '')) return
  const { title, displayTitle, updatedAt } = remote
  return {
    novel: { ...current, title, displayTitle, updatedAt },
    form: { ...form, title, displayTitle: displayTitle ?? '' },
    cover: displayTitle?.trim() || title,
  }
}

export function newerTaskTitles(current: AgentTaskWindowState[], rows: AgentSession[], owner: string, novelId: string) {
  const remote = new Map(rows.filter(row => row.userId === owner && row.novelId === novelId && row.status !== 'archived')
    .map(row => [row.id, row]))
  let changed = false
  const result = current.map(task => {
    const row = task.sessionId && remote.get(task.sessionId)
    if (!row || task.temporary || !row.title || task.title === row.title ||
        !(Date.parse(row.updatedAt) > Date.parse(task.updatedAt))) return task
    changed = true
    return { ...task, title: row.title, updatedAt: row.updatedAt }
  })
  return changed ? result : current
}
