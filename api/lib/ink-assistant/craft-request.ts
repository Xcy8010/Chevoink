type Shelf = 'skill' | 'style'
type List = { kind: 'shelf'; shelf: Shelf; enabled: boolean; search: string; page: number; source?: { novelId: string; sessionId?: string } }
type Change =
  | { kind: 'toggle'; shelf: Shelf; name: string; enable: boolean }
  | { kind: 'sample'; orders: number[]; name: string }
  | { kind: 'study'; name: string }
export type CraftCommand = (List | Change) & { bookTitle?: string }
export type CraftOffer = {
  version: 1; owner: string; turnId: string; deadline: number; novelId: string; title: string; sessionId?: string
  command: CraftCommand; stage: 'preview' | 'apply' | 'page'; stamp: string; readApproved?: true
}
export type CraftRequest = CraftCommand | { kind: 'confirm'; offer: CraftOffer }
