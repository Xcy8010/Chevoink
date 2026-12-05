/// <reference lib="webworker" />

import { encodeAgentJpeg, readFileAsDataUrl, targetAgentImageSize, type AgentImageWorkerResult } from './agent-image-encoding'

const scope = self as unknown as DedicatedWorkerGlobalScope

async function prepare(file: File): Promise<AgentImageWorkerResult> {
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') return { kind: 'unsupported' }

  let image: ImageBitmap
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    // Some WebViews decode formats through <img> before exposing them to ImageBitmap.
    return { kind: 'unsupported' }
  }
  try {
    const size = targetAgentImageSize(image.width, image.height, file.size)
    if (!size) return { kind: 'ready', dataUrl: await readFileAsDataUrl(file) }

    const canvas = new OffscreenCanvas(size.width, size.height)
    const context = canvas.getContext('2d')
    if (!context || typeof canvas.convertToBlob !== 'function') return { kind: 'unsupported' }

    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, size.width, size.height)
    context.drawImage(image, 0, 0, size.width, size.height)

    const dataUrl = await encodeAgentJpeg(async quality => readFileAsDataUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality })))
    return { kind: 'ready', dataUrl }
  } finally {
    image.close()
  }
}

scope.addEventListener('message', ({ data: file }: MessageEvent<File>) => {
  void prepare(file).then(
    result => scope.postMessage(result),
    (error: Error) => scope.postMessage({ kind: 'failed', message: error.message } satisfies AgentImageWorkerResult),
  )
}, { once: true })
