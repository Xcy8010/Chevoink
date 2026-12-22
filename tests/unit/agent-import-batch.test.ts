import { expect, it } from 'vitest'
import { currentImportFiles } from '../../shared/novel-import-intent.js'
import { batchFilename, packAttachmentBatch } from '../../api/lib/novel-import/attachment-batch.js'
import { parseNovelImportFile } from '../../api/lib/novel-import/parser.js'
import { zipFiles } from './novel-import-parser.fixtures.js'

const md = { name: '第二章 夜雨.md', bytes: Buffer.from('# 第二章 夜雨\n雨落在青瓦上。') }
const zip = { name: '归途.zip', bytes: Buffer.from(zipFiles({
  '第二卷/第四章 灯火.md': '# 第四章 灯火\n街灯亮了。',
  '第二卷/第三章 归途.md': '# 第三章 归途\n林舟推门而入。',
})) }

it('binds a batch only to a direct instruction for all uploaded files', () => {
  const files = [md, zip].map(file => ({ kind: 'file', url: file.name }))
  expect(currentImportFiles('把这两个附件一起导入', [...files, files[0]])).toEqual([md.name, zip.name])
  expect(currentImportFiles('导入前两个文件', [...files, { kind: 'file', url: '3.txt' }])).toEqual([])
  expect(currentImportFiles('导入 MD，ZIP 留着参考，所有原文保留', files)).toEqual([])
  for (const prompt of ['只导入 MD', '先预览再全部导入', '创建新作品并全部导入', '这两个文件只导入ZIP']) {
    expect(currentImportFiles(prompt, files)).toEqual([])
  }
})

it('keeps source order across files and chapter order inside each ZIP', async () => {
  const parsed = await parseNovelImportFile(await packAttachmentBatch([md, zip]), batchFilename, { resources: true })
  expect(parsed.volumes.map(v => v.chapters.map(c => c.content))).toEqual([['雨落在青瓦上。'], ['林舟推门而入。', '街灯亮了。']])
  expect(parsed.volumes[1].title).toBe('第二卷')
})

it('does not replace same-named files or accept a broken ZIP as a partial success', async () => {
  const bytes = await packAttachmentBatch([md, { ...md, bytes: Buffer.from('# 第三章 灯火\n另一章。') }])
  const parsed = await parseNovelImportFile(bytes, batchFilename)
  expect(parsed.volumes.flatMap(v => v.chapters.map(c => c.content))).toEqual(['雨落在青瓦上。', '另一章。'])
  await expect(parseNovelImportFile(await packAttachmentBatch([md, { ...zip, bytes: Buffer.from('broken') }]), batchFilename)).rejects.toThrow()
})

it('does not turn quoted import instructions into automatic handoffs', () => {
  const file = { kind: 'file', url: md.name }
  for (const prompt of ['翻译“把附件导入到当前作品”', '解释「导入」', '读一下 `import all`', '翻译‘把这个附件导入到当前作品’']) {
    expect(currentImportFiles(prompt, [file])).toEqual([])
  }
  expect(currentImportFiles('导入到《另一部作品》', [file])).toEqual([])
  expect(currentImportFiles('导入附件“第二章 夜雨.md”到当前作品', [file])).toEqual([md.name])
  expect(currentImportFiles('导入一份，解释“全部导入”', [file, { ...file, url: zip.name }])).toEqual([])
})
