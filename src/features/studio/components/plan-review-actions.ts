import type { Dispatch, SetStateAction } from 'react'
import { updateNovelPlanFile, type NovelPlanFileItem } from '../api'
import { useAgentStore } from '../agent/agentStore'
import { buildReviewDiff, resolveReviewHunk, resolveParagraphReview } from './diff'
import type { AgentArtifact, PlanPendingReview, SaveState, WorkspaceConfirmation, WorkspacePlanFile } from '../types'

type PlanReviewActions = {
  readCurrentPlan: (id:string) => Promise<NovelPlanFileItem | undefined>
  savedPlanFiles?: WorkspacePlanFile[]
  isCurrentNovel?: () => boolean
  onSaved?: () => void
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
  readCurrentPlan, isCurrentNovel = () => true, onSaved, pendingPlanReview, getCurrentReview = () => pendingPlanReview, pendingPlanReviewBusy, setPendingPlanReview, setPendingPlanReviewBusy, setServerPlanFiles, setAgentArtifacts, setSelectedTreeItemId, setChapterSaveState, setChapterSaveMessage, setWorkspaceDialog,
}: PlanReviewActions) {
  function currentReviewMatches(review: PlanPendingReview) {
    const current = getCurrentReview()
    return isCurrentNovel() && current?.id === review.id && current.before === review.before && current.after === review.after &&
      current.backendArtifactId === review.backendArtifactId && current.title === review.title &&
      current.beforeTitle === review.beforeTitle && current.isCreate === review.isCreate && current.partialAccepted === review.partialAccepted &&
      current.lastAppliedEvent?.runId === review.lastAppliedEvent?.runId && current.lastAppliedEvent?.seq === review.lastAppliedEvent?.seq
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
    useAgentStore.getState().markWorkspaceActivitiesAccepted({ toolNames: ['plan_save'] })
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
                savedSnapshot: item?.planHash ? { title: review.beforeTitle, content: review.before, planHash: item.planHash } : undefined,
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

    const resolved = (paragraph ? resolveParagraphReview : resolveReviewHunk)(review.before, review.after, hunkIndex, 'accept')
    if (buildReviewDiff(resolved.before, review.after).hunkCount === 0) {
      handleKeepPendingPlanReview()
      return
    }

    setPendingPlanReview({ ...review, before: resolved.before, partialAccepted: true })
  }

  // 计划块级撤回：把该变更块从计划内容中还原并回写云端；全部块定夺完毕即结束审查
  async function handleRejectPlanReviewHunk(hunkIndex: number, paragraph = false) {
    const review = pendingPlanReview
    if (!review || pendingPlanReviewBusy || !currentReviewMatches(review)) {
      return
    }

    const resolved = (paragraph ? resolveParagraphReview : resolveReviewHunk)(review.before, review.after, hunkIndex, 'reject')
    if (review.isCreate && !review.partialAccepted && !resolved.after) {
      await handleRevertPendingPlanReview()
      return
    }

    if (resolved.after === review.after) return
    setPendingPlanReviewBusy(true)
    try {
      const version = await reviewVersion(review)
      if (!version) return
      const item = await updateNovelPlanFile(review.backendArtifactId, { content: resolved.after, ...version })
      if (!currentReviewMatches(review)) return
      onSaved?.()

      // 本地计划夹/产物列表同步到撤回后的内容
      setServerPlanFiles((current) =>
        current.map((plan) =>
          plan.backendArtifactId === review.backendArtifactId
            ? { ...plan, planHash: item?.planHash ?? plan.planHash, localDraft: undefined, hasRemoteConflict: false,
                savedSnapshot: item?.planHash ? { title: plan.title, content: resolved.after, planHash: item.planHash } : undefined,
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

      if (buildReviewDiff(review.before, resolved.after).hunkCount === 0) {
        setPendingPlanReview(null)
        setChapterSaveState('saved')
        setChapterSaveMessage(`已撤回该处变更，计划《${review.title}》审查完成。`)
      } else {
        setPendingPlanReview({ ...review, after: resolved.after })
        setChapterSaveState('saved')
        setChapterSaveMessage('已撤回该处计划变更。')
      }
    } catch (error) {
      if (!currentReviewMatches(review)) return
      setChapterSaveState('error')
      setChapterSaveMessage(error instanceof Error ? error.message : '撤回该处计划变更失败，请稍后重试。')
    } finally {
      if (isCurrentNovel()) setPendingPlanReviewBusy(false)
    }
  }

  // 计划块级✕撤回入口：自定义弹窗确认后才真正回滚该处片段
  function handleRequestRejectPlanReviewHunk(hunkIndex: number, paragraph = false) {
    if (!pendingPlanReview || pendingPlanReviewBusy || !currentReviewMatches(pendingPlanReview)) {
      return
    }

    const deletesPlan = pendingPlanReview.isCreate && !pendingPlanReview.partialAccepted &&
      !(paragraph ? resolveParagraphReview : resolveReviewHunk)(pendingPlanReview.before, pendingPlanReview.after, hunkIndex, 'reject').after
    setWorkspaceDialog({
      title: paragraph ? '拒绝这一段计划修改？' : '撤回这一处计划变更？',
      description: paragraph ? (deletesPlan ? '这是本次新建计划最后一段待审内容，拒绝后将移除该计划。' : '仅撤回该段修改，其他待审内容及已采纳的内容不会受到影响。') : '这一处绿色/红色片段将恢复为 AI 修订前的内容，撤回后不可恢复。',
      confirmLabel: paragraph ? '拒绝' : '撤回',
      cancelLabel: '取消',
      tone: 'danger',
      onConfirm: () => handleRejectPlanReviewHunk(hunkIndex, paragraph),
    })
  }
  return { handleKeepPendingPlanReview, handleRevertPendingPlanReview, handleRequestRejectPendingPlanReview, handleAcceptPlanReviewHunk, handleRequestRejectPlanReviewHunk }
}
