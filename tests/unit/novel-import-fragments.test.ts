import { it, expect, describe } from 'vitest'
import { parseNovelImportDocument } from '../../api/lib/novel-import/pipeline.js'
import { importReceiptMessage } from '../../shared/novel-import-labels.js'
import { assertNovelImportPreviewComplete, reportHash } from '../../api/lib/novel-import/preview.js'
import { zipFiles } from './novel-import-parser.fixtures.js'

const read = async (name: string, content: string | Buffer) => {
  const { parsed, report } = await parseNovelImportDocument(Buffer.from(content), name, { sourceId: 'sample' })
  expect(report.issues.filter(issue => issue.blocking)).toEqual([])
  const preview = {
    parserVersion: parsed.parserVersion, sourceHash: report.sourceHash, sourceChars: parsed.sourceChars,
    manifestHash: '', manifestRevision: 1, warnings: parsed.warnings,
    report, reportHash: reportHash(report), metadata: parsed.metadata, metadataSelection: parsed.metadata,
    volumes: parsed.volumes.map(v => ({ ...v, chapters: v.chapters.map(c => ({ ...c, source: { memberPath: c.source } })) })),
    memories: parsed.memories?.map(m => ({ ...m, source: { memberPath: m.source } })),
  }
  assertNovelImportPreviewComplete(preview)
  return parsed
}

describe('isolated fragment parser', { timeout: 30000 }, () => {
  it.each([
    ['简介.txt', '雨夜，一盏灯。'],
    ['片段.txt', '作品简介：雨夜，一盏灯。'],
    ['片段.md', '# 小说简介\n雨夜，一盏灯。'],
  ])('recognizes a standalone blurb in %s without creating an empty chapter', async (name, body) => {
    expect(await read(name, body)).toMatchObject({ volumes: [], metadata: { summary: '雨夜，一盏灯。' } })
  })

  it('keeps memory sections together in a standalone Markdown character card', async () => {
    const parsed = await read('林舟.md', '# 人物卡：林舟\n## 性格\n沉稳\n## 身份\n船夫')
    expect(parsed.volumes).toEqual([])
    expect(parsed.memories).toMatchObject([{ title: '林舟', memoryType: 'characterCard', content: '## 性格\n沉稳\n## 身份\n船夫' }])
  })

  const filename = '0001-characterCard 林舟.txt'
  it.each([
    [filename, Buffer.from('船夫')],
    ['资料.zip', zipFiles({ ['创作记忆/' + filename]: '船夫' })],
  ] as const)('recognizes a single exported card in %s', async (file, bytes) => {
    const parsed = await read(file, bytes)
    expect(parsed.volumes).toEqual([])
    expect(parsed.memories).toMatchObject([{ title: '林舟', memoryType: 'characterCard', content: '船夫' }])
  })

  it('keeps the blurb from an otherwise empty native export', async () => {
    const parsed = await read('作品.zip', zipFiles({ '书/作品信息以及发布建议/作品信息.txt': '作品名称：书\n简介：简介原文\n作者：甲' }))
    expect(parsed.metadata.summary).toBe('简介原文')
    expect(parsed.volumes).toEqual([])
  })

  it('reads a standalone information sheet without importing it as a chapter', async () => {
    const parsed = await read('作品信息.txt', '作品名称：源作品\n简介：简介原文\n作者：甲\n作品标签：都市、悬疑')
    expect(parsed.metadata).toMatchObject({ summary: '简介原文', tags: ['都市', '悬疑'] })
    expect(parsed.volumes).toEqual([])
  })

  it('separates a blurb, two cards and a chapter in one Markdown file', async () => {
    const parsed = await read('混合.md', '# 作品简介\n简介原文\n# 人物卡：林舟\n船夫\n# 记忆卡：线索\n船票\n# 第三章 归来\n正文')
    expect(parsed.metadata.summary).toBe('简介原文')
    expect(parsed.memories?.map(card => card.title)).toEqual(['林舟', '线索'])
    expect(parsed.volumes[0].chapters.map(chapter => chapter.content)).toEqual(['正文'])
  })

  it('keeps one chapter even if its title suggests metadata', async () => {
    const parsed = await read('第八章 作品简介.md', '# 第八章 作品简介\n正文原文。')
    expect(parsed.volumes[0].chapters).toMatchObject([{ title: '第八章 作品简介', content: '正文原文。' }])
    expect(parsed.metadata.summary).toBeUndefined()
  })
})

it('reports the actual imported items instead of zero chapters', () => {
  const receipt = { jobId: 'j', novelId: 'n', backupId: 'b', volumeCount: 0, chapterCount: 0, wordCount: 120,
    firstChapterId: '', targetHash: 'h', restoreExpiresAt: '' }
  expect(importReceiptMessage({ ...receipt, memoryCount: 2 })).toBe('已导入 2 张记忆卡')
  expect(importReceiptMessage({ ...receipt, summaryImported: true })).toBe('已导入 作品简介')
})
