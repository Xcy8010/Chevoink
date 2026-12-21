import { createHash } from 'node:crypto'
import { WORKER_LIMITS } from '../../../workers/document-import/protocol.js'
import { createNovelImportPipeline, parseNovelImportDocument, type NovelImportPipelineOptions } from './pipeline.js'
import { createDocumentImportWorker, DocumentWorkerError, type DocumentWorkerHealth } from './worker-client.js'
import { NovelImportParseError } from './parsers/types.js'

export type DocumentImportReadiness = { enabled: boolean; configured: boolean; ready: boolean;
  checkedAt?: string; parserVersion?: string; code?: string }
type Runtime = { key: string; worker: ReturnType<typeof createDocumentImportWorker>;
  parse: ReturnType<typeof createNovelImportPipeline>; checkedAt: number; health?: DocumentWorkerHealth;
  probe?: Promise<DocumentImportReadiness>; busy: number }
let runtime: Runtime | undefined

function configuration(): Runtime | undefined {
  if (process.env.NOVEL_IMPORT_NATIVE_ENABLED !== 'true') return undefined
  const image = process.env.DOCUMENT_IMPORT_WORKER_IMAGE
  const stagingRoot = process.env.DOCUMENT_IMPORT_WORKER_STAGING_ROOT
  const dockerExecutable = process.env.DOCUMENT_IMPORT_WORKER_EXECUTABLE
  if (!image || !stagingRoot) throw new DocumentWorkerError('IMPORT_WORKER_UNAVAILABLE')
  if (dockerExecutable && !dockerExecutable.startsWith('/')) throw new DocumentWorkerError('IMPORT_PROTOCOL_INVALID')
  const key = JSON.stringify([image, stagingRoot, dockerExecutable])
  if (runtime?.key === key) return runtime
  // Config changes must not start a second client while the old one owns native work.
  if (runtime?.busy || runtime?.probe) throw new DocumentWorkerError('IMPORT_WORKER_UNAVAILABLE')
  const worker = createDocumentImportWorker({ image, stagingRoot, ...(dockerExecutable ? { dockerExecutable } : {}) })
  runtime = { key, worker, parse: createNovelImportPipeline({ native: { enabled: true, worker } }), checkedAt: 0, busy: 0 }
  return runtime
}

/** Readiness is based on a real bounded native probe, never just an environment flag.
 * Internal command/capability cache only; do not expose a public worker health endpoint.
 * No host paths, credentials or user source in DTO. */
export async function getDocumentImportReadiness(): Promise<DocumentImportReadiness> {
  if (process.env.NOVEL_IMPORT_NATIVE_ENABLED !== 'true') return { enabled: false, configured: false, ready: false }
  let current: Runtime
  try { current = configuration()! }
  catch (error) { return { enabled: true, configured: false, ready: false, code: error instanceof DocumentWorkerError ? error.code : 'IMPORT_WORKER_UNAVAILABLE' } }
  const ready = (): DocumentImportReadiness => ({ enabled: true, configured: true, ready: true,
    checkedAt: new Date(current.checkedAt).toISOString(), parserVersion: current.health!.parserVersion })
  if (current.health && (current.busy || Date.now() - current.checkedAt < 60_000)) return ready()
  if (current.probe) return current.probe
  current.probe = current.worker.health().then(health => {
    current.health = health; current.checkedAt = Date.now(); return ready()
  }, error => {
    current.health = undefined; current.checkedAt = Date.now()
    return { enabled: true, configured: true, ready: false, checkedAt: new Date(current.checkedAt).toISOString(),
      code: error instanceof DocumentWorkerError ? error.code : 'IMPORT_WORKER_UNAVAILABLE' }
  }).finally(() => { current.probe = undefined })
  return current.probe
}

/** Service runParse entry: keeps its durable lease/epoch/signal semantics. No DB/AI here. */
export async function parseConfiguredNovelImportDocument(buffer: Buffer, filename: string, options: NovelImportPipelineOptions) {
  if (options.signal?.aborted) throw new NovelImportParseError('IMPORT_CANCELLED', '文档解析已取消。')
  if (options.deadlineAt !== undefined && (!Number.isFinite(options.deadlineAt) || options.deadlineAt <= Date.now()))
    throw new NovelImportParseError('IMPORT_DEADLINE_EXCEEDED', '解析任务已到达持久截止时间。')
  if (/\.(?:txt|md)$/i.test(filename)) return parseNovelImportDocument(buffer, filename, options)
  // DOCX and ZIP only need the native converter for specific members (including OCR).
  if (/\.(?:zip|docx)$/i.test(filename) && process.env.NOVEL_IMPORT_NATIVE_ENABLED === 'true') {
    const parse = createNovelImportPipeline({ native: { enabled: true, worker: {
      async run(input) {
        const current = configuration()
        if (!current) throw new DocumentWorkerError('IMPORT_WORKER_UNAVAILABLE')
        return withReadyWorker(current, input.signal, () => current.worker.run(input))
      },
    } } })
    return parse(buffer, filename, options)
  }
  const current = configuration()
  if (!current) return parseNovelImportDocument(buffer, filename, options)
  return withReadyWorker(current, options.signal, () => current.parse(buffer, filename, options))
}

async function withReadyWorker<T>(current: Runtime, signal: AbortSignal | undefined, run: () => Promise<T>) {
  const readiness = await getDocumentImportReadiness()
  if (signal?.aborted) throw new NovelImportParseError('IMPORT_CANCELLED', '文档解析已取消。')
  if (!readiness.ready) throw new NovelImportParseError(readiness.code ?? 'IMPORT_WORKER_UNAVAILABLE', '隔离文档工作器未就绪，请稍后重试。')
  if (current.busy) throw new NovelImportParseError('IMPORT_LIMIT_EXCEEDED', '文档工作器正在处理其他任务，请稍后重新解析；已上传原文件仍保留。')
  current.busy++
  try { return await run() }
  finally { current.busy-- }
}

/** Read-only chat conversion uses the same pinned sandbox, concurrency slot and validated response as import. */
export async function convertChatDocToDocx(buffer: Buffer, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted()
  const current = configuration()
  if (!current) throw new NovelImportParseError('IMPORT_NATIVE_DISABLED', '当前未启用旧版 DOC 转换器，请另存为 DOCX 后上传。')
  return withReadyWorker(current, signal, async () => {
    const sourceHash = createHash('sha256').update(buffer).digest('hex')
    const result = await current.worker.run({ sourceId: sourceHash, sourceHash, format: 'doc', bytes: buffer,
      signal, timeoutMs: WORKER_LIMITS.nativeMs })
    const converted = result.artifacts.find(artifact => artifact.id === result.convertedArtifactId)
    if (result.outcome !== 'converted' || !converted) throw new NovelImportParseError('IMPORT_CONVERT_FAILED', '旧版 DOC 转换未完成，请检查原文件。')
    return Buffer.from(converted.bytes)
  })
}
