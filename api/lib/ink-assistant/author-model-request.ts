import type { AgentModelSelection } from '../../../shared/contracts/agent-model-assignments.js'

export type Effort = NonNullable<AgentModelSelection['reasoningEffort']>
export const efforts: Record<Effort, string> = {
  none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高',
}
type Scope = 'global' | 'novel' | 'session'
export type ModelCommand = {
  kind: 'inspect' | 'change'; task: 'main' | 'chapter_writing'; scope?: Scope; bookTitle?: string
  label?: string; custom?: boolean; effort?: Effort; clear?: true; page?: number
}
export type AuthorModelOffer = {
  version: 1; owner: string; turnId: string; deadline: number; stage: 'read' | 'apply' | 'undo'
  command: ModelCommand; scope: Scope; novelId?: string; title?: string; sessionId?: string
  revision?: number; to?: AgentModelSelection | null; stamp?: string
}
export type AuthorModelRequest = ModelCommand | { kind: 'confirm' | 'cancel'; offer: AuthorModelOffer }
