// A decoded frame and its composited <video> layer need not arrive in the
// same paint. Keep one visible surface across decoder changes and seeks.
export function frameSurface(host) {
  let canvas, output, staging, probe, request, source
  function cancel() {
    if (request != null) source.cancelVideoFrameCallback?.(request)
    request = source = undefined
  }
  function reset() {
    cancel()
    canvas?.remove()
    delete host.dataset.projected
  }
  function create() {
    canvas = document.createElement('canvas')
    canvas.className = 'ink-frame'
    canvas.setAttribute('aria-hidden', 'true')
    canvas.width = canvas.height = 320
    output = canvas.getContext('2d')
    const buffer = document.createElement('canvas')
    buffer.width = buffer.height = 320
    staging = buffer.getContext('2d', {willReadFrequently:true})
    const sample = document.createElement('canvas')
    sample.width = sample.height = 12
    probe = sample.getContext('2d', {willReadFrequently:true})
    canvas.addEventListener('contextlost', reset)
  }
  function align(video) {
    if (source !== video) return
    for (const key of ['scale', 'translate', 'clipPath', 'transform', 'visibility']) {
      if (canvas.style[key] !== video.style[key]) canvas.style[key] = video.style[key]
    }
  }
  function show(video) {
    cancel()
    if (!video.videoWidth || !video.videoHeight || !video.requestVideoFrameCallback) return reset()
    if (!canvas) create()
    if (!output || !staging || !probe) return reset()
    source = video
    const ratio = 320 / Math.max(video.videoWidth, video.videoHeight)
    const w = ratio * video.videoWidth, h = ratio * video.videoHeight
    const paint = () => {
      if (source !== video) return
      request = video.requestVideoFrameCallback(paint)
      if (video.seeking || video.readyState < 2 || document.hidden) return
      try {
        // Validate off screen. A transparent frame must never clear the
        // last good pose. Only sample decoded frames, not every display tick.
        staging.clearRect(0,0,320,320)
        staging.drawImage(video,(320-w)/2,(320-h)/2,w,h)
        probe.clearRect(0,0,12,12)
        probe.drawImage(staging.canvas,0,0,12,12)
        const pixels = probe.getImageData(0,0,12,12).data
        if (!pixels.some((v,i) => i%4===3 && v>32)) return
        output.globalCompositeOperation = 'copy'
        output.drawImage(staging.canvas,0,0)
        if (!canvas.parentNode) {
          host.append(canvas)
          host.dataset.projected = ''
        }
      } catch {
        reset()
      }
    }
    align(video)
    paint()
  }
  return {show, align, reset, cancel}
}
