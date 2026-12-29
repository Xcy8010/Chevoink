import { type CommunityQuery, type CommunityRef, type ConversationArea,
  type NoticeArea } from './community-read-projection.js'

export type MarkArea = NoticeArea | ConversationArea | 'interactions' | 'followers'
export type Mark = { action: 'mark'; area: MarkArea; refs?: CommunityRef[]; peer?: string; wholeConversation?: true }
type Read = { action: 'read'; query: CommunityQuery } | { action: 'summary'; area?: MarkArea }
export type CommunityReadRequest = (Read | Mark | { action: 'clarify'; reason: 'private' | 'mark' | 'target' | 'unsafe' }) &
  { context?: { owner: string; at: number } }
