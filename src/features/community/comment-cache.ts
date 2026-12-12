import type { QueryClient } from '@tanstack/react-query'
import { refreshAfterWrite } from './reaction-cache'
import type { CommentTargetType } from '../../../shared/contracts'

// Refresh the thread that was written, even if the reader has switched chapters
// or the author has already left the page by the time the request finishes.
export function refreshComments(client: QueryClient, type: CommentTargetType, id: string, viewerId?: string) {
  if (viewerId) void refreshAfterWrite(client, ['community', 'user-replies', viewerId])
  if (type === 'chapter') return refreshAfterWrite(client, ['chapter-comments', id])
  if (type === 'novel') {
    return Promise.all([
      refreshAfterWrite(client, ['comments', 'novel', id]),
      refreshAfterWrite(client, ['novel-detail', id]),
    ])
  }
  for (const list of ['posts', 'liked-posts', 'bookmarked-posts']) {
    void refreshAfterWrite(client, ['community', list])
  }
  void refreshAfterWrite(client, ['account', 'my-posts'])
  return refreshAfterWrite(client, ['community', 'post-detail', id])
}
