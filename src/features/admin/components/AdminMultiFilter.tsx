import { ChevronDown } from 'lucide-react'
import { useAdminPopover } from './use-admin-popover'
import './credit-actions.css'

type Choice = readonly [value: string, label: string]

type FilterProps = {
  label: string
  options: readonly Choice[]
  value: string
  onChange: (value: string) => void
}

export function AdminChoiceFilter(props: FilterProps & { resetTo?: string }) {
  return <AdminMultiFilter {...props} single />
}

export function AdminMultiFilter({ label, options, value, onChange, single = false, resetTo = '' }: FilterProps & {
  single?: boolean
  resetTo?: string
}) {
  const { open, setOpen, anchor, panel, id } = useAdminPopover(true)
  const selected = new Set(single ? [value] : value ? value.split(',') : [])
  const names = options.filter(([key]) => selected.has(key)).map(([, name]) => name)
  const active = single ? value !== resetTo : selected.size > 0
  if (single && value && value !== resetTo && !names.length) names.push(value)
  const title = names.length ? label + ' · ' + names.join('、') : '全部' + label
  function choose(value: string) {
    onChange(value)
    if (single) {
      setOpen(false)
      anchor.current?.focus({ preventScroll: true })
    }
  }

  function toggle(key: string) {
    if (single) {
      choose(key === value ? resetTo : key)
      return
    }
    const next = new Set(selected)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    onChange(options.map(([id]) => id).filter(id => next.has(id)).join(','))
  }

  return (
    <div className="admin-multi-filter">
      <button type="button" ref={anchor} className="admin-filter-trigger" title={title}
        aria-label={label + '筛选'} aria-description={title} aria-expanded={open}
        aria-controls={open ? id : undefined} data-active={active}
        onClick={() => setOpen(!open)}>
        <span>{names.length === 1 ? names[0] : label}</span>
        {selected.size > 1 && <b>{selected.size}</b>}
        <ChevronDown size={15} aria-hidden />
      </button>
      {open && <div ref={panel} id={id} className="credit-actions-panel admin-filter-panel" role="group" aria-label={label}>
        <div className="admin-filter-heading">
          <span>{label}</span>
          <button type="button" disabled={!active} onClick={() => choose(resetTo)}>{resetTo && resetTo !== 'all' ? '重置' : '清空'}</button>
        </div>
        {options.map(([key, name]) => (
          <label key={key} onMouseDown={event => {
            // Keep focus inside the popover until the label activates its checkbox.
            if (event.target === event.currentTarget) event.preventDefault()
          }}>
            <input type="checkbox" checked={selected.has(key)} onChange={() => toggle(key)} />
            {name}
          </label>
        ))}
      </div>}
    </div>
  )
}
