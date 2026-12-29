import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction, type MutableRefObject } from 'react'
import type { Chapter, Novel, StudioPayload, UpdateChapterRequest } from '../../../../shared/contracts/index.js'
import { plainChapterTitle } from '../../../../shared/structure/chapter-title'
import { createChapterDraft, fenceChapterRevision, getChapterContent, updateChapterDraft } from '../api'
import { ApiClientError } from '@/app/api-client'
import { buildChapterDraft } from '../lib/form-state'
import { formatDateTime } from '../lib/agent-session'
import { replaceChapterItem, toChapterListItem } from '../lib/plan-review'
import type { ChapterDraftState, ChapterPendingReview, SaveState } from '../types'
import { registerDesktopSave } from '@/lib/desktop-lifecycle'
import { chapterRecoveryKey, currentChapterCopy, durableLocalChapterCopy, hasUnconfirmedChapter, keepLocalChapterCopy, markChapterUnconfirmed, novelChapterCopies, onChapterCopyReplaced, readChapterEdits, sameChapterEdits, storeChapterEdits, type ChapterCopy, type LocalChapterEntry } from '../lib/chapter-recovery'
import { hasChapterBuffer } from '../lib/chapter-input-buffer'

type ChapterPersistence = {
  activeNovelId: string
  userId?: string
  scope?: string
  chapterDraft: ChapterDraftState | null
  chapterDirty: boolean
  chapterDraftStateRef: MutableRefObject<ChapterDraftState | null>
  chapterDirtyStateRef?: MutableRefObject<boolean>
  pendingChapterReviewsRef: MutableRefObject<ChapterPendingReview[]>
  setPendingChapterReviews?: Dispatch<SetStateAction<ChapterPendingReview[]>>
  /** Read the exact authoritative draft observed before the save starts. */
  getSavedChapter?: (chapterId: string) => ChapterDraftState | null
  /** Owner-checked receipt of a successful author save, before the cache is updated. */
  onAuthorSaved?: (draft: ChapterDraftState, saved: Chapter, before: ChapterDraftState | null) => void
  syncSavedChapter?: (chapter: Chapter) => void
  recoveryPending?: boolean
  onSaveError?: (message: string) => void
  onReviewCopies?: (chapterId?: string) => void
  selectedChapterIdStateRef: MutableRefObject<string | null>
  promptConfirmPendingChapterReview: (label: string) => void
  setChapterSaveState: Dispatch<SetStateAction<SaveState>>
  setChapterSaveMessage: Dispatch<SetStateAction<string>>
  setChapters: Dispatch<SetStateAction<StudioPayload['chapters']>>
  setSelectedTreeItemId: Dispatch<SetStateAction<string | null>>
  setSelectedChapterId: Dispatch<SetStateAction<string | null>>
  setChapterDraft: Dispatch<SetStateAction<ChapterDraftState | null>>
  setChapterDirty: Dispatch<SetStateAction<boolean>>
  setChapterLastSavedAt: Dispatch<SetStateAction<string | null>>
  setCurrentNovel: Dispatch<SetStateAction<Novel | null>>
  syncStudioPayload: (updater: (current: StudioPayload | undefined) => StudioPayload | undefined) => void
}

function chapterPatch(draft: ChapterDraftState, prior: ChapterDraftState | null) {
  const patch: UpdateChapterRequest = {}
  if (draft.title !== prior?.title) patch.title = draft.title.trim()
  if (draft.summary !== prior?.summary) patch.summary = draft.summary.trim()
  if (draft.content !== prior?.content) patch.content = draft.content
  if (draft.status !== prior?.status) patch.status = draft.status
  if (draft.visibility !== prior?.visibility) patch.visibility = draft.visibility
  return patch
}

function expectedChapterEdits(draft: ChapterDraftState, patch: UpdateChapterRequest) {
  return { ...draft, title: plainChapterTitle(patch.title ?? draft.title), summary: patch.summary ?? draft.summary }
}

/** Join the same chapter's overlapping saves without losing another chapter's debounce. */
export function useChapterPersistence(options: ChapterPersistence) {
  const latest = useRef(options)
  latest.current = options
  const epoch = useRef(0)
  const inflight = useRef(new Map<string, Promise<void>>())
  // A chapter can leave the editor while its save is still pending. A failed
  // write belongs to the manuscript, even when a different task is selected.
  const failures = useRef(new Map<string, { error: unknown; edits: ChapterCopy['edits']; slot?: string }>())
  const { activeNovelId, scope, chapterDraft, chapterDirty, setChapterSaveState, setChapterSaveMessage } = options
  useLayoutEffect(() => {
    failures.current.clear()
    // Follow an actual same-writer replacement, never infer success from a
    // disappeared slot or from a different writer's newer chapter.
    return onChapterCopyReplaced((key, before, after) => {
      for (const [id, failure] of failures.current) {
        if (key === chapterRecoveryKey(options.userId, activeNovelId, id) && failure.slot === before.slot
          && failure.edits.revision === before.edits.revision && sameChapterEdits(failure.edits, before.edits)) {
          failures.current.set(id, { ...failure, slot: after.slot, edits: after.edits })
        }
      }
    })
  }, [activeNovelId, options.userId])
  useLayoutEffect(() => {
    const owner = ++epoch.current
    inflight.current.clear()
    return () => { epoch.current = owner + 1 }
  }, [activeNovelId, scope, options.userId])

  const resolveCopy = useCallback((id: string, edits: ChapterCopy['edits'], slot?: string) => {
    const pending = failures.current.get(id)
    if (!pending || (pending.slot && pending.slot !== slot) || inflight.current.has(id)) return
    const key = chapterRecoveryKey(latest.current.userId, latest.current.activeNovelId, id)
    if ((pending.edits.revision === edits.revision && sameChapterEdits(pending.edits, edits))
      || (key && slot && durableLocalChapterCopy(key, slot, pending.edits))) failures.current.delete(id)
  }, [])
  const chapterState = useCallback((id: string) => {
    const { chapterDraftStateRef, chapterDirtyStateRef, chapterDirty, selectedChapterIdStateRef, recoveryPending } = latest.current
    const saving = inflight.current.has(id)
    const dirty = chapterDraftStateRef.current?.id === id && (chapterDirtyStateRef?.current ?? chapterDirty)
    const choosing = selectedChapterIdStateRef.current === id && recoveryPending
    const failure = failures.current.get(id)
    if (failure?.slot && !saving && !dirty && !choosing) {
      const { userId, activeNovelId } = latest.current
      const key = chapterRecoveryKey(userId, activeNovelId, id)
      if (key && !hasChapterBuffer(key) && durableLocalChapterCopy(key, failure.slot, failure.edits)
        && !novelChapterCopies(userId, activeNovelId, id).some(item => !item.kept)) failures.current.delete(id)
    }
    return { saving, failed: failures.current.has(id), dirty, choosing }
  }, [])
  const keepLocal = useCallback(({ key, chapterId, copy }: LocalChapterEntry) => {
    const current = latest.current
    const state = chapterState(chapterId)
    if (chapterRecoveryKey(current.userId, current.activeNovelId, chapterId) !== key || state.saving
      || state.choosing || hasChapterBuffer(key)) return false
    const active = currentChapterCopy(key)
    const draft = current.chapterDraftStateRef.current
    if (state.dirty && (!draft || active?.slot !== copy.slot || draft.revision !== active.edits.revision
      || !sameChapterEdits(draft, active.edits))) return false
    if (!keepLocalChapterCopy(key, copy)) return false
    resolveCopy(chapterId, active?.slot === copy.slot ? active.edits : copy.edits, copy.slot)
    if (state.dirty) {
      // Detach the editor so a queued blur cannot re-send this local-only copy.
      current.chapterDraftStateRef.current = null
      if (current.chapterDirtyStateRef) current.chapterDirtyStateRef.current = false
      current.setChapterDraft(null)
      current.setChapterDirty(false)
      current.setSelectedChapterId(null)
      current.setSelectedTreeItemId(null)
      current.setChapterLastSavedAt(null)
      current.setChapterSaveState('idle')
      current.setChapterSaveMessage('仅已保留本地副本，云端结果未确认。')
    }
    return true
  }, [chapterState, resolveCopy])
  const assertSettled = useCallback(() => {
    if (latest.current.recoveryPending) throw new Error('请先选择要恢复的章节草稿。')
    if (inflight.current.size) throw new Error('章节正在保存，请稍后再切换作品。')
    for (const [id, failure] of failures.current) {
      if (!chapterState(id).failed) continue
      if (failure.slot) latest.current.onReviewCopies?.(id)
      if (id === latest.current.selectedChapterIdStateRef.current && failure.error instanceof Error) throw failure.error
      throw new Error(`《${failure.edits.title.trim() || '未命名章节'}》尚未保存，请返回该章重试或处理草稿。`)
    }
    if (hasUnconfirmedChapter(latest.current.userId, latest.current.activeNovelId)) {
      latest.current.onReviewCopies?.()
      throw new Error('本作品仍有章节保存结果未确认，请返回对应章节核对。')
    }
  }, [chapterState])

  const persistChapter = useCallback(
    (reason: 'manual' | 'auto' | 'apply' | 'switch'): Promise<void> => {
      const draft = latest.current.chapterDraftStateRef.current
      if (!draft) return Promise.resolve()
      const joined = inflight.current.get(draft.id)
      if (joined) return joined
      let releaseWrite: (() => void) | undefined
      const request = (async () => {
      const { activeNovelId, chapterDraftStateRef, chapterDirtyStateRef, pendingChapterReviewsRef, setPendingChapterReviews, syncSavedChapter, selectedChapterIdStateRef, promptConfirmPendingChapterReview, setChapterSaveState, setChapterSaveMessage, setChapters, setSelectedTreeItemId, setSelectedChapterId, setChapterDraft, setChapterDirty, setChapterLastSavedAt, setCurrentNovel, syncStudioPayload } = latest.current
      const owner = epoch.current
      const userId = latest.current.userId
      const recoveryKey = chapterRecoveryKey(userId, activeNovelId, draft.id)
      const unresolved = (error: unknown) => {
        const active = currentChapterCopy(recoveryKey)
        failures.current.set(draft.id, { error, edits: active?.edits ?? draft, slot: active?.slot })
      }
      // 编辑器输入经 LocalFirstTextarea 防抖上报，闭包里的 chapterDraft 可能落后；
      // 保存时一律以最新 ref 为准，blur/自动保存都能拿到当前输入。
      if (latest.current.recoveryPending) {
        if (reason === 'switch') throw new Error('请先选择要恢复的章节草稿。')
        return
      }

      // 仅拦截待审查的那些章，其他章节正常保存
      if (reason !== 'switch' && !latest.current.onAuthorSaved && pendingChapterReviewsRef.current.some((item) => item.chapterId === draft.id)) {
        if (reason !== 'auto') {
          promptConfirmPendingChapterReview('保存当前章节')
        }
        return
      }

      // An existing chapter may intentionally become empty when its author
      // deletes the entire body. The author-review path records this reversible
      // deletion; retain the legacy validation for callers without that path.
      if (!draft.title.trim() || (!draft.content.trim() && (!latest.current.onAuthorSaved || draft.localOnly))) {
        if (chapterDirtyStateRef?.current ?? latest.current.chapterDirty) unresolved(new Error('章节标题和正文都不能为空。'))
        if (reason !== 'auto') {
          setChapterSaveState('error')
          setChapterSaveMessage('章节标题和正文都不能为空。')
        }
        if (reason === 'switch') throw new Error('章节标题和正文都不能为空。')
        return
      }

      try {
        const before = draft.localOnly ? null : latest.current.getSavedChapter?.(draft.id) ?? null
        let prior = before?.id === draft.id && before.revision === draft.revision && !before.localOnly ? before : null
        const localDraftId = draft.localOnly ? draft.id : null
        let patch = chapterPatch(draft, prior)
        const copy = currentChapterCopy(recoveryKey)
        const mustRead = !draft.localOnly && copy?.unconfirmed
        // Undo before the timer expires is a local cancellation. After an
        // uncertain write, require a server revision check even for a revert.
        if (reason === 'auto' && prior && !Object.keys(patch).length && !failures.current.has(draft.id) && !mustRead) {
          if (copy?.edits.revision === draft.revision && sameChapterEdits(copy.edits, draft)) storeChapterEdits(recoveryKey, null)
          if (chapterDirtyStateRef) chapterDirtyStateRef.current = false
          setChapterDirty(false)
          setChapterSaveState('saved')
          setChapterSaveMessage('已与保存版本一致。')
          return
        }
        unresolved(new Error('章节尚未收到保存确认，请返回该章核对。'))
        setChapterSaveState('saving')
        setChapterSaveMessage(reason === 'auto' ? '正在自动保存草稿...' : '正在保存章节...')

        let verifiedReceipt: Chapter | undefined
        let needsFence = false
        if (mustRead) {
          const remote = await getChapterContent(activeNovelId, draft.id)
          if (owner !== epoch.current) return
          const active = chapterDraftStateRef.current
          if (selectedChapterIdStateRef.current !== draft.id || active?.id !== draft.id || active.revision !== draft.revision
            || Object.keys(chapterPatch(active, draft)).length || currentChapterCopy(recoveryKey)?.slot !== copy.slot
            || latest.current.recoveryPending) return
          if (remote.novelId !== activeNovelId || remote.id !== draft.id || remote.revision < draft.revision
            || (latest.current.getSavedChapter?.(draft.id)?.revision ?? 0) > remote.revision) {
            throw new Error('章节版本尚未核实，请稍后重试。')
          }
          const verified = buildChapterDraft(remote)
          if (sameChapterEdits(expectedChapterEdits(draft, patch), verified)) {
            // A GET at the dispatched revision can race a PATCH waiting for
            // the novel lock. Only a newer revision excludes that late write.
            if (remote.revision > (copy.dispatchedRevision ?? copy.edits.revision)) verifiedReceipt = remote
            else needsFence = true
          }
          else if (remote.revision !== draft.revision) {
            syncSavedChapter?.(remote)
            throw new Error('章节已有新版本，请核对本地草稿。')
          } else {
            prior = verified
            patch = chapterPatch(draft, verified)
          }
        }
        let savedChapter: Chapter
        try {
          if (!verifiedReceipt && !draft.localOnly) {
            if (recoveryKey && !copy && Object.keys(patch).length) storeChapterEdits(recoveryKey, draft)
            releaseWrite = markChapterUnconfirmed(recoveryKey)
          }
          savedChapter = verifiedReceipt ?? (needsFence ? await fenceChapterRevision(activeNovelId, draft.id, draft.revision)
            : draft.localOnly ? await createChapterDraft(activeNovelId, {
            title: draft.title.trim(), summary: draft.summary.trim() || undefined,
            content: draft.content, status: draft.status, visibility: draft.visibility,
          }) : await updateChapterDraft(activeNovelId, draft.id, { ...patch, expectedRevision: draft.revision }))
          if (!verifiedReceipt && !draft.localOnly) {
            // PATCH returns the locked revision for a no-op, or advances it once.
            // A fence always advances. A later GET may independently confirm newer revisions.
            const expected = expectedChapterEdits(draft, patch)
            const unchanged = !needsFence && savedChapter.revision === draft.revision
              && (!prior || sameChapterEdits(expected, prior))
            if (savedChapter.id !== draft.id || savedChapter.novelId !== activeNovelId
              || (!unchanged && savedChapter.revision !== draft.revision + 1)
              || !sameChapterEdits(expected, buildChapterDraft(savedChapter))) {
              throw new Error('章节版本尚未核实，请保留本地草稿。')
            }
          }
        } catch (error) {
          if (draft.localOnly || !(error instanceof ApiClientError) || error.code !== 'CHAPTER_REVISION_CONFLICT'
            || owner !== epoch.current || !syncSavedChapter || selectedChapterIdStateRef.current !== draft.id) throw error
          const remote = await getChapterContent(activeNovelId, draft.id)
          if (owner !== epoch.current) return
          if (remote.id !== draft.id || remote.novelId !== activeNovelId || remote.revision <= draft.revision
            || selectedChapterIdStateRef.current !== draft.id || (latest.current.getSavedChapter?.(draft.id)?.revision ?? 0) > remote.revision) throw error
          if (sameChapterEdits(expectedChapterEdits(draft, patch), buildChapterDraft(remote))) savedChapter = remote
          else {
            // Feed the authoritative revision to the same reconciliation used on reload.
            syncSavedChapter(remote)
            unresolved(error)
            if (reason === 'switch') throw error
            return
          }
        }

        if (owner !== epoch.current) return
        const latestDraft = chapterDraftStateRef.current
        const cached = latest.current.getSavedChapter?.(savedChapter.id)
        if ((cached && cached.revision > savedChapter.revision)
          || (latestDraft?.id === savedChapter.id && latestDraft.revision > savedChapter.revision)) return
        const changed = draft.localOnly || savedChapter.revision !== draft.revision
        if (changed && latest.current.onAuthorSaved && reason !== 'apply') {
          latest.current.onAuthorSaved(draft, savedChapter, prior)
        }
        syncSavedChapter?.(savedChapter)
        // Saving author edits does not decide the review. Keep its baseline, run and
        // rollback ownership, advancing only the actual persisted after/revision.
        if (reason === 'switch' && !latest.current.onAuthorSaved) {
          const reviews = pendingChapterReviewsRef.current.map(review => review.chapterId === draft.id
            ? { ...review, after: buildChapterDraft(savedChapter) } : review)
          pendingChapterReviewsRef.current = reviews
          setPendingChapterReviews?.(reviews)
        }
        if (changed) setChapters((current) =>
          current.some(item => item.id === savedChapter.id && item.revision > savedChapter.revision) ? current :
          replaceChapterItem(current, localDraftId, toChapterListItem(savedChapter)),
        )
        const chapterStillOpen = latestDraft?.id === draft.id && selectedChapterIdStateRef.current === draft.id
          && latestDraft.revision === draft.revision && !latest.current.recoveryPending
        // Preserve even a change in line endings while a request is pending.
        // Conflict readback above still accepts equivalent server line endings.
        const editsArrivedDuringSave = chapterStillOpen && Object.keys(chapterPatch(latestDraft, draft)).length > 0
        const pending = readChapterEdits(recoveryKey)
        failures.current.delete(draft.id)
        if (pending?.revision === draft.revision && !(editsArrivedDuringSave && !localDraftId)
          && !(latest.current.recoveryPending && selectedChapterIdStateRef.current === draft.id)) {
          storeChapterEdits(recoveryKey, sameChapterEdits(pending, draft) ? null : { ...pending, revision: savedChapter.revision })
          // An earlier write can succeed after the editor was left with newer
          // input. That acknowledgement does not cover the remaining copy.
          if (!chapterStillOpen && !sameChapterEdits(pending, draft)) unresolved(new Error('章节仍有未保存的修改。'))
        }
        // 保存请求可能跨越切章动作才完成：只有章节仍处于打开状态才写回编辑器状态，
        // 绝不把旧章内容盖到已切换的新章草稿上。
        if (localDraftId && chapterStillOpen) setSelectedTreeItemId(`chapter:${savedChapter.id}`)
        if (chapterStillOpen) setSelectedChapterId(savedChapter.id)
        if (editsArrivedDuringSave && latestDraft) {
          // 网络请求期间用户仍可能继续输入。只接收服务端 revision/真实 id，绝不拿旧响应覆盖
          // 新输入；保留 dirty 让下一轮自动保存继续追上。
          const next = { ...latestDraft, id: savedChapter.id, revision: savedChapter.revision, localOnly: false }
          storeChapterEdits(chapterRecoveryKey(userId, activeNovelId, next.id), next)
          chapterDraftStateRef.current = next
          if (chapterDirtyStateRef) chapterDirtyStateRef.current = true
          setChapterDraft(next)
          setChapterDirty(true)
        } else if (chapterStillOpen) {
          const next = buildChapterDraft(savedChapter)
          chapterDraftStateRef.current = next
          if (chapterDirtyStateRef) chapterDirtyStateRef.current = false
          setChapterDraft(next)
          setChapterDirty(false)
        }
        if (chapterStillOpen) {
          setChapterSaveState('saved')
          setChapterLastSavedAt(savedChapter.updatedAt)
          setChapterSaveMessage(
            editsArrivedDuringSave
              ? '已保存上一批修改，正在继续保存新输入...'
              : reason === 'auto'
              ? `已自动保存于 ${formatDateTime(savedChapter.updatedAt)}`
              : `已保存于 ${formatDateTime(savedChapter.updatedAt)}`,
          )
        }
        if (!changed) return
        setCurrentNovel((current) =>
          current
            ? {
                ...current,
                chapterCount: draft.localOnly ? current.chapterCount + 1 : current.chapterCount,
                updatedAt: current.updatedAt > savedChapter.updatedAt ? current.updatedAt : savedChapter.updatedAt,
              }
            : current,
        )

        syncStudioPayload((current) => {
          if (!current || current.chapters.some(item => item.id === savedChapter.id && item.revision > savedChapter.revision)) {
            return current
          }

          return {
            ...current,
            novel: {
              ...current.novel,
              chapterCount: draft.localOnly
                ? current.novel.chapterCount + 1
                : current.novel.chapterCount,
              updatedAt: current.novel.updatedAt > savedChapter.updatedAt ? current.novel.updatedAt : savedChapter.updatedAt,
            },
            draftChapter:
              savedChapter.status === 'draft'
                ? current.draftChapter && current.draftChapter.updatedAt > savedChapter.updatedAt ? current.draftChapter : savedChapter
                : current.draftChapter?.id === savedChapter.id
                  ? null
                  : current.draftChapter,
            chapters: replaceChapterItem(
              current.chapters,
              localDraftId,
              toChapterListItem(savedChapter),
            ),
          }
        })
      } catch (error) {
        if (owner !== epoch.current) return
        unresolved(error)
        if (selectedChapterIdStateRef.current === draft.id) {
          const message = error instanceof Error ? error.message : '章节保存失败，请稍后重试。'
          setChapterSaveState('error')
          setChapterSaveMessage(message)
          if (reason !== 'switch') latest.current.onSaveError?.(message)
        }
        if (reason === 'switch') throw error
      }
      })()
      inflight.current.set(draft.id, request)
      const done = () => {
        releaseWrite?.()
        if (inflight.current.get(draft.id) === request) {
          inflight.current.delete(draft.id)
          window.dispatchEvent(new Event('chevoink:chapter-recovery'))
        }
      }
      void request.then(done, done)
      return request
    },
    [],
  )

  const flushForSwitch = useCallback(async () => {
    const owner = epoch.current
    // Join the real request, including a blur/auto save already in flight.
    if (inflight.current.size) {
      const pending = [...inflight.current.keys()]
      await Promise.all(inflight.current.values())
      if (owner !== epoch.current) throw new Error('作品或任务已经切换。')
      for (const id of pending) if (failures.current.has(id)) assertSettled()
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (owner !== epoch.current) throw new Error('作品或任务已经切换。')
      const current = latest.current
      if (!(current.chapterDirtyStateRef?.current ?? current.chapterDirty)) return assertSettled()
      await persistChapter('switch')
    }
    if (owner !== epoch.current) throw new Error('作品或任务已经切换。')
    if (latest.current.chapterDirtyStateRef?.current ?? latest.current.chapterDirty) {
      throw new Error('保存期间收到新输入，请稍后再切换作品。')
    }
    assertSettled()
  }, [persistChapter, assertSettled])

  useEffect(() => {
    if (!chapterDraft || !chapterDirty || options.recoveryPending) {
      return
    }

    setChapterSaveState('pending')
    setChapterSaveMessage('检测到修改，正在自动保存...')
    const owner = epoch.current
    const timer = window.setTimeout(() => {
      if (owner !== epoch.current || latest.current.chapterDraftStateRef.current?.id !== chapterDraft.id
        || latest.current.chapterDirtyStateRef?.current === false) return
      void persistChapter('auto')
    }, 800)

    return () => window.clearTimeout(timer)
  }, [chapterDirty, chapterDraft, options.recoveryPending, activeNovelId, scope, options.userId, persistChapter, setChapterSaveState, setChapterSaveMessage])
  useEffect(() => registerDesktopSave(async () => {
    const owner = epoch.current
    const deadline = Date.now() + 6500
    while (Date.now() < deadline) {
      if (owner !== epoch.current) return false
      const dirty = latest.current.chapterDirtyStateRef?.current ?? latest.current.chapterDirty
      if (latest.current.recoveryPending) return false
      if (!dirty && !inflight.current.size) {
        try { assertSettled(); return true } catch (error) {
          if (error instanceof Error) latest.current.onSaveError?.(error.message)
          return false
        }
      }
      if (dirty) await persistChapter('auto')
      if ([...failures.current.keys()].some(id => !inflight.current.has(id))) return false
      await new Promise((resolve) => window.setTimeout(resolve, 40))
    }
    return false
  }), [persistChapter, assertSettled])
  return Object.assign(persistChapter, { flushForSwitch, assertSettled, resolveCopy, chapterState, keepLocal })
}
