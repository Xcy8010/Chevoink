import { useEffect, useRef, useState, type CSSProperties } from 'react'
import vertexSource from './reasoning-slider-max.vert?raw'
import fragmentSource from './reasoning-slider-max.frag?raw'

// The Codex Desktop 26.1123.12889.0 slider shader and particle timings are used with permission.
const vertices = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1])

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader
  gl.deleteShader(shader)
  return null
}

export function ReasoningMaxFill({ reveal, reducedMotion }: { reveal: boolean; reducedMotion: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (typeof WebGLRenderingContext === 'undefined' || typeof ResizeObserver === 'undefined') return
    const canvas = ref.current!
    const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, powerPreference: 'high-performance', stencil: false })
    if (!gl) return
    const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource)
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource)
    const program = gl.createProgram()
    if (program && vertex && fragment) {
      gl.attachShader(program, vertex)
      gl.attachShader(program, fragment)
      gl.linkProgram(program)
    }
    if (vertex) gl.deleteShader(vertex)
    if (fragment) gl.deleteShader(fragment)
    if (!program) return
    const buffer = gl.getProgramParameter(program, gl.LINK_STATUS) ? gl.createBuffer() : null
    if (!buffer) {
      gl.deleteProgram(program)
      return
    }
    const position = gl.getAttribLocation(program, 'aPosition')
    const resolution = gl.getUniformLocation(program, 'uResolution')
    const time = gl.getUniformLocation(program, 'uTime')
    const start = performance.now()
    let frame = 0
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(position)
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
    const draw = (now: number) => {
      gl.uniform1f(time, reducedMotion ? 0 : (now - start) / 1000)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
    }
    // The glow is composited with the same CSS transforms as the rest of the
    // picker. Size its backing store from layout, not the transient transformed
    // rectangle, and never reset an unchanged WebGL surface.
    let paintedWidth = 0, paintedHeight = 0, paintedRatio = 0
    const resize = (layoutWidth: number, layoutHeight: number) => {
      const width = Math.max(Math.round(layoutWidth), 1)
      const height = Math.max(Math.round(layoutHeight), 1)
      const pixelRatio = Math.min(window.devicePixelRatio, 2)
      if (paintedWidth === width && paintedHeight === height && paintedRatio === pixelRatio) return
      paintedWidth = width; paintedHeight = height; paintedRatio = pixelRatio
      const pixelWidth = Math.round(width * pixelRatio), pixelHeight = Math.round(height * pixelRatio)
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform2f(resolution, width, height)
      draw(performance.now())
    }
    let drawable = false
    const animate = (now: number) => {
      if (!drawable) return
      draw(now)
      frame = window.requestAnimationFrame(animate)
    }
    const observer = new ResizeObserver(([entry]) => {
      const size = entry.contentRect
      if (!size.width || !size.height) {
        drawable = false
        cancelAnimationFrame(frame)
        return
      }
      resize(size.width, size.height)
      if (!reducedMotion && !drawable) {
        drawable = true
        frame = window.requestAnimationFrame(animate)
      }
    })
    resize(canvas.clientWidth, canvas.clientHeight)
    observer.observe(canvas)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
    }
  }, [reducedMotion])
  return <span className="reasoning-max-fill" data-reveal={reveal || undefined}>
    <span className="reasoning-max-mask"><canvas ref={ref} /></span>
  </span>
}

function seedParticle(index: number, sample: number) {
  const value = 43758.5453 * Math.sin((index + 1) * 12.9898 + 78.233 * sample)
  return value - Math.floor(value)
}

function particleTarget(random: () => number) {
  const horizontal = Math.round((random() - 0.5) * 8)
  const vertical = Math.round(12 + (random() - 0.5) * 14)
  return { horizontal, vertical, seconds: 1.6 * (0.8 + 1.2 * random()) }
}

function TrackParticle({ index }: { index: number }) {
  const [target, setTarget] = useState(() => {
    let sample = 1
    return particleTarget(() => seedParticle(index, sample++))
  })
  useEffect(() => {
    let timer: number
    const update = () => {
      const next = particleTarget(Math.random)
      setTarget(next)
      timer = window.setTimeout(update, next.seconds * 1000)
    }
    const frame = window.requestAnimationFrame(update)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [])
  return <span className="reasoning-max-particle" style={{
    left: `${Math.round(4 + 92 * seedParticle(index, 14))}%`,
    opacity: 0.4 + 0.6 * seedParticle(index, 11),
    translate: `${target.horizontal}px ${target.vertical}px`,
    transform: `translate(-50%, -50%) scale(${0.5 + 0.45 * seedParticle(index, 12)})`,
    transitionDuration: `${target.seconds}s`,
  }} />
}

export function ReasoningMaxParticles() {
  return <span className="reasoning-max-particles" aria-hidden="true">
    {Array.from({ length: 14 }, (_, index) => <TrackParticle key={index} index={index} />)}
  </span>
}

export function ReasoningMaxBurst() {
  const paths = [
    [-3, -34, 0], [15, -29, 8], [30, -19, 0], [34, -2, 12], [26, 20, 0], [12, 31, 10], [-6, 34, 0], [-22, 26, 14],
    [-32, 9, 0], [-32, -10, 8], [-21, -26, 0], [7, -24, 6], [24, -9, 0], [20, 10, 10], [-9, 21, 0], [-25, -5, 12],
  ]
  return <span className="reasoning-max-burst" aria-hidden="true">
    {paths.map(([x, y, delay]) => <span key={x + ':' + y} style={{
      '--particle-end': `calc(-50% + ${x}px), calc(-50% + ${y}px)`,
      '--particle-delay': `${delay}ms`,
    } as CSSProperties} />)}
  </span>
}
