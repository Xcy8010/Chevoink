import type { Plan } from './allowance.js'
import type { CoverIdentity } from './cover-proposal.js'
import type { ControlAccount, ControlJournal } from './store.js'

type Rule = 'allow' | 'ask' | 'deny'
export type Permissions = { generate?: Rule; apply?: Rule }
// The account journal supplies owner isolation. A grant buys one private
// jacket per verified request, never a publication or a replacement.
export type PictureGrant = { id: string; book: string; plan: Plan; epoch: number }
export type Purchase = { kind: 'click' | 'rule' } | { kind: 'grant'; id: string }

export const rememberLabel = '始终允许按明确请求用创作额度为本书生图'
export function pictureGrant(account: ControlAccount, target: CoverIdentity, plan: Plan) {
  return account.pictureGrants?.find(g => g.epoch === account.epoch && g.book === target.id && g.plan === plan)
}

export async function purchasePermission(tx: ControlJournal, target: CoverIdentity, plan: Plan): Promise<Purchase | undefined> {
  const rules = await tx.gallery.permissions?.()
  if (rules?.generate === 'deny' || rules?.generate === 'ask') return
  if (rules?.generate === 'allow') return { kind: 'rule' }
  const grant = pictureGrant(tx.account, target, plan)
  if (grant) return { kind: 'grant', id: grant.id }
}

export function replaceGrant(account: ControlAccount, grant: PictureGrant) {
  account.pictureGrants = [...(account.pictureGrants ?? []).filter(g => g.book !== grant.book), grant]
}
