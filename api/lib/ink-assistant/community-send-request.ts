import type { CommunityRef } from './community-read-projection.js'

type Destination =
  | { kind: 'post' }
  | { kind: 'direct'; nickname: string }
  | { kind: 'direct'; conversationId: string; peerId: string; messageId?: string }
  | { kind: 'comment'; postId: string; parentId?: string }
type Draft = { kind: 'preview'; destination: Destination; content: string; source?: { owner: string; at: number; ref: CommunityRef } }
export type CommunitySendOffer = {
  version: 1; owner: string; turnId: string; deadline: number; stamp: string; draft: Draft
}
export type CommunitySendRequest =
  | Draft
  | { kind: 'confirm' | 'cancel'; offer: CommunitySendOffer }
  | { kind: 'clarify'; need: 'target' | 'body' }

export function validCommunityText(content: string) {
  return content.length > 0 && content.length <= 4000 && content.trim() === content &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(content.replace(/[\t\r\n]/gu, ''))
}
