import { useEffect, useState, type CSSProperties } from 'react'

export const colors = {
  ink: [['默认', 'var(--text-primary)'], ['暖灰', 'light-dark(#443b35, #e4dcd3)'], ['青灰', 'light-dark(#243e4c, #c9dfeb)'], ['浅金', 'light-dark(#5a431e, #f0deb6)']],
  added: [['默认绿', 'light-dark(#34b973, #46c77b)'], ['松石', 'light-dark(#00877f, #44d5c4)'], ['湖蓝', 'light-dark(#2875ca, #71acff)'], ['草绿', 'light-dark(#649229, #a7ce6b)']],
  removed: [['默认红', 'light-dark(#ed5149, #ff4038)'], ['陶橙', 'light-dark(#c05d20, #f39459)'], ['玫瑰', 'light-dark(#be457f, #ee84a8)'], ['藤紫', 'light-dark(#8755c3, #c498ef)']],
} as const

export const sizes = ['小', '中', '大', '特大']
export const weights = ['细', '中', '粗', '特粗']
export const defaults = { size: 1, weight: 1, ink: 0, added: 0, removed: 0, hideNumbers: false, hideDiff: false, hideBar: false }
type Settings = typeof defaults
const key = 'chevoink:viewer-appearance:v1'

function readSettings() {
  const next = { ...defaults }
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
    for (const field of ['size', 'weight', 'ink', 'added', 'removed'] as const) {
      if ([0, 1, 2, 3].includes(saved[field])) next[field] = saved[field]
    }
    next.hideNumbers = saved.hideNumbers === true
    next.hideDiff = saved.hideDiff === true
    next.hideBar = saved.hideBar === true
  } catch { /* Display preferences are optional. */ }
  return next
}

export function useViewerAppearance() {
  const [settings, set] = useState(readSettings)
  // The live writing overlay and the underlying editor stay mounted together.
  useEffect(() => {
    const sync = () => set(readSettings())
    window.addEventListener(key, sync)
    return () => window.removeEventListener(key, sync)
  }, [])
  const update = (next: Settings) => {
    set(next)
    try { localStorage.setItem(key, JSON.stringify(next)); window.dispatchEvent(new Event(key)) } catch { /* Keep this viewer usable. */ }
  }
  const style = {
    '--vl-leading': [-2, 0, 3, 6][settings.size] + 'px',
    '--vl-size': [-2, 0, 3, 6][settings.size] + 'px',
    '--vl-weight': [300, 400, 600, 800][settings.weight],
    '--vl-color': settings.ink ? colors.ink[settings.ink][1] : undefined,
    '--vl-add': settings.added ? colors.added[settings.added][1] : undefined,
    '--vl-remove': settings.removed ? colors.removed[settings.removed][1] : undefined,
  } as CSSProperties
  return { settings, update, style }
}
