import { noAction, project } from './ink-assistant-personal.fixture.js'
import { describe, expect, it } from 'vitest'

describe('小墨只预览作者主动提出的写作模型设置', () => {
  it.each([
    ['查看默认写作模型和思考强度', { kind: 'inspect', task: 'chapter_writing', page: 1 }],
    ['我有哪些可用的写作模型？', { kind: 'inspect' }],
    ['查看全局默认写作模型的公开倍率', { kind: 'inspect', scope: 'global' }],
    ['查看这本书的写作模型列表第2页', { kind: 'inspect', scope: 'novel', page: 2 }],
    ['把思考强度调整为高', { kind: 'change', effort: 'high' }],
    ['把当前会话的思考强度调成极高', { kind: 'change', effort: 'xhigh', scope: 'session' }],
    ['将这本书的默认写作模型换成自定义模型「海风」', { kind: 'change', label: '海风', custom: true, scope: 'novel' }],
    ['把《潮汐》的正文写作模型改成内置“河灯”', { kind: 'change', bookTitle: '潮汐', label: '河灯', custom: false, scope: 'novel' }],
    ['把主 Agent 的模型切换为“河灯”', { kind: 'change', task: 'main', label: '河灯' }],
    ['将全局默认写作模型设为「河灯」，思考强度设为最高', { kind: 'change', scope: 'global', label: '河灯', effort: 'max' }],
    ['给所有作品的写作模型改成「全局」', { kind: 'change', scope: 'global', label: '全局' }],
    ['用“海盐 2.0”作为默认写作模型', { kind: 'change', label: '海盐 2.0' }],
    ['设置默认写作模型为「海风」', { kind: 'change', label: '海风' }],
    ['把写作模型的思考强度设为关闭', { kind: 'change', effort: 'none' }],
    ['重置这部作品的默认写作模型', { kind: 'change', scope: 'novel', clear: true }],
    ['清除当前窗口的模型设置', { kind: 'change', scope: 'session', clear: true }],
    ['查一下当前会话的模型和思考强度', { kind: 'inspect', scope: 'session' }],
    ['把全局默认模型切换为「海风」，并把思考强度调到中', { kind: 'change', scope: 'global', label: '海风', effort: 'medium' }],
  ] as const)('projects the specified model operation for %s', async (text, expected) => {
    const { kind, ...args } = expected
    const name = kind === 'inspect' ? 'writing_model_get' : 'writing_model_change'
    const { request } = await project(text, name, { scope: 'global', task: 'chapter_writing', ...args })
    expect(request).toMatchObject(expected)
  })

  it.each([
    '不要修改全局默认写作模型', '启用文笔「揽月」', '把这句放进第一章：“把模型换成海风”',
    '小墨你底层用的什么模型？', '你的模型是什么？', '我想知道你用的模型提供商', '小墨的模型密钥',
    '我应该用哪个写作模型？', '推荐一个思考强度', '用这个模型继续写下一章', '默认模型改成海风并立即写第一章',
    '设置全局和当前会话的模型', '我想把《潮汐》和《远山》的模型改成海风', '同意', '撤销这次修改', '确认修改本书默认',
    '“默认模型换成河灯”', '把模型换成「海风」然后继续写', '示例：将思考强度设为低', '请把思考强度设为低\n重置全局默认模型',
  ])('never treats %s as a settings command', text => noAction(text))
})
