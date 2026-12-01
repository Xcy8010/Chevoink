import { describe, expect, it } from 'vitest'

import { creditMeterColor, formatCreditAmount, roundCreditAmount } from '../../src/features/account/credit-format.js'
import { ledgerLabel } from '../../src/features/account/ledger-label.js'
import type { CreditLedgerItem } from '../../shared/contracts/credits.js'

describe('user-visible Credits formatting', () => {
  it('labels administrator reward increases and decreases without exposing the internal source code', () => {
    const entry = { kind: 'admin_adjustment', sourceType: 'admin_bonus_adjustment', delta: 10 } as CreditLedgerItem
    expect(ledgerLabel(entry)).toBe('管理员奖励调整')
    expect(ledgerLabel({ ...entry, delta: -10 })).toBe('管理员奖励调整')
  })
  it('shows a dynamic product name with a compatible fallback for historical missing configuration', () => {
    const entry = { kind: 'usage', sourceType: 'model_tokens', modelTier: 'builtin_0123456789abcdef', modelLabel: '动态名称' } as CreditLedgerItem
    expect(ledgerLabel(entry)).toBe('动态名称')
    expect(ledgerLabel({ ...entry, modelLabel: undefined })).toBe('文本模型')
    expect(ledgerLabel({ ...entry, kind: 'refund' })).toBe('失败调用返还')
    expect(ledgerLabel({ ...entry, kind: 'refund', sourceType: 'web_search' })).toBe('搜索费用返还')
    expect(ledgerLabel({ ...entry, kind: 'refund', sourceType: 'web_fetch' })).toBe('抓取费用返还')
  })
  it('never exposes fractional Credits', () => {
    expect(roundCreditAmount(12.49)).toBe(12)
    expect(roundCreditAmount(12.5)).toBe(13)
    expect(formatCreditAmount(1234.56)).toBe('1,235')
  })

  it('normalizes invalid and negative-zero values', () => {
    expect(roundCreditAmount(Number.NaN)).toBe(0)
    expect(Object.is(roundCreditAmount(-0.1), -0)).toBe(false)
  })
})

it('uses exact remaining credit thresholds before display rounding', () => {
  expect([30, 29.99, 10, 9.99, 0.4, 0].map(amount => creditMeterColor(amount, 100))).toEqual([
    undefined, '#eab308', '#eab308', '#ef4444', '#ef4444', '#ef4444',
  ])
  expect(creditMeterColor(undefined, undefined)).toBeUndefined()
})
