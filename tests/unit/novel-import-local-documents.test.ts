import { afterEach, expect, it, vi } from 'vitest'
import { parseConfiguredNovelImportDocument } from '../../api/lib/novel-import/runtime.js'
import { docx, paragraph, zipFiles } from './novel-import-parser.fixtures.js'

afterEach(() => vi.unstubAllEnvs())

it('imports local Markdown ZIP and styled Word without a native converter', async () => {
  vi.stubEnv('NOVEL_IMPORT_NATIVE_ENABLED', 'true')
  vi.stubEnv('DOCUMENT_IMPORT_WORKER_IMAGE', '')
  const options = { sourceId: 'upload' }
  const word = docx(paragraph('第一卷', 'Heading1') + paragraph('第一章 夜雨', 'Heading2') +
    paragraph('一段原文') + paragraph('第二章 归来') + paragraph('二段原文'))
  const archive = zipFiles({ '第一卷/夜雨.md': '# 第一章 夜雨\n一段原文\n# 第二章 归来\n二段原文' })
  for (const [file, name] of [[word, '小说.docx'], [archive, '小说.zip']] as const) {
    const { parsed } = await parseConfiguredNovelImportDocument(file, name, options)
    expect(parsed.volumes.map(v => v.title)).toEqual(['第一卷'])
    expect(parsed.volumes[0].chapters.map(c => c.content.trim())).toEqual(['一段原文', '二段原文'])
  }
}, 30000)
