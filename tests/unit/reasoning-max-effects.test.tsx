// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ReasoningMaxFill } from '@/features/studio/agent/components/ReasoningMaxEffects'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('preserves the glow but does not reallocate an unchanged WebGL backing store on initial observation', () => {
  let notify!: ResizeObserverCallback
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { notify = callback }
    observe() {}
    disconnect = disconnect
  })
  vi.stubGlobal('WebGLRenderingContext', class {})
  vi.stubGlobal('devicePixelRatio', 2)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(240)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(46)
  const gl = {
    createShader: vi.fn(() => ({})), shaderSource: vi.fn(), compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true), deleteShader: vi.fn(), createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(), linkProgram: vi.fn(), getProgramParameter: vi.fn(() => true),
    createBuffer: vi.fn(() => ({})), deleteProgram: vi.fn(), getAttribLocation: vi.fn(() => 0),
    getUniformLocation: vi.fn(() => ({})), useProgram: vi.fn(), bindBuffer: vi.fn(),
    bufferData: vi.fn(), enableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(),
    uniform1f: vi.fn(), drawArrays: vi.fn(), viewport: vi.fn(), uniform2f: vi.fn(), deleteBuffer: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl as unknown as WebGLRenderingContext)
  const v = render(<ReasoningMaxFill reveal={false} reducedMotion />)
  const canvas = v.container.querySelector('canvas')!
  expect(canvas.width).toBe(480)
  expect(canvas.height).toBe(92)
  expect(gl.viewport).toHaveBeenCalledOnce()
  expect(gl.drawArrays).toHaveBeenCalledOnce()
  const resize = (width: number, height: number) => act(() => notify([{ contentRect: { width, height } } as ResizeObserverEntry], {} as ResizeObserver))
  resize(240, 46)
  expect(gl.viewport).toHaveBeenCalledOnce()
  expect(gl.drawArrays).toHaveBeenCalledOnce()
  resize(260, 46)
  expect(canvas.width).toBe(520)
  expect(canvas.height).toBe(92)
  expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 520, 92)
  expect(gl.uniform2f).toHaveBeenLastCalledWith(expect.anything(), 260, 46)
  expect(gl.drawArrays).toHaveBeenCalledTimes(2)
  v.unmount()
  expect(disconnect).toHaveBeenCalledOnce()
  expect(gl.deleteBuffer).toHaveBeenCalledOnce()
})