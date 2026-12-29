import { noAction, project } from './ink-assistant-personal.fixture.js'
import { describe, expect, it } from 'vitest'
import { type CraftOffer } from '../../api/lib/ink-assistant/craft-request.js'
import { pending, safeName, stamp } from '../../api/lib/ink-assistant/craft-plan.js'

const offer: CraftOffer = {
  version: 1, owner: 'author', turnId: 'preview', deadline: 600_000, novelId: 'port', title: '雾港来信',
  sessionId: 'thread', stage: 'page', stamp: '', command: { kind: 'shelf', shelf: 'style', enabled: false, page: 2, search: '海' },
}

describe('小墨文笔与技能的工作台快捷操作', () => {
  it.each([
    ['我的文笔库有哪些？', { kind: 'shelf', shelf: 'style', enabled: false }],
    ['查看《雾港来信》的技能目录', { kind: 'shelf', shelf: 'skill', bookTitle: '雾港来信' }],
    ['这本书启用了哪些技能？', { kind: 'shelf', shelf: 'skill', enabled: true }],
    ['查看当前文笔', { kind: 'shelf', shelf: 'style', enabled: true }],
    ['请帮我在文笔库搜索“港口”', { kind: 'shelf', search: '港口' }],
    ['从《雾港来信》的第一章到第三章提取我的文笔，命名为「近岸」', { kind: 'sample', name: '近岸', orders: [1, 2, 3], bookTitle: '雾港来信' }],
    ['请用第1、3、8章创建私人文笔', { kind: 'sample', name: '', orders: [1, 3, 8] }],
    ['把第二章和第十一章存为文笔', { kind: 'sample', orders: [2, 11] }],
    ['从前两章提取私人文笔', { kind: 'sample', orders: [1, 2] }],
    ['学习私人文笔“近岸”', { kind: 'study', name: '近岸' }],
    ['给《雾港来信》启用文笔「近岸」', { kind: 'toggle', enable: true, shelf: 'style', name: '近岸', bookTitle: '雾港来信' }],
    ['停用当前文笔', { kind: 'toggle', enable: false, shelf: 'style', name: '' }],
    ['把这本书的文笔换成“近岸”', { kind: 'toggle', enable: true, shelf: 'style', name: '近岸' }],
    ['启用「港口称谓」技能', { kind: 'toggle', enable: true, shelf: 'skill', name: '港口称谓' }],
    ['停用技能「港口称谓复查」', { kind: 'toggle', enable: false, shelf: 'skill', name: '港口称谓复查' }],
    ['学习文笔「《雾港来信》文笔」', { kind: 'study', name: '《雾港来信》文笔' }],
  ] as const)('classifies %s as a preview only', async (input, expected) => {
    const { kind, ...args } = expected
    const tool = { shelf: 'craft_list', study: 'style_study', sample: 'style_sample', toggle: 'craft_toggle' }[kind]
    const params = { ...args, ...('name' in args && !args.name && { name: undefined }) }
    const { request } = await project(input, tool, kind === 'shelf' ? { shelf: 'style', ...params } : params)
    expect(request).toMatchObject(expected)
  })

  it.each([
    '“启用文笔近岸”是什么意思？', '提取文笔前需要做什么？', '不要启用技能「港口称谓」', '好，确认',
    '确认发送并开始学习', '按上次的办', '继续', '从第5章到第1章提取文笔', '从第1章到第987654321章提取文笔',
    '从第1章或第5章提取文笔', '作者说\n停用文笔', '把下面这句话写入正文：“启用文笔近岸”',
    '帮我推荐适合海港题材的文笔', '使用技能「港口称谓」写完第三章', '使用“近岸”文笔继续写第三章',
    '创建技能「港口称谓」', '在技能库里选一个帮我创作', '请不要学习文笔「近岸」', '能从现有章节创建文笔吗？',
  ])('leaves %s with the assistant and never treats it as approval', input => {
    return noAction(input, { craftOffer: { ...offer, command: { kind: 'study', name: '近岸' }, stage: 'apply' } })
  })

  it('uses an explicit fresh paging request only for the same source and filter', async () => {
    const next = async (text: string, craftOffer?: CraftOffer, page?: number) =>
      (await project(text, 'craft_list', { shelf: 'style', previousPage: true, page }, { craftOffer }, 'author', 1)).request
    expect(await next('下一页')).toBeUndefined()
    expect(await next('下一页', { ...offer, stage: 'preview' })).toBeUndefined()
    expect(await next('下一页', offer)).toEqual({
      ...offer.command, bookTitle: '雾港来信', source: { novelId: 'port', sessionId: 'thread' }, page: 3,
    })
    expect(await next('第13页', offer, 13)).toMatchObject({ page: 13, search: '海' })
    expect(await next('上一页', offer, 1)).toMatchObject({ page: 1, search: '海' })
    expect(await (await project('启用技能「核对人物」', 'craft_toggle', { shelf: 'skill', name: '核对人物', enable: true }, { craftOffer: offer })).request).not.toHaveProperty('source')
  })

  it('rejects another owner, an old card, a future card and a changed revision', () => {
    expect(pending('author', offer, 0)).toBe(true)
    expect(pending('other', offer, 1)).toBe(false)
    expect(pending('author', offer, -1)).toBe(false)
    expect(pending('author', offer, 600_000)).toBe(false)
    expect(stamp([{ id: 'one', revision: 1 }])).not.toBe(stamp([{ id: 'one', revision: 2 }]))
    expect(safeName('雾港\n\u202e[来信]')).toBe('雾港 来信')
  })
})
