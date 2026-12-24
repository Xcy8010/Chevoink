import { describe, expect, it } from 'vitest'
import { visibleSelectionAnchor } from '../../src/features/studio/components/viewer-selection-anchor'

const port = { left: 100, top: 80, right: 500, bottom: 440 }
const rect = (x: number, y: number) => ({ left: x, right: x, top: y, bottom: y + 30 })

describe('viewer selection endpoint clipping', () => {
  it('tracks the real top and bottom of individual text endpoints', () => {
    expect(visibleSelectionAnchor(rect(140, 160), port, false)).toEqual({ x: 40, y: 80 })
    expect(visibleSelectionAnchor(rect(140, 160), port, true)).toEqual({ x: 40, y: 110 })
    expect(visibleSelectionAnchor(rect(140, 120), port, false)).toEqual({ x: 40, y: 40 })
  })
  it('hides an escaped endpoint independently, including the entire dot at both edges', () => {
    expect(visibleSelectionAnchor(rect(140, 64), port, false)).toBeUndefined()
    expect(visibleSelectionAnchor(rect(140, 64), port, true)).toEqual({ x: 40, y: 14 })
    expect(visibleSelectionAnchor(rect(140, 83), port, false)).toBeUndefined()
    expect(visibleSelectionAnchor(rect(140, 410), port, true)).toBeUndefined()
    expect(visibleSelectionAnchor(rect(496, 120), port, false)).toBeUndefined()
    expect(visibleSelectionAnchor(rect(140, 450), port, true)).toBeUndefined()
  })
})
