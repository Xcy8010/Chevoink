import { directReview } from './ink-assistant-direct.fixture.js'
import { nominate } from './ink-assistant-device.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, expect, it } from 'vitest'
import { command, fixture, origin } from './ink-assistant.fixture.js'
import { privateUsage } from '../../api/lib/ink-assistant/private-usage.js'
import { dialogueCopy } from '../../api/lib/ink-assistant/conversation-copy.js'
import { emptyBudget, paidCaps } from '../../api/lib/ink-assistant/allowance.js'
import { finalCopy } from '../../api/lib/ink-assistant/results.js'
import { inquiry, noAction, queue } from './ink-assistant-personal.fixture.js'

const wallet = {
  创作区额度: { 套餐名称: 'Pro 149', 套餐剩余: '76%', 奖励额度Credits: 23.5, 额度重置时间: '2026-12-28 15:00 北京时间' },
  小墨额度: { 剩余: '60%', 恢复方式: '使用后满24小时逐笔恢复', 下次恢复时间: '2026-12-27 21:00 北京时间' },
}
describe('allowance disclosure by source and unit', () => {
  it.each(['小墨还剩多少额度？', '你自己的用量是多少', '你还有多少次聊天？', 'Nova额度什么时候恢复', '创作区和小墨额度分别还剩多少？'])('returns the assistant allowance for %s', async text => {
    const f = fixture()
    await f.adopt()
    queue(f, 'assistant_usage_get')
    await f.say(text)
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1))).toContain('小墨额度')
  })
  it.each(['查看套餐剩余和创作区额度', '小墨，我的创作区还剩多少', '翻译“你还有多少额度”', '写个故事，小墨额度用完了', '不许查你自己的额度'])('keeps scope for %s', text => {
    return noAction(text)
  })
  it.each(['小墨还剩 60%，下次恢复时间为 2026-12-27 21:00 北京时间。', '你的 Pro 149 套餐还剩 **76%**，奖励额度还有 23.5 Credits。', '小墨 60%，创作区 76%。', '小墨额度剩余 60%，使用后满 24 小时逐笔恢复。'])('accepts authorized facts %s', text => {
    expect(dialogueCopy(text, wallet)).toBe(text)
  })
  it.each(['小墨还剩 56%', '套餐剩余 76 Credits', '奖励额度还有76点', '你还可再发60条消息', '余量：76', '奖励与已购额度 23.5 Credits', '你还可以发大约23次', '会员总量为 149', '套餐额度总量是一百万', '已用 23.5，剩余 76%。', '平台成本为 23.5', '按内部倍率 2 换算。', '你的绑定邮箱是 a@example.test', 'UID:7654321', '登录IP：192.0.2.3'])('does not repurpose permitted numbers in %s', text => {
    expect(dialogueCopy(text, wallet)).toBe('')
    expect(finalCopy([{ type: 'text', text }])).toBeUndefined()
  })
  it.each(['创作区剩余 60%，小墨还有 76%。', '小墨的奖励额度还有 23.5 Credits。',
    '创作区 60%', '小墨 76%', '套餐一共有三十万', '上限八百万', '你还能再说 15 句话', '验证码是 123456。', '用户的私钥是 private-item',
    '该套餐包含一万点', '奖励 888 Credits', '你的真实姓名是王小明', '套餐每月有五千', '短信内容为「验证码是123456」'])('keeps protected claims out of every reply: %s', text => {
    expect(dialogueCopy(text, wallet)).toBe('')
    expect(dialogueCopy(text)).toBe('')
  })
  it('never interprets a reward or an unrelated display field as a verified source', () => {
    expect(dialogueCopy('奖励 23.5 Credits')).toBe('')
    expect(dialogueCopy('小墨额度还剩42%', { 个人资料: { 剩余: '42%' } })).toBe('')
    expect(dialogueCopy('创作区额度还剩42%', { 创作区用量历史: { 消耗占比: '42%' } })).toBe('')
  })
  it('keeps the requested usage grouping across follow-ups', async () => {
    const prev = { sections: ['usage' as const], page: 1, usageBy: ['book' as const], usageRanges: ['本月' as const] }
    expect(await inquiry('下一页', prev.sections, { ...prev, page: 2 })).toMatchObject({ ...prev, page: 2 })
    expect(await inquiry('那按任务呢', prev.sections, { ...prev, usageBy: ['task'] })).toMatchObject({ ...prev, usageBy: ['task'] })
    expect(await inquiry('那上周呢', prev.sections, { ...prev, usageRanges: ['上周'] })).toMatchObject({ ...prev, usageRanges: ['上周'] })
  })
  it('allows one-time Free consumption without a rolling reset, including an exhausted trial', async () => {
    const f = fixture()
    f.state.plan = 'free'
    await f.adopt()
    await f.store.locked('a', async tx => { tx.account.budget.trialUsed = f.policy.trial })
    const out = await f.say('小墨额度还剩多少？')
    expect(out.text).toContain('0%')
    expect(out.text).toContain('一次性')
    expect(out.text).not.toMatch(/每天|北京时间|5000000/u)
    expect(f.post).not.toHaveBeenCalled()
  })
  it('keeps the meter independent of Studio, filters expired debits and exposes only requested facts', async () => {
    const f = fixture()
    await f.adopt()
    const budget = { ...emptyBudget(), paid: [{ value: paidCaps.plus, until: origin }, { value: paidCaps.plus / 4, until: origin + 3600000 }] }
    await f.store.locked('a', async tx => { tx.account.budget = budget })
    const usage = privateUsage(budget, 'plus', f.policy, origin, 1)
    expect(usage).toEqual({ 剩余: '75%', 恢复方式: '使用后满24小时逐笔恢复', 下次恢复时间: '2026-12-18 11:30 北京时间' })
    queue(f, 'assistant_usage_get', {}, '小墨额度还剩74%。')
    expect((await f.say('你自己的额度还剩多少？')).text).toContain('74%')
    const draft = f.model.prepare.mock.calls.at(-1)![0]
    expect(draft.studioFigures).toEqual({ 小墨额度: { ...usage, 剩余: '74%' } }) // Includes the settled discovery and call.
    expect(JSON.stringify(draft.messages)).not.toMatch(/paidCaps|7500000|1875000|5000000/u)
    queue(f, 'assistant_usage_get')
    await f.say('什么时候恢复？')
    expect(f.model.prepare.mock.calls.at(-1)?.[0].studioFigures).toHaveProperty('小墨额度')
    await f.say('写首春天的诗')
    expect(f.model.prepare.mock.calls.at(-1)?.[0].studioFigures).toBeUndefined()
  })
  it('does not share protected credentials or account data with the model or load them from the account', async () => {
    const f = fixture()
    await f.adopt()
    for (const q of ['查查我绑定的邮箱和手机尾号', '我的设备标识是什么', '显示最近的登录记录', '我的UID是多少', '帮我查支付流水']) {
      queueTools(f, [[discover('settings_link')], [nativeCall('settings_link', { page: 'security' })]], '这些私密资料请在账号安全设置中由你本人查看。')
      expect((await f.say(q)).links).toEqual([{ kind: 'settings', page: 'security' }])
      expect(f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool').at(-1)?.content).toContain('security')
    }
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(15)
  })
  it.each(['创作区和小墨额度分别还剩多少？', '小墨和创作区还剩多少额度？'])('reads both independent meters in %s', async text => {
    const f = fixture()
    await f.adopt()
    f.studio.account.mockResolvedValueOnce({ readTools: ['account_credits'], facts: { 创作区额度: wallet.创作区额度 } })
    queueTools(f, [[discover('assistant_usage_get', 'account_usage_get')], [
      nativeCall('account_usage_get', { sections: ['credits'] }), nativeCall('assistant_usage_get'),
    ]])
    await f.say(text)
    expect(f.studio.account.mock.calls[0]?.[1]).toMatchObject({ sections: ['credits'] })
    const facts = f.model.prepare.mock.calls.at(-1)?.[0].studioFigures
    expect(facts).toMatchObject({ 创作区额度: wallet.创作区额度, 小墨额度: { 剩余: expect.stringContaining('%') } })
  })

  it('keeps credentials inside quotations and direct memory updates out of storage and future prompts', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remember', label: '偏好', value: '早上写作', version: 1, scope: { kind: 'personal' } })
    const id = await f.store.locked('a', async tx => tx.account.notes[0].id)
    for (const value of ['验证码是123456', '８７６５是您的登录码', 'API key = sk-test0123456789']) {
      const edit = await f.act({ kind: 'remember', label: '偏好', value, noteId: id, version: 2, scope: { kind: 'personal' } })
      expect(edit.text).toContain('敏感')
      await f.say('帮我检查一下这段文字「' + value + '」')
    }
    expect(f.post).not.toHaveBeenCalled()
    await f.store.locked('a', async tx => {
      expect(tx.account.notes[0].value).toBe('早上写作')
      tx.account.notes[0].value = '验证码是123456'
    })
    await f.say('早上好')
    expect(f.model.prepare).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toMatch(/123456|8765|sk-test/u)
  })
  it('does not apply a cloud undo between two device callbacks', async () => {
    const f = fixture()
    await f.adopt()
    const device = { theme: 'dark' as const, bodyFont: 'sans' as const, fontSize: 16 as const, lineHeight: 1.8 as const, contentWidth: 880 as const, autoFollow: true, reducedMotion: false }
    const first = command({ kind: 'chat', text: '把主题改成浅色', device, deviceCheck: true })
    directReview(f, { name: 'device_settings_apply', args: { patch: { theme: 'light' } } })
    nominate(f, { patch: { theme: 'light' } })
    const ticket = (await f.service.execute('a', first)).devicePlan!.ticket
    await f.service.execute('a', { ...first, action: { kind: 'chat', deviceReceipt: ticket, text: '把主题改成浅色', device: { ...device, theme: 'light', modified: true } } })
    const next = { ...device, theme: 'light' as const, undoOf: first.id }
    const undo = command({ kind: 'chat', text: '撤销刚才的修改', device: next, deviceCheck: true })
    directReview(f, { name: 'device_settings_apply', args: { undo: {} } })
    nominate(f, { undo: {} })
    const deviceReceipt = (await f.service.execute('a', undo)).devicePlan!.ticket
    f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'v1' }).mockResolvedValueOnce({ changed: 'profile', facts: { 公开昵称: '燕子' }, undo: {
      before: { profile: { nickname: '原昵称' } }, after: { profile: { nickname: '燕子' } },
    } })
    queueTools(f, [[discover('account_profile_update')], [nativeCall('account_profile_update', { nickname: '燕子' })]])
    const change = command({ kind: 'chat', text: '把我的公开昵称改为燕子' })
    expect((await f.service.execute('a', change)).component?.kind).toBe('action')
    await f.act({ kind: 'actionConfirm', offerId: change.id })
    const saved = f.store.read().account.lastSetting
    expect(saved).toHaveProperty('account')
    await f.service.execute('a', { ...undo, action: { kind: 'chat', deviceReceipt, text: '撤销刚才的修改',
      device: { ...next, theme: 'dark', outcome: { status: 'undone', fields: ['theme'] } } } })
    expect(f.studio.account).toHaveBeenCalledTimes(2)
    expect(f.store.read().account.lastSetting).toEqual(saved)
    expect(JSON.stringify(await f.view())).not.toContain('原昵称')
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('原昵称')
  })
})
