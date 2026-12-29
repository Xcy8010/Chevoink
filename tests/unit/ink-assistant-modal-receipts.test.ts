// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })))
import { visibleModal } from '../../src/features/ink-assistant/thread/use-thread-surface'

describe('小墨消息真实可见回执', () => {
  it('detects a visible native shadow dialog only while open, not the chat host itself', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = host.attachShadow({ mode: 'open' })
    const sheet = document.createElement('section')
    sheet.setAttribute('aria-modal', 'true')
    const dialog = document.createElement('dialog')
    // jsdom does not calculate layout; supply the visible rect used by the guard.
    for (const node of [sheet, dialog]) vi.spyOn(node, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    sheet.append(dialog)
    root.append(sheet)
    try {
      expect(visibleModal(root)).toBe(false)
      dialog.setAttribute('open', '')
      expect(visibleModal(document)).toBe(false)
      expect(visibleModal(root)).toBe(true)
      const closed = new Promise<boolean>(resolve => {
        const observer = new MutationObserver(() => {
          observer.disconnect()
          resolve(visibleModal(root))
        })
        observer.observe(root, { attributes: true, subtree: true, attributeFilter: ['open'] })
        dialog.removeAttribute('open')
      })
      expect(await closed).toBe(false)
      dialog.setAttribute('open', '')
      dialog.hidden = true
      expect(visibleModal(root)).toBe(false)
    } finally {
      host.remove()
    }
  })
})
