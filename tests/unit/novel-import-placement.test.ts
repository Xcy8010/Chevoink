import { describe, expect, it } from 'vitest'
import { buildNovelImportPlacement } from '../../api/lib/novel-import/placement.js'

const volume = (id: string, title: string, orderIndex: number) => ({ id, title, orderIndex })
const chapter = (id: string, volumeId: string, title: string, orderIndex: number, orderInVolume = 1) => ({ id, volumeId, title, orderIndex, orderInVolume })
const source = (title: string, ...titles: string[]) => ({ title, chapters: titles.map(title => ({ title, content: `原文${title}` })) })
const plan = (volumes: Parameters<typeof buildNovelImportPlacement>[0], chapters: ReturnType<typeof chapter>[], input: ReturnType<typeof source>[]) => {
  let id = 0
  return buildNovelImportPlacement(volumes, chapters, input, () => `new-${++id}`)
}

describe('import volume placement', () => {
  it('appends a named chapter to its own volume without matching or removing a namesake', () => {
    const volumes = [volume('a', '第一卷', 1), volume('b', '第二卷', 2)]
    const rows = [chapter('first', 'a', '夜雨', 1), chapter('second', 'b', '归来', 2)]
    const result = buildNovelImportPlacement(volumes, rows, [source('第一卷', '夜雨')], () => 'added', 'append')
    expect(result.archivedChapterIds).toEqual([])
    expect(result.chapters).toMatchObject([{ volumeId: 'a', title: '夜雨', orderInVolume: 2, orderIndex: 2 }])
    expect(result.reorderedAfter).toEqual([{ id: 'second', volumeId: 'b', orderIndex: 3, orderInVolume: 1 }])
  })

  it('does not retire an existing empty volume when appending to the next volume', () => {
    const volumes = [{ ...volume('a', '第一卷', 1), summary: null }, volume('b', '第二卷', 2)]
    const result = buildNovelImportPlacement(volumes, [chapter('old', 'b', '归来', 1)], [source('第二卷', '归来')], () => 'added', 'append')
    expect(result.retiredVolumes).toEqual([])
    expect(result.movedVolumes).toEqual([])
    expect(result.chapters[0]).toMatchObject({ volumeId: 'b', orderInVolume: 2 })
  })

  it('matches a selected exported namesake by local position, never by global position', () => {
    const volumes = [volume('a', '第一卷', 1), volume('b', '第二卷', 2)]
    const rows = [chapter('first', 'a', '入城', 1), chapter('earlier', 'b', '夜雨', 2, 1), chapter('later', 'b', '夜雨', 3, 2)]
    const sourceChapter = (n: string) => ({ title: '夜雨', content: '原文', source: { memberPath: '书.zip!/书/正文/第二卷/第' + n + '章 夜雨.txt' } })
    const input = [{ title: '第二卷', chapters: [sourceChapter('0002')] }]
    expect(plan(volumes, rows, input).archivedChapterIds).toEqual(['later'])
    expect(plan(volumes, rows.slice(0, 2), input).archivedChapterIds).toEqual([])
    expect(plan(volumes, rows, [{ title: '第二卷', chapters: [sourceChapter('0001'), sourceChapter('0002')] }]).archivedChapterIds).toEqual(['earlier', 'later'])
  })

  it('stores plain titles while numbered namesakes preserve both source identities on reimport', () => {
    const originals = [chapter('a', 'v1', '火墙', 1, 1), chapter('b', 'v1', '火墙', 2, 2)]
    const result = plan([volume('v1', '第一卷', 1)], originals, [source('第一卷', '第1章《火墙》', '第2章《火墙》')])
    expect(result.archivedChapterIds).toEqual(['a', 'b'])
    expect(result.chapters.map(item => [item.title, item.orderIndex])).toEqual([['火墙', 1], ['火墙', 2]])
    expect(result.chapters[0].content).toBe('原文第1章《火墙》')
  })
  it('does not take another ordinal namesake and accepts literal ordinal names while refusing blank titles', () => {
    expect(plan([volume('v1', '第一卷', 1)], [chapter('a', 'v1', '火墙', 1)], [source('第一卷', '第2章 火墙')]).archivedChapterIds).toEqual([])
    expect(plan([volume('v1', '第一卷', 1)], [chapter('a', 'v1', '火墙', 46, 46)], [source('第一卷', '《第45章《火墙》》')]).archivedChapterIds).toEqual([])
    expect(plan([volume('v1', '第一卷', 1)], [], [source('第一卷', '第1章')]).chapters[0].title).toBe('第1章')
    expect(() => plan([volume('v1', '第一卷', 1)], [], [source('第一卷', '  ')])).toThrow(/章名/)
  })
  it.each([1, 3])('reuses the sole empty default volume at revision %s, including after restore', revision => {
    const result = plan([{ ...volume('v1', '第一卷', 1), revision, summary: null }], [], [source('淬火', '甲', '乙', '丙', '丁')])
    expect(result.newVolumes).toEqual([])
    expect(result.renamedVolumes).toEqual([{ id: 'v1', beforeTitle: '第一卷', title: '淬火' }])
    expect(result.chapters.map(c => c.volumeId)).toEqual(['v1', 'v1', 'v1', 'v1'])
  })
  it('never infers a placeholder from edited, populated or multiple empty volumes', () => {
    const pristine = { ...volume('v1', '第一卷', 1), revision: 1, summary: null }
    for (const [volumes, chapters] of [
      [[{ ...pristine, title: '用户自定空卷' }], []],
      [[{ ...pristine, summary: '用户卷纲' }], []],
      [[pristine], [chapter('a', 'v1', '既有正文', 1)]],
      [[pristine, volume('v2', '用户空卷', 2)], []],
    ] as Array<[Parameters<typeof buildNovelImportPlacement>[0], ReturnType<typeof chapter>[]]>) {
      const result = buildNovelImportPlacement(volumes, chapters, [source('淬火', '甲')], () => 'new')
      expect(result.renamedVolumes).toEqual([])
      expect(result.newVolumes).toHaveLength(1)
    }
  })
  it('retires the old empty default shell when explicitly reimporting the only populated namesake volume', () => {
    const result = plan([{ ...volume('v1', '第一卷', 1), summary: null }, volume('v2', '淬火', 2)], [chapter('a', 'v2', '甲', 1)], [source('淬火', '甲')])
    expect(result.renamedVolumes).toEqual([])
    expect(result.newVolumes).toEqual([])
    expect(result.chapters[0].volumeId).toBe('v2')
    expect(result.retiredVolumes.map(v => v.id)).toEqual(['v1'])
    expect(result.movedVolumes).toEqual([{ id: 'v2', beforeOrderIndex: 2, orderIndex: 1 }])
  })
  it('does not repair an intentional empty outline, an occupied first volume, or multiple source/target volumes', () => {
    const first = { ...volume('v1', '第一卷', 1), summary: null }
    const second = volume('v2', '淬火', 2)
    const c = chapter('a', 'v2', '甲', 1)
    expect(plan([{ ...first, summary: '保留卷纲' }, second], [c], [source('淬火', '甲')]).retiredVolumes).toEqual([])
    expect(plan([first, second], [chapter('b', 'v1', '乙', 1), { ...c, orderIndex: 2 }], [source('淬火', '甲')]).retiredVolumes).toEqual([])
    expect(plan([first, second, volume('v3', '尾声', 3)], [c], [source('淬火', '甲')]).retiredVolumes).toEqual([])
    expect(plan([first, second], [c], [source('淬火', '甲'), source('尾声', '乙')]).retiredVolumes).toEqual([])
    expect(plan([first, second], [], [source('淬火', '甲')]).retiredVolumes).toEqual([])
    expect(plan([first, second], [c], [source('淬火')]).retiredVolumes).toEqual([])
    expect(plan([first, second], [c], []).retiredVolumes).toEqual([])
  })
  it('does not repurpose first volume when the source explicitly names a later ordinal', () => {
    const result = plan([{ ...volume('v1', '第一卷', 1), revision: 1, summary: null }], [], [source('第二卷', '甲')])
    expect(result.renamedVolumes).toEqual([])
    expect(result.newVolumes).toEqual([expect.objectContaining({ title: '第二卷', orderIndex: 2 })])
  })
  it.each(['第一卷', '第1卷', '第0001卷·启程', '正文卷'])('reuses default first volume for %s and preserves source order', title => {
    const result = plan([volume('v1', '第一卷', 1)], [], [source(title, '第一章 甲', '第二章 乙', '第三章 丙', '第四章 丁')])
    expect(result.newVolumes).toEqual([])
    expect(result.chapters.map(c => [c.volumeId, c.orderIndex, c.orderInVolume])).toEqual([[ 'v1', 1, 1 ], [ 'v1', 2, 2 ], [ 'v1', 3, 3 ], [ 'v1', 4, 4 ]])
  })
  it('matches an exported ordinal plus title without matching a different named volume', () => {
    const existing = [volume('v1', '启程', 1)]
    expect(plan(existing, [], [source('第1卷·启程', '甲')]).newVolumes).toEqual([])
    expect(plan(existing, [], [source('第1卷·归来', '甲')]).newVolumes).toHaveLength(1)
  })
  it('matches chapters only inside the destination and backs up shifted retained positions', () => {
    const result = plan([volume('v1', '第一卷', 1), volume('v2', '第二卷', 2)], [chapter('c1', 'v1', '同名', 1), chapter('c2', 'v2', '同名', 2)], [source('第一卷', '同名', '新增')])
    expect(result.archivedChapterIds).toEqual(['c1'])
    expect(result.chapters.map(c => [c.volumeId, c.orderIndex])).toEqual([['v1', 1], ['v1', 2]])
    expect(result.reorderedBefore).toEqual([{ id: 'c2', volumeId: 'v2', orderIndex: 2, orderInVolume: 1 }])
    expect(result.reorderedAfter).toEqual([{ id: 'c2', volumeId: 'v2', orderIndex: 3, orderInVolume: 1 }])
    expect(result.lastChapterTitle).toBe('同名')
  })
  it('preserves unmatched chapter slots and appends additions within their volume', () => {
    const result = plan([volume('v1', '第一卷', 1)], [chapter('a', 'v1', '甲', 1), chapter('b', 'v1', '保留', 2, 2)], [source('第一卷', '甲', '新章')])
    expect(result.chapters.map(c => [c.title, c.orderIndex, c.orderInVolume])).toEqual([['甲', 1, 1], ['新章', 3, 3]])
    expect(result.reorderedBefore).toEqual([])
  })
  it('does not overwrite a namesake in another explicitly named volume', () => {
    const result = plan([volume('v1', '第一卷', 1)], [chapter('a', 'v1', '甲', 1)], [source('番外', '甲')])
    expect(result.archivedChapterIds).toEqual([])
    expect(result.newVolumes).toHaveLength(1)
    expect(result.chapters[0]).toMatchObject({ orderIndex: 2, orderInVolume: 1 })
  })
  it('keeps new chapters before their next matching anchor and rejects reversed anchors', () => {
    const volumes = [volume('v1', '第一卷', 1)]
    const chapters = [chapter('a', 'v1', '甲', 1), chapter('b', 'v1', '乙', 2, 2)]
    const result = plan(volumes, chapters, [source('第一卷', '新前章', '甲', '新中章', '乙', '新后章')])
    expect(result.chapters.map(c => [c.title, c.orderIndex])).toEqual([['新前章', 1], ['甲', 2], ['新中章', 3], ['乙', 4], ['新后章', 5]])
    expect(() => plan(volumes, chapters, [source('第一卷', '乙', '甲')])).toThrow(expect.objectContaining({ code: 'IMPORT_PLACEMENT_AMBIGUOUS' }))
  })
  it('rejects ambiguous destination volumes, unscoped multivolume text, and duplicate target chapter names', () => {
    const reject = (fn: () => unknown) => expect(fn).toThrow(expect.objectContaining({ code: 'IMPORT_PLACEMENT_AMBIGUOUS' }))
    reject(() => plan([volume('v1', '同卷', 1), volume('v2', '同卷', 2)], [], [source('同卷', '甲')]))
    reject(() => plan([volume('v1', '第一卷', 1), volume('v2', '第二卷', 2)], [], [source('正文卷', '甲')]))
    reject(() => plan([volume('v1', '第一卷', 1)], [chapter('a', 'v1', '甲', 1), chapter('b', 'v1', '甲', 2, 2)], [source('第一卷', '甲')]))
    reject(() => plan([volume('v1', '第一卷', 1)], [chapter('a', 'v1', '甲', 1)], [source('第一卷', '甲', '甲')]))
    reject(() => plan([volume('v1', '第一卷', 1)], [], [source('第一卷', '甲'), source('第1卷', '乙')]))
  })
  it('keeps repeated source titles when there is no existing match, and leaves metadata-only imports untouched', () => {
    expect(plan([], [], [source('第一卷', '甲', '甲')]).chapters).toHaveLength(2)
    const result = plan([volume('v1', '第一卷', 1)], [chapter('a', 'v1', '甲', 9, 4)], [])
    expect(result).toMatchObject({ chapters: [], reorderedBefore: [], reorderedAfter: [], lastChapterTitle: '甲' })
  })
})

it('appends two files to the same volume once, retaining different text under the same title', () => {
  let id = 0
  const result = buildNovelImportPlacement([volume('v', '第一卷', 1)],
    [{ ...chapter('old', 'v', '旧章', 1), content: '原文旧章' }], [
      source('正文卷', '旧章', '夜雨'),
      { title: '第一卷', chapters: [{ title: '夜雨', content: '原文夜雨' }, { title: '夜雨', content: '另一份正文' }] },
    ], () => 'new-' + ++id, 'append')
  expect(result.archivedChapterIds).toEqual([])
  expect(result.chapters.map(c => [c.volumeId, c.content, c.orderInVolume])).toEqual([['v', '原文夜雨', 2], ['v', '另一份正文', 3]])
})
