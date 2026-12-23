import DangerConfirmDialog from './DangerConfirmDialog'

export default function NovelDeleteConfirmDialog({ novelTitle, busy, onConfirm, onCancel }: {
  novelTitle: string | null
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return <DangerConfirmDialog open={novelTitle !== null} title="删除作品"
    description={`将永久删除《${novelTitle ?? ''}》，包括卷章正文、历史版本、计划及全部任务与对话记录，无法恢复。已发布作品需先下架。`}
    confirmLabel="删除作品" requiredText="确定删除" busy={busy}
    onConfirm={onConfirm} onCancel={onCancel} />
}
