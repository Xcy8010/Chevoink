import DangerConfirmDialog from './DangerConfirmDialog'

const consequences = ['章节正文与历史版本会一起删除', '该作品下的全部任务与对话记录会被清除', '已发布的作品需要先下架才能删除']

export default function NovelDeleteConfirmDialog({ novelTitle, busy, onConfirm, onCancel }: {
  novelTitle: string | null
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return <DangerConfirmDialog open={novelTitle !== null} title="删除作品"
    description={`将永久删除《${novelTitle ?? ''}》。作品下的卷、章节正文、计划与全部任务对话都会一并清除，且无法恢复。`}
    bullets={consequences} confirmLabel="删除作品" requiredText="确定删除" busy={busy}
    onConfirm={onConfirm} onCancel={onCancel} />
}
