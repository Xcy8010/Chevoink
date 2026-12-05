const MAX_EDGE_PX = 1600
const TARGET_IMAGE_BYTES = 400 * 1024
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('读取文件失败，请重试。'))
    reader.readAsDataURL(file)
  })
}

function estimatedBytes(dataUrl: string): number {
  return Math.floor((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4)
}

export function targetAgentImageSize(width: number, height: number, sourceBytes: number) {
  const longEdge = Math.max(width, height)
  // Match the original data URL estimate, including base64 padding.
  if (longEdge <= MAX_EDGE_PX && Math.ceil(sourceBytes / 3) * 3 <= TARGET_IMAGE_BYTES) return null

  const scale = Math.min(1, MAX_EDGE_PX / longEdge)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export async function encodeAgentJpeg(encode: (quality: number) => string | Promise<string>): Promise<string> {
  let output = ''
  for (const quality of [0.82, 0.7, 0.58]) {
    output = await encode(quality)
    if (estimatedBytes(output) <= TARGET_IMAGE_BYTES) return output
  }
  if (output && estimatedBytes(output) <= MAX_IMAGE_BYTES) return output
  throw new Error('这张图片压缩后仍然过大，请换一张再试。')
}

export type AgentImageWorkerResult =
  | { kind: 'ready'; dataUrl: string }
  | { kind: 'unsupported' }
  | { kind: 'failed'; message: string }
