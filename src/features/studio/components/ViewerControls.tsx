import { useEffect, useRef, useState } from 'react'
import { Check, Ellipsis, PanelRightClose, RefreshCw, SquareSplitHorizontal } from 'lucide-react'

import { colors, defaults, sizes, weights, type useViewerAppearance } from './viewer-appearance'

type Props = {
  appearance: ReturnType<typeof useViewerAppearance>
  refresh?: () => Promise<unknown>
  onClose: () => void
  writing?: boolean
  disabled: boolean
}

export default function ViewerControls({ appearance: { settings, update }, refresh, onClose, disabled, writing }: Props) {
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); toggle.current?.focus() }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', keydown)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', keydown)
    }
  }, [open])
  const barHidden = settings.hideDiff || settings.hideBar
  const diffLabel = settings.hideDiff ? '显示差异' : '隐藏差异'
  return <div ref={root} className="vl-controls">
    {!writing && <>
    <button type="button" title="刷新查看器" aria-label="刷新查看器" disabled={!refresh || busy || disabled}
      onClick={async () => {
        setBusy(true)
        try { await refresh?.() } finally { setBusy(false) }
      }}><RefreshCw className={busy ? 'animate-spin' : ''} /></button>
    <button type="button" title={diffLabel} aria-label={diffLabel} aria-pressed={!settings.hideDiff}
      onClick={() => update({ ...settings, hideDiff: !settings.hideDiff })}>
      {settings.hideDiff ? <SquareSplitHorizontal /> : <span className="vl-swatch" />}
    </button>
    </>}
    <button type="button" ref={toggle} title="更多设置" aria-label="更多设置" aria-expanded={open}
      onClick={() => setOpen(!open)}><Ellipsis /></button>
    <button type="button" title="折叠查看器" aria-label={writing ? "关闭写入预览" : "折叠查看器"} onClick={onClose}><PanelRightClose /></button>
    {open && <div role="region" aria-label="查看器设置" className="vl-options studio-popover-glass">
      {(['size', 'weight'] as const).map(field => <div className="vl-choice" key={field}>
        <span>{field === 'size' ? '字号' : '字重'}</span>
        <div role="group" aria-label={field === 'size' ? '字号' : '字重'}>
          {(field === 'size' ? sizes : weights).map((label, index) =>
            <button type="button" key={label} aria-pressed={settings[field] === index}
              onClick={() => update({ ...settings, [field]: index })}>{label}</button>)}
        </div>
      </div>)}
      <hr />
      {([['ink', '文字颜色'], ['added', '新增颜色'], ['removed', '删除颜色']] as const).map(([field, name]) =>
        <div key={field} className="vl-choice">
          <span>{name}</span>
          <div className="vl-colors" role="group" aria-label={name}>
            {colors[field].map(([label, color], index) =>
              <button key={label} type="button" title={label} aria-label={label} aria-pressed={settings[field] === index}
                onClick={() => update({ ...settings, [field]: index })}>
                <span style={{ backgroundColor: color }} />
              </button>)}
          </div>
        </div>)}
      <hr />
      {([['hideNumbers', '隐藏行号'], ['hideDiff', '隐藏差异'], ['hideBar', '隐藏悬浮操作条']] as const).map(([field, label]) => <button key={field} type="button"
        role="checkbox" aria-checked={field === 'hideBar' ? barHidden : settings[field]}
        disabled={field === 'hideBar' && settings.hideDiff}
        onClick={() => update({ ...settings, [field]: !settings[field] })}>
        {label}{(field === 'hideBar' ? barHidden : settings[field]) && <Check />}
      </button>)}
      <hr />
      <button type="button" onClick={() => update(defaults)}>恢复默认设置</button>
    </div>}
  </div>
}
