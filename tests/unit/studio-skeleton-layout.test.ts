import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { StudioSkeleton } from '@/components/ui/Skeleton'
import { readFileSync } from 'node:fs'

describe('StudioSkeleton responsive layout', () => {
  it('keeps dark shimmer independent from reversed surface colors and preserves light fallbacks', () => {
    const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const dark = css.match(/html\.dark \.studio-workspace \{([^}]+)\}/)![1]
    expect(dark).toContain('--skeleton-base: #252525')
    expect(dark).toContain('--skeleton-highlight: #343434')
    expect(css).toContain('var(--skeleton-base, var(--surface-muted)) 25%')
    expect(css).toContain('var(--skeleton-highlight, var(--surface-default)) 50%')
    expect(css).toContain("[data-studio-region='mobile-conversation']\n) { background-color: var(--surface-default); }")
    expect(css).toContain("[data-studio-region='mobile-composer']\n) { background-color: var(--studio-composer-bg); }")
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.skeleton-shimmer \{ animation: none; background-image: none; \}/)
  })
  const markup = renderToStaticMarkup(createElement(StudioSkeleton))
  const { document } = parseHTML(markup)

  it('shows the route frame immediately through each stage of studio entry', () => {
    for (const device of ['mobile', 'desktop']) {
      const frame = document.querySelector('[data-studio-skeleton="' + device + '"]')
      expect(frame).toBeTruthy()
      expect(frame?.classList.contains('studio-pending')).toBe(false)
    }
  })

  it('centers the desktop new-task placeholder and keeps the mobile input docked', () => {
    const location = { pathname: '/studio', search: '' }
    vi.stubGlobal('window', { innerWidth: 1440, location, localStorage: { getItem: () => null } })
    try {
      const render = () => parseHTML(renderToStaticMarkup(createElement(StudioSkeleton))).document
      const empty = render()
      expect(empty.querySelector('[data-studio-region="desktop-conversation"] [data-studio-region="welcome-composer"]')).toBeTruthy()
      expect(empty.querySelector('[data-studio-region="mobile-conversation"]')?.lastElementChild?.getAttribute('data-studio-region')).toBe('mobile-composer')
      location.search = '?session=existing'
      expect(render().querySelector('[data-studio-region="new-task-welcome"]')).toBeNull()
    } finally { vi.unstubAllGlobals() }
  })

  it('reserves the remembered sidebar and Editor column widths before data arrives', () => {
    const preferences = new Map([['studio-last-novel-id', 'book'], ['chevoink:studio-sidebar-width', '338']])
    vi.stubGlobal('window', { innerWidth: 1600, location: { pathname: '/studio' }, localStorage: { getItem: (key: string) => preferences.get(key) ?? null } })
    function renderLayout() { return parseHTML(renderToStaticMarkup(createElement(StudioSkeleton))).document }
    try {
      expect(renderLayout().querySelector('[data-studio-region="desktop-workspace-sidebar"]')?.getAttribute('style')).toContain('338px')
      preferences.set('chevoink:workspace-sidebar', 'collapsed')
      expect(renderLayout().querySelector('[data-studio-region="desktop-workspace-sidebar"]')).toBeNull()
      preferences.set('chevoink:perspective:book', 'ide')
      preferences.set('studio-panel-widths', JSON.stringify({ tree: 402, agent: 490 }))
      const editor = renderLayout().querySelector('[data-studio-skeleton="ide"]')!
      expect(editor.getAttribute('style')).toContain('356px minmax(0,1fr) 490px')
      expect(editor.querySelector('[data-studio-region="ide-composer"]')).toBeTruthy()
    } finally { vi.unstubAllGlobals() }
  })

  it('replaces both old stacked activity boxes with two compact capsule segments', () => {
    for (const region of ['mobile-activity', 'desktop-activity']) {
      const activity = document.querySelector(`[data-studio-region="${region}"]`)!
      expect(activity.querySelectorAll('[data-studio-activity-capsule]')).toHaveLength(2)
      expect(activity.querySelector('[data-studio-activity-capsules]')?.className).toContain('mobile:gap-0')
      expect(activity.querySelector('[data-studio-activity-capsule="changes"]')?.className).toContain('mobile:border-l')
      expect(activity.className).toContain('justify-center')
      expect(activity.innerHTML).not.toContain('border-t')
    }
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(markup).not.toContain('接受全部')
  })

  it('keeps the wide status card vertical with at most five change rows', () => {
    const dock = document.querySelector('[data-studio-region="desktop-activity-dock"]')!
    const header = document.querySelector('[data-studio-region="desktop-task-header"]')!
    expect(header.lastElementChild?.children).toHaveLength(4)
    expect(header.nextElementSibling?.contains(dock)).toBe(true)
    expect(dock.className).toContain('hidden')
    expect(dock.querySelector('[data-studio-dock-changes]')?.children).toHaveLength(5)
    expect(dock.querySelector('[data-studio-activity-capsules]')).toBeNull()
  })

  it('aligns composer controls without the old fixed-height spacer', () => {
    const mobile = document.querySelector('[data-studio-region="mobile-composer"]')!
    expect(mobile.className).toContain('rounded-full')
    expect(mobile.children).toHaveLength(3)
    expect(mobile.querySelector('[data-studio-composer-toolbar]')).toBeNull()
    const composer = document.querySelector('[data-studio-region="desktop-composer"]')!
    expect(composer.className).toContain('rounded-[20px]')
    expect(composer.querySelector('[data-studio-composer-toolbar]')?.className).toContain('mt-1.5')
    expect(composer.querySelector('[data-studio-skeleton-model-effort]')?.className).toContain('ml-auto')
    expect(composer.innerHTML).not.toMatch(/mt-(12|14)/)
    const commands = document.querySelector('[data-studio-region="desktop-command-bar"]')!
    expect(commands.children[0].hasAttribute('data-studio-history')).toBe(true)
    expect(commands.children[0].children).toHaveLength(2)
    expect(commands.lastElementChild?.hasAttribute('data-studio-command-menus')).toBe(true)
    expect(commands.lastElementChild?.children).toHaveLength(6)
  })

  it('provides a mobile skeleton matching the integrated agent workspace', () => {
    expect(markup).toContain('data-studio-skeleton="mobile"')
    expect(markup).toContain('data-studio-region="mobile-header"')
    expect(markup).toContain('data-studio-region="mobile-conversation"')
    expect(markup).toContain('data-studio-region="mobile-activity"')
    expect(markup).toContain('data-studio-region="mobile-composer"')
    expect(markup).toContain('data-studio-region="mobile-task-header"')
    const tabs = document.querySelectorAll('[data-studio-region="mobile-view-navigation"] [data-studio-nav-key]')
    expect(Array.from(tabs, tab => tab.getAttribute('data-studio-nav-key'))).toEqual(['assistant', 'editor', 'ink', 'tools'])
    expect(markup).not.toContain('mobile-bottom-nav')
    expect(markup).not.toContain('studio-bottom-nav')
    expect(markup).toContain('data-studio-nav-key="menu"')
    expect(markup).not.toContain('data-studio-nav-key="exit"')
    expect(markup).toContain('pt-[max(15px,var(--safe-top,0px))]')
    expect(markup).toContain('pb-[calc(16px_+_var(--bottom-bar-inset,0px))]')
    expect(markup).toContain('pl-[calc(16px_+_var(--safe-left,0px))]')
    expect(markup).toContain('pr-[calc(16px_+_var(--safe-right,0px))]')
  })

  it('provides a desktop Work skeleton with the fused workspace sidebar and centered conversation', () => {
    expect(markup).toContain('data-studio-skeleton="desktop"')
    const commands = document.querySelector('[data-studio-region="desktop-command-bar"]')!
    expect(document.querySelector('[data-studio-region="desktop-activity-rail"]')).toBeNull()
    expect(commands.nextElementSibling?.firstElementChild?.getAttribute('data-studio-region')).toBe('desktop-workspace-sidebar')
    expect(markup).toContain('data-studio-region="desktop-workspace-sidebar"')
    expect(markup).not.toContain('data-studio-region="desktop-task-rail"')
    expect(markup).toContain('data-studio-region="desktop-conversation"')
    expect(markup).toContain('data-studio-region="desktop-activity"')
    expect(markup).toContain('data-studio-region="desktop-composer"')
    expect(markup).toContain('data-studio-region="desktop-inspector-rail"')
    expect(markup).toContain('data-studio-inspector-tab="skills"')
    expect(markup).toContain('data-studio-skeleton-skill-entry="true"')
  })
})
