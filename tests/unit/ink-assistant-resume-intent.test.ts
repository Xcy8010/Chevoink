import { describe, expect, it } from 'vitest'
import { resumeIntent } from '../../api/lib/ink-assistant/resume-intent.js'

describe('小墨接续原会话的授权边界', () => {
  it.each([
    '小墨，接手原会话，从之前的进度继续未完成的部分。',
    '恢复上次任务', '请继续刚才中断的任务', '把上一次没写完的部分接着写完',
    '帮我找回原任务的工作点，继续做剩下的部分，不要重做已完成的部分。',
    '上次的任务暂停了，接下来请继续做完', '接着做上次没做完的部分',
    '接管原会话并完成剩下的部分', '从上一个断点继续执行，别从头开始。',
    '让原会话接着完成之前没做完的部分', '把原来暂停的任务恢复一下',
  ])('resumes from the last explicit reference in %s', text => {
    expect(resumeIntent(text)).toEqual({ scope: 'previous' })
  })

  it('selects only explicit conversations and works, including punctuation in their names', () => {
    expect(resumeIntent('帮我继续《雾里有灯》「码头，雨夜」暂停的任务')).toEqual({ scope: 'named', book: '雾里有灯', title: '码头，雨夜' })
    expect(resumeIntent('在《别去》里继续未完成的任务')).toEqual({ scope: 'unspecified', book: '别去' })
    expect(resumeIntent('小墨帮我接手当前会话，继续上次中断的任务。')).toEqual({ scope: 'current' })
    expect(resumeIntent('请从原进度继续')).toEqual({ scope: 'unspecified' })
  })

  it.each(['接手原会话', '接管「旧稿」', '帮我接手当前暂停的任务', '接管上次没写完的任务'])('inspects %s without permission to execute', text => {
    expect(resumeIntent(text)?.inspectOnly).toBe(true)
  })

  it.each([
    '继续', '继续写三章', '继续暂停任务', '继续暂停当前任务', '上次做到哪了', '这个任务恢复了吗？',
    '不要恢复上次任务', '请别继续原任务', '继续上次任务，等我确认', '先不恢复原任务',
    '如果恢复上次任务，会花多少钱', '上次任务能不能继续', '例如恢复上次任务', '“恢复上次任务”',
    '把「恢复原任务」翻译成英文', '请提醒我恢复上次任务', '等我说继续再恢复原任务',
    '任务继续，不要花钱', '不花钱才恢复刚才中断的任务', '继续上次任务，算了',
    '请把这句发给会话：恢复上次任务', '把下面的文字发给我\n恢复上次任务',
    '附件上写着恢复上次任务', '恢复《甲》《乙》的任务', '继续「甲」「乙」的任务',
  ])('cannot start work from %s', text => {
    expect(resumeIntent(text)).toBeUndefined()
  })

  it.each(['恢复上次任务，人物改成阿木', '请继续原任务，再写三章', '接着做没完成的部分，改用自定义模型',
    '继续当前任务，限时十分钟', '继续原任务，同时给我发邮件', '继续上次任务并自动批准'])('retains additional instructions in %s for a separate confirmation', text => {
    expect(resumeIntent(text)?.needsSupplement).toBe(true)
  })
})
