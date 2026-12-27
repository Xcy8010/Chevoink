import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { paidCaps } from '../../api/lib/ink-assistant/allowance.js'
import { OfferBenefits } from '../../src/features/account/OfferBenefits.js'
import { packs, type PackId, type PlanId } from '../../shared/membership.js'

const lines = (id: PlanId | PackId) =>
  Array.from(renderToStaticMarkup(<OfferBenefits id={id} />).matchAll(/<span>([^<]+)<\/span>/g), item => item[1])

describe('assistant plans use the same benefits on plan selection and checkout', () => {
  it.each(['plus', 'pro69', 'pro149', 'pro299', 'ultra'] as const)('keeps Studio first and the public assistant comparison second for %s', id => {
    const benefits = lines(id)
    expect(benefits[0]).toMatch(/^创作区用量/)
    expect(benefits[1]).toBe(id === 'plus' ? '解锁你的私人助理小墨' : '小墨用量约为 Plus 的 ' + paidCaps[id] / paidCaps.plus + ' 倍')
    expect(benefits[2]).toBe('每周重置创作区额度')
    expect(benefits.join('')).not.toMatch(/Token|剩余|预算|元|次数|Credits|¥|￥/)
    for (const amount of Object.values(paidCaps)) expect(benefits.join('')).not.toContain(String(amount))
  })
  it('does not imply that any credit purchase or a Studio reset replenishes the one-time trial', () => {
    expect(lines('free')[0]).toContain('创作区')
    for (const id of ['free', ...Object.keys(packs)] as (PlanId | PackId)[]) {
      expect(lines(id).join('')).not.toMatch(/小墨|私人助理/)
    }
  })
})
