import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

describe('Agent 3.0 技能区跨端入口', () => {
  it('Work 与 IDE 共用同一个技能面板且 IDE 折叠态有独立入口', () => {
    const workspace = read('src/features/studio/StudioWorkspace.tsx')
    const inspector = read('src/features/studio/components/WorkInspector.tsx')
    const rail = read('src/features/studio/components/IdeNavigationRail.tsx')
    expect(workspace.match(/<SkillsPanel novelId=\{currentNovel\.id\}/g)?.length).toBeGreaterThanOrEqual(3)
    expect(inspector).toContain("'skills'")
    expect(inspector).toContain("label: '技能'")
    expect(rail).toContain("key: 'skills'")
  })

  it('手机端更多菜单、标题和内容区都能打开作品技能', () => {
    const workspace = read('src/features/studio/StudioWorkspace.tsx')
    const types = read('src/features/studio/types.ts')
    expect(types).toContain("'skills'")
    expect(workspace).toContain("label: '作品技能'")
    expect(workspace).toContain("mobileView === 'skills'")
    expect(workspace).toContain("setMobileView('skills')")
  })

  it('技能区共用原生弹窗，支持悬停查看、模板导入和文笔库', () => {
    const panel = read('src/features/studio/components/SkillsPanel.tsx')
    const manager = read('src/features/studio/components/SkillManagerDialog.tsx')
    const styleDialog = read('src/features/studio/components/StyleDnaDialog.tsx')
    expect(panel).toContain('<Wrench')
    expect(panel).not.toContain('<Sparkles')
    const dialog = read('src/features/studio/components/LibraryDialog.tsx')
    const css = read('src/features/studio/components/studio-modal.css')
    expect(dialog).toContain('createPortal')
    expect(dialog).toContain('node.showModal()')
    const preview = read('src/features/studio/components/WritingSkillPreview.tsx')
    expect(manager).toContain('查看模板示例')
    expect(preview).toContain('下载技能模板')
    expect(preview).toContain('使用此模板')
    expect(manager).not.toMatch(/语义版本|测试沙箱|选择许可证/)
    expect(panel).toContain('aria-haspopup="dialog"')
    const toggle = panel.slice(panel.indexOf('role="switch"'),panel.indexOf('</button>',panel.indexOf('role="switch"')))
    expect(toggle).toContain('var(--surface-contrast)')
    expect(toggle).toContain('var(--text-contrast)')
    expect(toggle).not.toMatch(/emerald|green/)
    expect(css).toContain('.studio-skill-name:hover > span { text-decoration-line: underline; }')
    expect(css).toContain('backdrop-filter: blur(2px)')
    expect(styleDialog).toContain('STYLE_SAMPLE_UPLOAD_MAX_BYTES')
    expect(styleDialog).toContain('!consent')
  })

  it('网页弹窗遮住菜单栏，桌面原生窗口保留控制区', () => {
    const css = read('src/index.css')
    const tool = read('src/features/studio/components/studio-tool-dialog.css')
    expect(css).not.toMatch(/\.studio-web-caption\[data-surface-open\]\s*\{[^}]*z-index/)
    expect(css).not.toMatch(/body:has\(\.studio-web-caption\[data-surface-open\]\)\s*\{[^}]*--studio-viewport-top/)
    expect(tool).not.toContain('.studio-web-caption[data-surface-open]')
    expect(tool).toContain('html[data-desktop-frame="studio"] .studio-tool-overlay')
  })

  it('Work 折叠轨和 Work/IDE 导航统一使用工具图标并保留技能入口', () => {
    const perspective = read('src/features/studio/components/WorkPerspective.tsx')
    const inspector = read('src/features/studio/components/WorkInspector.tsx')
    const ideRail = read('src/features/studio/components/IdeNavigationRail.tsx')
    expect(perspective).toContain("{ key: 'skills' as const, label: '技能', icon: Wrench }")
    expect(inspector).toContain("{ key: 'skills' as const, label: '技能', icon: Wrench }")
    expect(ideRail).toContain("{ key: 'skills' as const, label: '技能', icon: Wrench }")
    expect(`${perspective}${inspector}${ideRail}`).not.toContain('Sparkles')
  })

  it('所有工具历史采用单层 disclosure 行，运行态只用细进度线', () => {
    const parts = read('src/features/studio/agent/components/AgentMessageParts.tsx')
    expect(parts).toContain('border-b border-[var(--border-subtle)] bg-transparent')
    expect(parts).toContain("if (!hasProblems && display.items.length === 0) return null")
    expect(parts).toContain('group-hover:opacity-0')
    expect(parts).toContain('agent-tool-progress')
    expect(parts).not.toContain("'rounded-[10px] border bg-[var(--surface-muted)]/28'")
  })
})

it('keeps the gray modal theme scoped to the branded Windows Studio even without attached window chrome', () => {
  const css = read('src/index.css')
  const modal = read('src/features/studio/components/studio-modal.css')
  const boot = read('public/boot-theme.js')
  expect(boot).toContain("root.dataset.bootPlatform = 'windows'")
  expect(css.match(/--studio-modal-bg\s*:/g)).toHaveLength(1)
  expect(css).toMatch(/html\.dark:is\(\[data-boot-platform='windows'\], \[data-desktop-frame='studio'\]\) body:has\(\[data-studio-route\]\)\s*\{\s*--studio-modal-bg: #292929;/)
  expect(modal).toContain('background-color: var(--studio-modal-bg, var(--studio-canvas, var(--app-bg)))')
  expect(read('src/features/studio/components/studio-settings.css')).toContain("section[role='dialog'] { border-radius: 20px; background: var(--studio-modal-bg, var(--studio-settings-card))")
  expect(read('src/features/studio/components/cover-workshop.css')).toContain('--cover-panel: var(--studio-modal-bg, var(--studio-canvas, var(--app-bg)))')
})
