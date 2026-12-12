import { useQueryClient } from '@tanstack/react-query'
import { Heart } from 'lucide-react'

import { useToast } from '@/components/ui/toast-context'
import { useShellStore } from '@/store/useShellStore'
import { cn } from '@/lib/utils'
import type { Comment, ListCommentsResponse, ListUserRepliesResponse, PostDetailPayload } from '../../../../shared/contracts'
import { setCommentLike } from '../api'
import { patchReaction } from '../reaction-cache'
import { useReaction } from '../useReaction'
import { formatCompactCount } from '../utils'

export default function CommentLikeButton({ comment }: { comment: Comment }) {
  const client = useQueryClient()
  const toast = useToast()
  const signedIn = useShellStore(shell => Boolean(shell.sessionUser))
  const { id, targetType, targetId, author } = comment
  const like = useReaction('comment-like', id, comment.likedByViewer, comment.likeCount, async next => {
    const { liked, likeCount } = await setCommentLike(id, next)
    const patch = <T extends { id: string }>(items: T[]) =>
      items.map(item => item.id === id ? { ...item, likedByViewer: liked, likeCount } : item)

    if (targetType === 'post') {
      patchReaction<PostDetailPayload>(client, ['community', 'post-detail', targetId],
        data => ({ ...data, comments: patch(data.comments) }))
    } else {
      patchReaction<ListCommentsResponse['data']>(client, ['comments', 'novel', targetId],
        data => ({ ...data, items: patch(data.items) }))
    }
    patchReaction<ListUserRepliesResponse['data']>(client, ['community', 'user-replies', author.id], data =>
      data.items.some(item => item.id === id) ? { ...data, items: patch(data.items) } : undefined,
    )
  })

  return (
    <button
      type="button"
      aria-label={`点赞，${like.count} 个赞`}
      aria-pressed={like.active}
      disabled={like.busy}
      onClick={() => signedIn ? like.toggle() : toast.error('登录后才能点赞')}
      className={cn(
        'press-feedback inline-flex items-center gap-1 transition-colors',
        like.active ? 'text-[var(--color-brand)]' : 'hover:text-[var(--text-primary)]',
      )}
    >
      <Heart className={cn('h-3.5 w-3.5', like.active && 'fill-current')} />
      {targetType === 'post' ? formatCompactCount(like.count) : like.count || '点赞'}
    </button>
  )
}
