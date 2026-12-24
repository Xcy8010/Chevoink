import type { Dispatch, SetStateAction } from 'react'
import { planEditVersion, type ReviewEditPoint } from '../lib/review-edit-history'
import { updateNovelPlanFile, type NovelPlanFileItem } from '../api'
import { useAgentStore } from '../agent/agentStore'
import { authorReviewEdit, reviewAlignment, reviewLineEdit, type ReviewEditSpan } from '../lib/manual-review'
import { buildReviewDiff, resolveReviewHunk } from './diff'
import { resolveAlignedReview, type ReviewAlignment } from './review-alignment'
import type { AgentArtifact, PlanPendingReview, SaveState, WorkspaceConfirmation, WorkspacePlanFile } from '../types'

type PlanReviewActions = {
  readCurrentPlan: (id:string) => Promise<NovelPlanFileItem | undefined>
  savedPlanFiles?: WorkspacePlanFile[]
  isCurrentNovel?: () => boolean
  onSaved?: () => void
  onAuthorEdit?: (before: ReviewEditPoint<PlanPendingReview>, after: ReviewEditPoint<PlanPendingReview>) => void
  getCurrentReview?: () => PlanPendingReview | null
  pendingPlanReview: PlanPendingReview | null
  pendingPlanReviewBusy: boolean
  setPendingPlanReview: Dispatch<SetStateAction<PlanPendingReview | null>>
  setPendingPlanReviewBusy: Dispatch<SetStateAction<boolean>>
  setServerPlanFiles: Dispatch<SetStateAction<WorkspacePlanFile[]>>
  setAgentArtifacts: Dispatch<SetStateAction<AgentArtifact[]>>
  setSelectedTreeItemId: Dispatch<SetStateAction<string | null>>
  setChapterSaveState: Dispatch<SetStateAction<SaveState>>
  setChapterSaveMessage: Dispatch<SetStateAction<string>>
  setWorkspaceDialog: (dialog: WorkspaceConfirmation) => void
}

/** Plan review decisions, preserving confirmation and server-write ordering. */
export function createPlanReviewActions({
  readCurrentPlan, isCurrentNovel = () => true, onSaved, onAuthorEdit, pendingPlanReview, getCurrentReview = () => pendingPlanReview, pendingPlanReviewBusy, setPendingPlanReview, setPendingPlanReviewBusy, setServerPlanFiles, setAgentArtifacts, setSelectedTreeItemId, setChapterSaveState, setChapterSaveMessage, setWorkspaceDialog,
}: PlanReviewActions) {
  function currentReviewMatches(review: PlanPendingReview) {
    const current = getCurrentReview()
    return isCurrentNovel() && current?.id === review.id && current.before === review.before && current.after === review.after &&
      current.backendArtifactId === review.backendArtifactId && current.title === review.title &&
      current.beforeTitle === review.beforeTitle && current.isCreate === review.isCreate && current.partialAccepted === review.partialAccepted &&
      current.lastAppliedEvent?.runId === review.lastAppliedEvent?.runId && current.lastAppliedEvent?.seq === review.lastAppliedEvent?.seq && current.alignment === review.alignment
  }

  function resolvePlanReviewUnit(review: PlanPendingReview, unit: number, decision: 'accept' | 'reject', paragraph: boolean) {
    if (paragraph) return resolveAlignedReview(reviewAlignment(review.before, review.after, review.alignment, !review.runId), unit, decision)
    const resolved = resolveReviewHunk(review.before, review.after, unit, decision)
    return { ...resolved, alignment: reviewAlignment(resolved.before, resolved.after, undefined, !review.runId) }
  }

  async function reviewVersion(review:PlanPendingReview) {
    const current = await readCurrentPlan(review.backendArtifactId)
    if (!currentReviewMatches(review)) return null
    if (!current || current.title !== review.title || current.content !== review.after || !current.planHash || !current.updatedAt) {
      throw new Error('计划已发生变化，请查看最新内容后再拒绝修改。')
    }
    return {expectedPlanHash:current.planHash,expectedTitle:current.title,expectedUpdatedAt:current.updatedAt}
  }

  function handleKeepPendingPlanReview() {
    if (!pendingPlanReview || pendingPlanReviewBusy || !currentReviewMatches(pendingPlanReview)) {
      return
    }
    if (pendingPlanReview.agentReceipts?.length) useAgentStore.getState().markWorkspaceActivitiesAccepted({ planId: pendingPlanReview.backendArtifactId, receipts: pendingPlanReview.agentReceipts })
    else if (pendingPlanReview.runId && pendingPlanReview.agentReceipts === undefined) useAgentStore.getState().markWorkspaceActivitiesAccepted({ planId: pendingPlanReview.backendArtifactId, runId: pendingPlanReview.runId, reviewAfter: pendingPlanReview.after })
    setPendingPlanReview(null)
    setChapterSaveState('saved')
    setChapterSaveMessage(`已保留对计划《${pendingPlanReview.title}》的修订。`)
  }

  async function handleRevertPendingPlanReview() {
    if (!pendingPlanReview || pendingPlanReviewBusy || !currentReviewMatches(pendingPlanReview)) {
      return
    }

    const review = pendingPlanReview
    setPendingPlanReviewBusy(true)
    try {
      // 新建计划的撤销：直接从计划夹移除，而非回写空内容
      const version = await reviewVersion(review)
      if (!version) return
      if (review.isCreate && !review.partialAccepted) {
        await updateNovelPlanFile(review.backendArtifactId, { saved: false, ...version })

        if (!currentReviewMatches(review)) return
        onSaved?.()
        setServerPlanFiles((current) =>
          current.filter((plan) => plan.backendArtifactId !== review.backendArtifactId),
        )
        setAgentArtifacts((current) =>
          current.map((artifact) =>
            artifact.backendArtifactId === review.backendArtifactId
              ? { ...artifact, savedAsPlan: false }
              : artifact,
          ),
        )
        setSelectedTreeItemId((current) =>
          current && current.startsWith('plan:') ? null : current,
        )

        setPendingPlanReview(null)
        setChapterSaveState('saved')
        setChapterSaveMessage(`已撤销新建的计划《${review.title}》。`)
        return
      }

      const item = await updateNovelPlanFile(review.backendArtifactId, {
        title: review.beforeTitle,
        content: review.before,
        ...version,
      })
      if (!currentReviewMatches(review)) return
      onSaved?.()

      // 本地计划夹/产物列表同步回修订前的内容
      setServerPlanFiles((current) =>
        current.map((plan) =>
          plan.backendArtifactId === review.backendArtifactId
            ? { ...plan, planHash: item?.planHash ?? plan.planHash, localDraft: undefined, hasRemoteConflict: false,
                updatedAt: item?.updatedAt, savedSnapshot: item?.planHash ? { title: review.beforeTitle, content: review.before, planHash: item.planHash, updatedAt: item.updatedAt } : undefined,
                title: review.beforeTitle, content: review.before }
            : plan,
        ),
      )
      setAgentArtifacts((current) =>
        current.map((artifact) =>
          artifact.backendArtifactId === review.backendArtifactId
            ? {
                ...artifact,
                title: review.beforeTitle,
                content: review.before,
                rawContent: review.before,
                planLocalDraft: undefined,
              }
            : artifact,
        ),
      )

      setPendingPlanReview(null)
      setChapterSaveState('saved')
      setChapterSaveMessage(`计划《${review.beforeTitle}》已恢复到本次修订前。`)
    } catch (error) {
      if (!currentReviewMatches(review)) return
      setChapterSaveState('error')
      setChapterSaveMessage(
        error instanceof Error ? error.message : '撤销计划修订失败，请稍后重试。',
      )
    } finally {
      if (isCurrentNovel()) setPendingPlanReviewBusy(false)
    }
  }

  function handleRequestRejectPendingPlanReview() {
    if (!pendingPlanReview || pendingPlanReviewBusy || !currentReviewMatches(pendingPlanReview)) {
      return
    }

    setWorkspaceDialog({
      title: pendingPlanReview.isCreate && !pendingPlanReview.partialAccepted ? '撤销这份新建的计划？' : '拒绝全部待审计划修改？',
      description: pendingPlanReview.isCreate && !pendingPlanReview.partialAccepted
        ? `《${pendingPlanReview.title}》是 AI 本次新建的计划，撤销后会从计划文件夹移除。`
        : `《${pendingPlanReview.title}》将撤回仍待审的修改，已采纳的内容不会被撤回。`,
      confirmLabel: '全部拒绝',
      cancelLabel: '取消',
      tone: 'danger',
      onConfirm: () => handleRevertPendingPlanReview(),
    })
  }

  // 计划块级采纳（片段右下角✓）：把该变更块写进审查基线；全部块定夺完毕即视为整份保留
  function handleAcceptPlanReviewHunk(hunkIndex: number, paragraph = false) {
    const review = pendingPlanReview
    if (!review || pendingPlanReviewBusy || !currentReviewMatches(review)) {
      return
    }

    const resolved = resolvePlanReviewUnit(review, hunkIndex, 'accept', paragraph)
    if (!resolved) return
    if (buildReviewDiff(resolved.before, review.after).hunkCount === 0) {
      handleKeepPendingPlanReview()
      return
    }

    setPendingPlanReview({ ...review, before: resolved.before, alignment: resolved.alignment, partialAccepted: true })
  }

  // 计划块级撤回：把该变更块从计划内容中还原并回写云端；全部块定夺完毕即结束审查
  async function handleRejectPlanReviewHunk(hunkIndex: number, paragraph = false) {
    const review = pendingPlanReview
    if (!review || pendingPlanReviewBusy || !currentReviewMatches(review)) {
      return
    }

    const resolved = resolvePlanReviewUnit(review, hunkIndex, 'reject', paragraph)
    if (!resolved) return
    if (review.isCreate && !review.partialAccepted && !resolved.after) {
      await handleRevertPendingPlanReview()
      return
    }

    await applyPlanReviewResolution(review, resolved, false)
  }

  async function handleEditPlanReviewLine(line: number, expected: string, replacement: string) {
    const review = pendingPlanReview
    if (!review || pendingPlanReviewBusy || !currentReviewMatches(review)) return false
    const edit = reviewLineEdit(review.after, line, expected, replacement)
    return edit ? handleEditPlanReviewRange(review.after, edit.content, edit.exact) : false
  }

  async function handleEditPlanReviewRange(expected: string, content: string, exact?: ReviewEditSpan) {
    const review = pendingPlanReview
    if (!review || pendingPlanReviewBusy || !currentReviewMatches(review) || review.after !== expected) return false
    const resolved = authorReviewEdit(review.before, expected, content, review.alignment, !review.runId, exact)
    return resolved ? applyPlanReviewResolution(review, resolved, true) : false
  }

  async function applyPlanReviewResolution(review: PlanPendingReview, resolved: { before: string; after: string; alignment: ReviewAlignment }, authorEdit: boolean) {
    if (resolved.after === review.after) return true
    setPendingPlanReviewBusy(true)
    try {
      const version = await reviewVersion(review)
      if (!version) return false
      const item = await updateNovelPlanFile(review.backendArtifactId, { content: resolved.after, ...version })
      if (!currentReviewMatches(review)) return false
      onSaved?.()

      // 本地计划夹/产物列表同步到撤回后的内容
      setServerPlanFiles((current) =>
        current.map((plan) =>
          plan.backendArtifactId === review.backendArtifactId
            ? { ...plan, planHash: item?.planHash ?? plan.planHash, localDraft: undefined, hasRemoteConflict: false,
                updatedAt: item?.updatedAt, savedSnapshot: item?.planHash ? { title: plan.title, content: resolved.after, planHash: item.planHash, updatedAt: item.updatedAt } : undefined,
                content: resolved.after }
            : plan,
        ),
      )
      setAgentArtifacts((current) =>
        current.map((artifact) =>
          artifact.backendArtifactId === review.backendArtifactId
            ? { ...artifact, content: resolved.after, rawContent: resolved.after, planLocalDraft: undefined }
            : artifact,
        ),
      )

      const nextReview = buildReviewDiff(resolved.before, resolved.after).hunkCount === 0 ? null : { ...review, before: resolved.before, after: resolved.after, alignment: resolved.alignment, partialAccepted: authorEdit || review.partialAccepted }
      if (!nextReview) {
        setPendingPlanReview(null)
        setChapterSaveState('saved')
        setChapterSaveMessage(authorEdit ? `已保存作者修改，计划《${review.title}》审查完成。` : `已撤回该处变更，计划《${review.title}》审查完成。`)
      } else {
        setPendingPlanReview(nextReview)
        setChapterSaveState('saved')
        setChapterSaveMessage(authorEdit ? '已保存作者修改。' : '已撤回该处计划变更。')
      }
      if (authorEdit && item?.content === resolved.after) onAuthorEdit?.(
        { content: review.after, review, version: planEditVersion({ planHash: version.expectedPlanHash, updatedAt: version.expectedUpdatedAt, title: version.expectedTitle }) },
        { content: resolved.after, review: nextReview, version: planEditVersion(item) },
      )
      return true
    } catch (error) {
      if (!currentReviewMatches(review)) return false
      setChapterSaveState('error')
      setChapterSaveMessage(error instanceof Error ? error.message : (authorEdit ? '保存作者修改失败，请稍后重试。' : '撤回该处计划变更失败，请稍后重试。'))
      return false
    } finally {
      if (isCurrentNovel()) setPendingPlanReviewBusy(false)
    }
  }

  // 计划块级✕撤回入口：自定义弹窗确认后才真正回滚该处片段
  function handleRequestRejectPlanReviewHunk(hunkIndex: number, paragraph = false) {
    if (!pendingPlanReview || pendingPlanReviewBusy || !currentReviewMatches(pendingPlanReview)) {
      return
    }

    const resolution = resolvePlanReviewUnit(pendingPlanReview, hunkIndex, 'reject', paragraph)
    if (!resolution) return
    const deletesPlan = pendingPlanReview.isCreate && !pendingPlanReview.partialAccepted && !resolution.after
    setWorkspaceDialog({
      title: paragraph ? '拒绝这一段计划修改？' : '撤回这一处计划变更？',
      description: paragraph ? (deletesPlan ? '这是本次新建计划最后一段待审内容，拒绝后将移除该计划。' : '仅撤回该段修改，其他待审内容及已采纳的内容不会受到影响。') : '这一处绿色/红色片段将恢复为 AI 修订前的内容，撤回后不可恢复。',
      confirmLabel: paragraph ? '拒绝' : '撤回',
      cancelLabel: '取消',
      tone: 'danger',
      onConfirm: () => handleRejectPlanReviewHunk(hunkIndex, paragraph),
    })
  }
  return { handleKeepPendingPlanReview, handleRevertPendingPlanReview, handleRequestRejectPendingPlanReview, handleAcceptPlanReviewHunk, handleRequestRejectPlanReviewHunk, handleEditPlanReviewLine, handleEditPlanReviewRange }
}
