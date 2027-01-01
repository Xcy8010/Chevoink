import { isHandheldUI } from '@/lib/handheld'

const gap = 12
const bottomControls = '.post-composer-bar, .app-messages-main textarea, main .fixed.inset-x-0.bottom-0'

// Short covers may have no gap in the rail. Try the free end of the
// header, looking through the pet itself without watching scrolling rows.
function clearSpace(left: number, right: number, top: number, size: number) {
  const hit = (x: number, y: number) => document.elementsFromPoint?.(x, y)
    .some(node => node.closest('button, a, input, textarea, [role=button], [role=tab], [role=menu]'))
  for (let x = right - size - gap; x >= left; x -= size + gap) {
    if (!hit(x + size / 2, top + size / 2) && ![4, size - 4].some(dx => hit(x + dx, top + 5) || hit(x + dx, top + size - 5))) return { left: x, top }
  }
}
const clamp = (x: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, x))

// Read the live controls on layout changes only. A remembered point is a
// preference, never permission to cover a tab after a rotation or fold.
export function measureSitePet() {
  const frame = document.querySelector('[data-fold-site-frame]')
  if (!frame && !isHandheldUI()) return
  const rect = (selector: string) => {
    const box = document.querySelector(selector)?.getBoundingClientRect()
    return box?.width && box.height ? box : undefined
  }
  const nav = rect('.app-bottom-nav')
  const rail = nav && nav.height > nav.width ? nav : undefined
  const status = rect('.fold-status')
  const styles = getComputedStyle(document.documentElement)
  const safe = (edge: string) => parseFloat(styles.getPropertyValue('--safe-' + edge)) || 0
  const min = Math.max(safe('left'), rect('.site-rail')?.right ?? 0) + gap
  const edge = innerWidth - safe('right')
  const floor = innerHeight - safe('bottom')
  const size = Math.round(Math.min(56, rail?.width ?? Infinity, Math.max(48, Math.min(innerWidth, innerHeight) * .14)))
  const ceiling = rail && status ? Math.max(safe('top'), status.top) : safe('top') + gap
  const bar = rect(bottomControls)
  const bottom = Math.min(nav && !rail ? nav.top : floor, bar?.top ?? floor) - gap - size
  // The gap between the indicator and the rail is a natural resting place
  // that leaves the reading column, unread badge and compose action clear.
  const column = rail ?? status
  const rest = (rail?.top ?? floor) - size - gap
  const perch = column && rest >= (status?.bottom ?? ceiling) + gap
  const create = rect('.community-composer-trigger')
  const headerAction = create && create.top < ceiling + size + gap
  const open = rail && !perch
    ? clearSpace(min, headerAction ? create.left : rail.left, ceiling, size)
      ?? clearSpace(min, rail.left, ceiling + size + gap, size)
    : undefined
  const defaultTop = perch ? rest : open?.top
    ?? Math.min(bottom, (create && !headerAction ? create.top : floor - (nav ? 0 : 86)) - size - gap)
  const defaultLeft = perch ? column.left + (column.width - size) / 2 : open?.left ?? edge - size - gap
  function limits(top: number) {
    let right = edge - 4
    if (rail && top + size + gap > rail.top) right = Math.min(right, rail.left - gap)
    if (status && top < status.bottom + gap) right = Math.min(right, status.left - gap)
    if (create && top + size + gap > create.top && top < create.bottom + gap) right = Math.min(right, create.left - gap)
    return { min, max: Math.max(min, right - size) }
  }
  return {
    size, limits,
    position(point?: readonly number[] | null) {
      const top = clamp(point ? point[1] * innerHeight - size / 2 : defaultTop, ceiling, !point && perch ? rest : bottom)
      const { min, max } = limits(top)
      const left = clamp(point ? point[0] * innerWidth - size / 2 : defaultLeft, min, max)
      return { left, top }
    },
  }
}

export function observeSitePet(resize: () => void) {
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(resize)
  document.querySelectorAll('.app-bottom-nav, .site-rail, [data-fold-site-frame], .community-composer-trigger, .fold-status, ' + bottomControls)
    .forEach(node => observer.observe(node))
  return () => observer.disconnect()
}
