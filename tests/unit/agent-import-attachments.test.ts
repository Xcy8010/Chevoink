import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import iconv from 'iconv-lite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_FILE_ACCEPT, MAX_AGENT_FILE_BYTES_DOC } from '../../shared/contracts/agent-attachments.js'
import { validateAgentFile } from '../../src/features/studio/agent/agent-attachments.js'
import { resolveManagedAttachmentPath, storeAgentAttachment } from '../../api/lib/agent-attachment-storage.js'
import { readFilePageChars, readFileTool } from '../../api/lib/agent/tools/attachment-tools.js'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'

const files: string[] = []
afterEach(async () => { await Promise.all(files.splice(0).map(file => rm(file, { force: true }))) })
const userId = `import-attachment-${randomUUID()}`
const context = (): ToolContext => ({ userId, novelId: 'book', runId: 'run', sessionId: 'session', chapterId: null,
  callId: 'call', mode: 'build', creativeFreedom: 'stable', qualityMode: 'premium', signal: new AbortController().signal, emit: vi.fn() })

describe('chat import-only attachment channel', () => {
  it.each([
    ['gbk', 'txt', false],
    ['gb18030', 'txt', false],
    ['utf16le', 'txt', true],
    ['utf16be', 'md', true],
    ['utf8', 'txt', true],
  ] as const)('reads an uploaded %s file through the chat tool', async (encoding, extension, addBOM) => {
    const tail = encoding === 'gb18030' ? '生僻字𠀀' : '山河'
    const pageChars = readFilePageChars()
    const body = '章'.repeat(pageChars - 1) + '\r\n' + tail
    const bytes = iconv.encode(body, encoding, { addBOM })
    const attachment = await storeAgentAttachment({ userId, kind: 'file', name: `稿.${extension}`,
      dataUrl: `data:application/octet-stream;base64,${bytes.toString('base64')}` })
    files.push(resolveManagedAttachmentPath(attachment.url)!)
    const first = await readFileTool.execute(context(), { url: attachment.url })
    expect(first.output).toContain(`offset=${pageChars}`)
    expect(first.output.includes('按 GB18030')).toBe(encoding.startsWith('gb'))
    const next = await readFileTool.execute(context(), { url: attachment.url, offset: pageChars })
    expect(next.output).toContain(`"""\n${tail}\n"""`)
    expect(next.observedAttachment).toMatchObject({ offset: pageChars, end: pageChars + tail.length })
  })

  it('sizes each real read for the input allowance and resumes at an existing 20k cursor', async () => {
    const bytes = Buffer.from('山'.repeat(19_999) + '河' + '路'.repeat(7000))
    const { url } = await storeAgentAttachment({ userId, kind: 'file', name: '长稿.txt',
      dataUrl: `data:application/octet-stream;base64,${bytes.toString('base64')}` })
    files.push(resolveManagedAttachmentPath(url)!)
    const small = await readFileTool.execute({ ...context(), attachmentInputBudgetTokens: 16_000 }, { url })
    expect(small.summary).toContain('续读 offset=1000')
    expect(small.observedAttachment).toMatchObject({ url, offset: 0, end: 1000, totalChars: 27000 })
    const large = await readFileTool.execute({ ...context(), attachmentInputBudgetTokens: 128_000 }, { url, offset: 20_000 })
    expect(large.observedAttachment).toMatchObject({ url, offset: 20_000, end: 26_000, totalChars: 27000 })
    expect(large.output).toContain('"""\n' + '路'.repeat(6000) + '\n"""')
    const tail = await readFileTool.execute(context(), { url, offset: large.observedAttachment!.end })
    expect(tail.summary).toContain('[26000,27000)')
    expect(tail.summary).not.toContain('续读 offset=')
  })

  it('reports undecodable bytes instead of returning a successful text observation', async () => {
    const attachment = await storeAgentAttachment({ userId, kind: 'file', name: 'bad.txt',
      dataUrl: 'data:application/octet-stream;base64,/w==' })
    files.push(resolveManagedAttachmentPath(attachment.url)!)
    const result = await readFileTool.execute(context(), { url: attachment.url })
    expect(result.outcome).toBe('failed')
    expect(result.output).toContain('另存为 UTF-8')
    expect(result.observedAttachment).toBeUndefined()
  })

  it.each(['zip', 'doc'])('allows %s in the same picker and frontend limits', extension => {
    expect(AGENT_FILE_ACCEPT.split(',')).toContain(`.${extension}`)
    expect(validateAgentFile({ name: `原稿.${extension}`, size: 12 } as File)).toBeNull()
    expect(validateAgentFile({ name: `原稿.${extension}`, size: 0 } as File)).toContain('不能为空')
    expect(validateAgentFile({ name: `原稿.${extension}`, size: MAX_AGENT_FILE_BYTES_DOC + 1 } as File)).toContain('5MB')
  })
  it.each([
    ['zip', '504b0304'], ['zip', '504b0506'], ['doc', 'd0cf11e0a1b11ae1'],
  ])('stores %s opaque bytes under the owner without invoking native parsing', async (extension, magic) => {
    const bytes = Buffer.concat([Buffer.from(magic, 'hex'), Buffer.alloc(32)])
    const attachment = await storeAgentAttachment({ userId, kind: 'file', name: `原稿.${extension}`,
      dataUrl: `data:application/octet-stream;base64,${bytes.toString('base64')}` })
    const diskPath = resolveManagedAttachmentPath(attachment.url)!
    files.push(diskPath)
    expect(attachment.url).toContain(`/agent-attachments/${userId}/`)
    expect(await readFile(diskPath)).toEqual(bytes)
    const result = await readFileTool.execute(context(), { url: attachment.url })
    expect(result.outcome).toBe('failed')
    expect(result.output).toContain('novel_import prepare')
    expect(result.output).toContain('未解压、未转换、未导入')
  })
  it.each(['zip', 'doc', 'exe'])('rejects fake/unsupported %s server side', async extension => {
    await expect(storeAgentAttachment({ userId, kind: 'file', name: `fake.${extension}`,
      dataUrl: `data:application/octet-stream;base64,${Buffer.from('not a container').toString('base64')}` }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
})

it('keeps explicit approvals and read-only restrictions for bound imports', async () => {
  const { applySessionToolPolicy } = await import('../../api/lib/agent/agents.js')
  const { novelImportTool } = await import('../../api/lib/agent/tools/import-tools.js')
  const permission = (policy: object, url?: string) =>
    applySessionToolPolicy([novelImportTool], 'build', policy, 'workspace', url)[0]?.permission.build
  expect(permission({})).toBe('ask')
  expect(permission({}, 'a.md')).toBe('allow')
  expect(permission({ destructive: 'ask' }, 'a.md')).toBe('ask')
  expect(permission({ destructive: 'deny' }, 'a.md')).toBeUndefined()
  expect(permission({ contentWrite: 'deny' }, 'a.md')).toBeUndefined()
  expect(applySessionToolPolicy([novelImportTool], 'build', {}, 'read_only', 'a.md')).toEqual([])
})
