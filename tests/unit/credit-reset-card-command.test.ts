import { describe, expect, it } from 'vitest'
import { readCreditResetCardCommand } from '../../shared/credit-reset-card-command.js'

describe('trusted reset card commands', () => {
  it.each(['使用一张重置卡', '小墨，帮我用一张额度重置卡吧。', '小墨，请立即使用1张用量重置卡！'])('recognizes %s as an explicit use', prompt => {
    expect(readCreditResetCardCommand(prompt)).toBe('use')
  })

  it.each(['查询重置卡使用记录', '小墨，查一下我的重置卡的使用历史？'])('recognizes %s as use history', prompt => {
    expect(readCreditResetCardCommand(prompt)).toBe('history')
  })

  it.each(['我的重置卡还有几张', '重置卡什么时候到期？', '小墨，看看剩余的重置卡有效期'])('recognizes %s as inventory', prompt => {
    expect(readCreditResetCardCommand(prompt)).toBe('query')
  })

  it.each(['别使用一张重置卡', '使用重置卡会发生什么？', '使用一张重置卡？', '小墨，写一句“使用重置卡”', '使用一张重置卡，再写一章',
    '「使用一张重置卡」', '使用两张重置卡', '小墨，可以使用一张重置卡吗？', '先不要使用重置卡。使用一张重置卡'])('denies implicit or ambiguous use for %s', prompt => {
    expect(readCreditResetCardCommand(prompt, true)).toBeNull()
  })

  it('permits the threshold expression only on the user-authored scheduler path', () => {
    const text = '额度低于10%时使用一张重置卡。'
    expect(readCreditResetCardCommand(text)).toBeNull()
    expect(readCreditResetCardCommand(text, true)).toBe('use')
  })
})
