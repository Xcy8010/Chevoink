import { useCallback, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { Chapter } from '../../../../shared/contracts/index.js'
import { buildChapterDraft } from '../lib/form-state'
import { formatDateTime } from '../lib/agent-session'
import type { ChapterDraftState, SaveState } from '../types'
import { afterChapterBuffer, hasChapterBuffer } from '../lib/chapter-input-buffer'
import { canApplyChapterSnapshot } from './chapter-stream-handoff'
import { acknowledgeChapterCopies, adoptChapterCopy, archivedChapterCopies, chapterRecoveryKey, currentChapterCopy, keepLocalChapterCopy, pendingChapterCopies, reopenChapterCopy, retireChapterCopy, sameChapterEdits, sameChapterText, storeChapterEdits, viewSyncedChapter, type ChapterCopy } from '../lib/chapter-recovery'

/** Adopt only the selected task's saved snapshot; outgoing chapter dirtiness cannot block incoming hydration. */
export function useChapterSnapshot({ data, selectedChapterId, novelId, userId, scope, hydratedScope, acceptedChanges, historyRequest, recoveryVersion, draftRef, dirtyRef,
  setDraft, setDirty, setSaveState, setLastSavedAt, setSaveMessage, onCopyResolved }: {
  data: Chapter | undefined; selectedChapterId: string | null; novelId: string; userId?: string; scope?: string; hydratedScope?: string; historyRequest?: { key: string; nonce: number }; recoveryVersion?: number; acceptedChanges?: readonly { chapterId: string; title: string; revision: number; before: string; after: string }[]
  draftRef: MutableRefObject<ChapterDraftState | null>; dirtyRef: MutableRefObject<boolean>
  setDraft: Dispatch<SetStateAction<ChapterDraftState | null>>; setDirty: Dispatch<SetStateAction<boolean>>
  setSaveState: Dispatch<SetStateAction<SaveState>>; setLastSavedAt: Dispatch<SetStateAction<string | null>>
  setSaveMessage: Dispatch<SetStateAction<string>>
  onCopyResolved?: (chapterId: string, edits: ChapterCopy['edits'], slot: string) => void
}) {
  const key = selectedChapterId ? chapterRecoveryKey(userId, novelId, selectedChapterId) : undefined
  const checked = useRef<{ key: string; choiceRevision?: number; recoveryVersion?: number; acceptedChanges?: typeof acceptedChanges }>()
  const [choices, setChoices] = useState<{ key: string; copies: ChapterCopy[]; activeSlot?: string } | null>(null)
  const [bufferFlush, setBufferFlush] = useState(0)
  const openedHistory = useRef<number>()
  const dirty = dirtyRef.current
  const draftRevision = draftRef.current?.revision
  useLayoutEffect(() => {
    checked.current = undefined
    setChoices(null)
  }, [key])
  const restore = useCallback((key: string, incoming: ChapterDraftState, copy: ChapterCopy) => {
    const restored = { ...incoming, ...copy.edits, revision: incoming.revision,
      ...(copy.edits.revision !== incoming.revision ? { status: incoming.status, visibility: incoming.visibility } : {}) }
    // A newer revision reaches here only after the author selected this copy.
    if (!adoptChapterCopy(key, { ...copy, edits: restored,
      dispatchedRevision: copy.dispatchedRevision ?? copy.edits.revision })) {
      setSaveState('error')
      setSaveMessage('本地草稿已有新输入，请重新核对。')
      return false
    }
    reopenChapterCopy(key, copy)
    draftRef.current = restored
    dirtyRef.current = true
    setDraft(restored)
    setDirty(true)
    setSaveState('pending')
    setSaveMessage('已恢复未同步的章节修改。')
    return true
  }, [draftRef, dirtyRef, setDraft, setDirty, setSaveState, setSaveMessage])
  const showSaved = useCallback((chapter: Chapter) => {
    const incoming = buildChapterDraft(chapter)
    draftRef.current = incoming
    dirtyRef.current = false
    setDraft(incoming)
    setDirty(false)
    setSaveState('saved')
    setLastSavedAt(chapter.updatedAt)
    setSaveMessage(`已同步到 ${formatDateTime(chapter.updatedAt)}`)
  }, [draftRef, dirtyRef, setDraft, setDirty, setSaveState, setLastSavedAt, setSaveMessage])
  // A cached or just-resolved chapter (including its recovery copy) belongs in the next paint.
  useLayoutEffect(() => {
    if (!data || data.id !== selectedChapterId || !scope || scope !== hydratedScope || data.novelId !== novelId) return
    const incoming = buildChapterDraft(data)
    const active = draftRef.current
    if (key && active?.id === incoming.id && incoming.revision > active.revision && hasChapterBuffer(key)) {
      return afterChapterBuffer(key, () => setBufferFlush(n => n + 1))
    }
    const diverged = !!key && dirtyRef.current && active?.id === incoming.id && incoming.revision > active.revision
    if (!diverged && !canApplyChapterSnapshot(active, incoming, dirtyRef.current)) return
    if (key && (checked.current?.key !== key || checked.current.recoveryVersion !== recoveryVersion || checked.current.acceptedChanges !== acceptedChanges || diverged
      || (checked.current.choiceRevision !== undefined && checked.current.choiceRevision !== incoming.revision))) {
      checked.current = { key, recoveryVersion, acceptedChanges }
      if (diverged && !sameChapterEdits(active, incoming)) {
        const local = currentChapterCopy(key)
        if (!local || !sameChapterEdits(local.edits, active)) storeChapterEdits(key, active)
      }
      const copies = pendingChapterCopies(key).filter(copy => {
        // Query data may be initialData or a stale cache hit after A → B → A.
        // Only a new scoped server read or the author's explicit choice can
        // resolve a dispatched edit, including same-body visibility changes.
        if (copy.unconfirmed) return true
        if (!sameChapterEdits(copy.edits, incoming)) {
          const acceptedBase = copy.edits.revision < incoming.revision && !dirtyRef.current
            && acceptedChanges?.some(change => change.chapterId === selectedChapterId && change.revision === incoming.revision
              && change.title === incoming.title && change.after === incoming.content && change.before === copy.edits.content
              && copy.edits.title === incoming.title && copy.edits.summary === incoming.summary)
          if (acceptedBase || (copy.edits.revision !== incoming.revision && sameChapterText(copy.edits, incoming))) {
            acknowledgeChapterCopies(key, [copy])
            onCopyResolved?.(incoming.id, copy.edits, copy.slot)
            return false
          }
          return true
        }
        retireChapterCopy(key, copy, true)
        onCopyResolved?.(incoming.id, copy.edits, copy.slot)
        return false
      })
      const copy = copies.length === 1 ? copies[0] : copies.find(item => item.slot === currentChapterCopy(key)?.slot)
      if (copy && (copy.edits.revision === incoming.revision || (copy.unconfirmed
        && incoming.revision > copy.edits.revision && sameChapterEdits(copy.edits, incoming)))) {
        if (restore(key, incoming, copy)) {
          setChoices(null)
          return
        }
      }
      setChoices(copies.length ? { key, copies, activeSlot: diverged ? currentChapterCopy(key)?.slot : undefined } : null)
      if (copies.length) checked.current.choiceRevision = incoming.revision
      // Display the saved revision underneath the recovery choice. A conflicting
      // author draft remains available in its own slot, never as an automatic write.
      if (diverged && !copies.length && !sameChapterText(active, incoming)) return
    }
    showSaved(data)
  }, [data, selectedChapterId, novelId, key, scope, hydratedScope, draftRevision, dirty, bufferFlush, recoveryVersion, acceptedChanges, draftRef, dirtyRef, restore, showSaved, onCopyResolved])
  useLayoutEffect(() => {
    if (!key || !data || historyRequest?.key !== key || openedHistory.current === historyRequest.nonce
      || data.id !== selectedChapterId || data.novelId !== novelId || scope !== hydratedScope
      || dirtyRef.current || hasChapterBuffer(key)) return
    openedHistory.current = historyRequest.nonce
    const copies = archivedChapterCopies(key)
    if (copies.length) setChoices({ key, copies })
  }, [key, data, historyRequest, selectedChapterId, novelId, scope, hydratedScope, dirtyRef])
  const synced = useMemo(() => data && choices ? buildChapterDraft(data) : undefined, [data, choices])
  if (!synced || !choices || choices.key !== key || !data || data.id !== selectedChapterId || data.novelId !== novelId || scope !== hydratedScope) return null
  // Input committed by the editor blur can arrive while the choice opens.
  // A newer immutable copy of those edits must replace the old preview.
  const copies = choices.copies.map(copy => copy.slot === choices.activeSlot ? currentChapterCopy(key) ?? copy : copy)
  return {
    copies,
    synced,
    updatedAt: data.updatedAt,
    discard(copy: ChapterCopy) {
      if (!copies.some(item => item.slot === copy.slot) || !retireChapterCopy(choices.key, copy)) return false
      window.dispatchEvent(new Event('chevoink:chapter-recovery'))
      onCopyResolved?.(data.id, copy.edits, copy.slot)
      const remaining = copies.filter(item => item.slot !== copy.slot)
      if (remaining.length) setChoices({ ...choices, copies: remaining })
      else {
        checked.current = { key: choices.key, recoveryVersion, acceptedChanges }
        setChoices(null)
        showSaved(data)
      }
      return true
    },
    conflict: copies.some(copy => copy.edits.revision !== data.revision),
    defer() {
      viewSyncedChapter(choices.key, copies)
      setChoices(null)
      showSaved(data)
    },
    choose(copy: ChapterCopy | null, selected?: ChapterCopy) {
      if (copy && !restore(choices.key, buildChapterDraft(data), copy)) return false
      const chosen = selected ? [selected] : copies
      if (!copy) {
        const archived = archivedChapterCopies(choices.key)
        for (const item of chosen) {
          if (item.unconfirmed && !archived.some(saved => saved.slot === item.slot)
            && !keepLocalChapterCopy(choices.key, item)) return false
        }
      }
      checked.current = { key: choices.key, recoveryVersion, acceptedChanges }
      setChoices(null)
      if (!copy) {
        acknowledgeChapterCopies(choices.key, chosen.filter(item => !item.unconfirmed))
        window.dispatchEvent(new Event('chevoink:chapter-recovery'))
        for (const saved of chosen) onCopyResolved?.(data.id, saved.edits, saved.slot)
        if (selected && copies.length > 1) {
          setChoices({ ...choices, copies: copies.filter(item => item.slot !== selected.slot) })
          return
        }
        showSaved(data)
      }
    },
  }
}
