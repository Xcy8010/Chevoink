// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { exportSelection, renderWorkFile } from '../../src/features/ink-assistant/thread/work-file'
import { takeInkImport } from '../../src/features/ink-assistant/ink-import'
import type { InkSessionState } from '../../src/features/ink-assistant/ink-context'
import type { InkFileLink } from '../../shared/contracts/ink-assistant'

const fake = vi.hoisted(() => ({ scope: { generation: 4 }, download: vi.fn(), save: vi.fn() }))
vi.mock('@/app/session-query-cache', () => ({ getSessionQueryScope: () => fake.scope }))
vi.mock('@/store/useShellStore', () => ({ useShellStore: { getState: () => ({ sessionUser: { id: 'a' }, authStatus: 'authenticated' }) } }))
vi.mock('@/features/studio/lib/export-download', () => ({ downloadNovelExportZip: fake.download }))
vi.mock('@/features/studio/lib/export-delivery', () => ({ saveExport: fake.save }))

const base = { kind: 'workFile', turnId: 'turn', title: '海港', novelId: 'work' } as const
function show(link: InkFileLink, generation = 4) {
  const file = new File(['灯塔'], '作品.txt')
  const node = document.createElement('div')
  const offers = new Map([['turn', { files: [file], generation }]])
  const ink = { owner: 'a', draft: { offers, forgetOriginals: () => offers.clear() } } as unknown as InkSessionState
  const jump = vi.fn()
  const dispose = renderWorkFile(node, link, ink, () => true, jump)
  const button = () => node.querySelector('button')!
  return { file, node, jump, dispose, button, ink }
}

describe('小墨本地文件入口', () => {
  it('按章传递多个目标，排除正文时只传指定资料，不将无效选择扩大到全书', () => {
    const exp = { ...base, operation: 'export' as const }
    expect(exportSelection({ ...exp, chapterIds: ['a', 'b'] })).toMatchObject({ chapterIds: ['a', 'b'], includeChapters: true, includePlans: false })
    expect(exportSelection({ ...exp, includeChapters: false, includeMemories: true })).toEqual({
      includeInfo: false, includeCatalog: false, includePlans: false, includeMemories: true, includeChapters: false,
    })
    for (const chapterIds of [[], ['a', 'a'], ['a', 'x/x']]) expect(() => exportSelection({ ...exp, chapterIds })).toThrow()
    expect(() => exportSelection({ ...exp, includeChapters: false })).toThrow()
  })
  it('单章仅下载一次，重绘仍能点击本机返回的位置打开', async () => {
    const link = { ...base, operation: 'export', chapterId: 'one', chapterTitle: '灯塔' } as const
    const { button, node, dispose, ink } = show(link)
    const openNative = vi.fn().mockResolvedValue(undefined)
    fake.download.mockResolvedValue({ blob: new Blob(), fileName: '灯塔.zip' })
    fake.save.mockResolvedValue({ name: '灯塔.zip', path: 'D:/下载/灯塔.zip', openNative })
    button().click()
    button().click()
    await vi.waitFor(() => expect(node.textContent).toContain('D:/下载/灯塔.zip'))
    expect(fake.download).toHaveBeenCalledExactlyOnceWith('work', { chapterIds: ['one'], includeChapters: true,
      includePlans: false, includeMemories: false, includeInfo: false, includeCatalog: false })
    dispose()
    node.replaceChildren()
    const close = renderWorkFile(node, link, ink, () => true, vi.fn())
    await vi.waitFor(() => expect(node.textContent).toContain('D:/下载/灯塔.zip'))
    button().click()
    expect(openNative).toHaveBeenCalledTimes(1)
    expect(fake.save).toHaveBeenCalledTimes(1)
    close()
  })

  it('原件留在本机且只有目标作品能消费一次', () => {
    const { jump, button, file, dispose } = show({ ...base, operation: 'import' })
    button().click()
    button().click()
    expect(jump).toHaveBeenCalledTimes(1)
    const url = new URL(jump.mock.calls[0][0], 'https://localhost')
    expect(url.pathname).toBe('/studio/novel/work')
    const token = url.searchParams.get('inkImport')!
    expect(takeInkImport(token, 'a', 'work')?.file).toBe(file)
    expect(takeInkImport(token, 'a', 'work')).toBeUndefined()
    dispose()
  })

  it('会话切换后不移交原件', () => {
    const { button, jump, dispose } = show({ ...base, operation: 'import' }, 3)
    button().click()
    expect(jump).not.toHaveBeenCalled()
    expect(button().disabled).toBe(true)
    dispose()
  })
})
