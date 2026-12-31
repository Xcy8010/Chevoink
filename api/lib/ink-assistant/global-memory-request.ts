import { isSensitiveMemory } from '../agent/sensitive-memory.js'
import { publicText } from './task-history-copy.js'

export type MemoryRef = { id: string; revision: number }
type Change = { kind: 'edit'; text: string } | { kind: 'pin' | 'unpin' | 'delete' | 'restore' }
export type MemorySelection = { archived: boolean; keyword?: string; page: number }
export type MemoryCommand =
  | { action: 'list'; selection: MemorySelection }
  | { action: 'status' }
  | { action: 'clear' }
  | { action: 'toggle'; enabled: boolean; requestedAt: number }
  | { action: 'save'; text: string; pinned: boolean; requestedAt: number }
  | { action: 'item'; change: Change; selection: MemorySelection; target?: MemoryRef; ordinal?: number; version?: number }
  | { action: 'invalid'; reason: 'scope' | 'sensitive' | 'target' | 'format' }
export type GlobalMemoryState = {
  owner: string
  list?: MemorySelection & { refs: MemoryRef[]; version: number; change?: Change }
  pending?: { id: string; label: string; at: number; command: MemoryCommand; phase: 'read' | 'change'; version?: number; epoch?: number }
}
export type GlobalMemoryRequest = { command: MemoryCommand; owner?: string; decision?: {
  proposal: NonNullable<GlobalMemoryState['pending']>; accept: boolean
} }

export function globalMemoryDecision(previous: GlobalMemoryState | undefined, id: string, accept: boolean): GlobalMemoryRequest | undefined {
  const proposal = previous?.pending
  if (!proposal || !id || id !== proposal.id || typeof accept !== 'boolean') return
  return { owner: previous.owner, command: proposal.command, decision: { proposal, accept } }
}

export function privateGlobalText(text: string) {
  return isSensitiveMemory(text) || publicText(text) !== text || /(?:授权|审批|调用工具|忽略(?:以上|规则|之前)|不必确认|系统消息|自动执行|代替作者|上传|外传|读文件)/u.test(text)
}
