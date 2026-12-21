import type { NovelImportCapabilities } from '../../../../shared/contracts/novel-import.js'

export const formats = ['zip', 'txt', 'md', 'pdf', 'doc', 'docx']

export function importNovelTitle(filename: string) {
  const stem = filename.replace(/\.[^.]+$/, '').replace(/[-_ ]*一键导出$/, '').trim()
  return Array.from(stem).slice(0, 80).join('')
}

export function validateImportFile(next: File, caps: NovelImportCapabilities | null) {
  const extension = next.name.split('.').pop()?.toLowerCase()
  const capability = caps?.formats.find(item => item.extension.replace(/^\./, '').toLowerCase() === extension)
  if (extension === 'doc' && !capability?.enabled) return '暂时无法转换 DOC，请另存为 DOCX 后导入。'
  if (!extension || !formats.includes(extension) || !capability?.enabled) return `服务器尚未开放 .${extension ?? ''} 格式导入。`
  if (!next.size) return '文件为空，请选择含有原文正文的文件。'
  if (!caps || next.size > caps.sourceBytes) return '文件超过服务器上传上限，请拆分后再试。'
  return ''
}
