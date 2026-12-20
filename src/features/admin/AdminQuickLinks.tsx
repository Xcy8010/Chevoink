import { useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from 'lucide-react'
import { requestJson, ApiClientError } from '@/app/api-client'
import {
  allowedShortcut,
  shortcuts,
  type Preferences,
  type Shortcut,
} from '../../../shared/contracts/admin-workbench.js'
import { useAdminDialog } from './admin-dialog'

import { shortcutUrl, useShortcuts } from './admin-shortcuts'
export function QuickEditor({
  owner,
  superAdmin,
  close,
  themePicker,
}: {
  themePicker: ReactNode
  owner: string
  superAdmin: boolean
  close: () => void
}) {
  const cache = useQueryClient()
  const current = useShortcuts(owner)
  const [edit, setEdit] = useState<Preferences>()
  const [query, search] = useState('')
  const draft = edit ?? current.data
  const save = useMutation({
    mutationFn: (value: Preferences) =>
      requestJson<Preferences>(shortcutUrl, { method: 'PUT', body: JSON.stringify(value) }),
    onSuccess: (value) => {
      cache.setQueryData(['admin', 'shortcuts', owner], value)
      close()
    },
    onError: (error) => {
      if (error instanceof ApiClientError && error.status === 409) void current.refetch()
    },
  })
  const ref = useAdminDialog(true, close)
  const pages = draft?.pages ?? []
  const update = (next: Shortcut[]) => {
    if (draft) setEdit({ ...draft, pages: next })
  }
  const move = (from: number, to: number) => {
    if (!pages[from] || !pages[to]) return
    const next = [...pages]
    next.splice(to, 0, ...next.splice(from, 1))
    update(next)
  }
  const conflict = !!edit && !!current.data && current.data.version !== edit.version
  return (
    <div className="wb-shade">
      <section ref={ref} role="dialog" aria-modal="true" aria-label="偏好设置" className="wb-drawer">
        <header>
          <h2>偏好设置</h2>
          <button aria-label="关闭" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="wb-prefs">
          {themePicker}
          <h3>快捷访问</h3>
        </div>
        {draft ? (
          <>
            <div className="wb-scroll">
              {pages.map((p, i) => (
                <div
                  key={p}
                  draggable
                  className="wb-sort"
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', p)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault()
                    move(pages.indexOf(e.dataTransfer.getData('text/plain') as Shortcut), i)
                  }}
                >
                  <GripVertical size={16} />
                  <span>{shortcuts[p]}</span>
                  <button disabled={!i} aria-label={'上移' + shortcuts[p]} onClick={() => move(i, i - 1)}>
                    <ArrowUp size={16} />
                  </button>
                  <button
                    disabled={i === pages.length - 1}
                    aria-label={'下移' + shortcuts[p]}
                    onClick={() => move(i, i + 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                  <button aria-label={'移除' + shortcuts[p]} onClick={() => update(pages.filter((x) => x !== p))}>
                    <X size={16} />
                  </button>
                </div>
              ))}
              <input
                className="wb-filter"
                aria-label="查找页面"
                placeholder="查找页面"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {Object.keys(shortcuts)
                .filter(
                  (p): p is Shortcut =>
                    allowedShortcut(p, superAdmin) && !pages.includes(p) && shortcuts[p].includes(query.trim()),
                )
                .map((p) => (
                  <button className="wb-add" key={p} onClick={() => update([...pages, p])}>
                    <Plus size={15} />
                    {shortcuts[p]}
                  </button>
                ))}
            </div>
            {conflict && current.data ? (
              <div role="alert">
                其他设备的顺序 {current.data.pages.map((p) => shortcuts[p]).join('、') || '空'}
                <div>
                  <button onClick={() => setEdit(undefined)}>采用新顺序</button>{' '}
                  <button onClick={() => setEdit({ ...current.data!, pages })}>保留我的排序</button>
                </div>
              </div>
            ) : save.error ? (
              <p role="alert">{save.error.message}</p>
            ) : null}
            <footer>
              <button onClick={close}>取消</button>
              <button className="wb-primary" disabled={conflict || save.isPending} onClick={() => save.mutate(draft)}>
                完成
              </button>
            </footer>
          </>
        ) : current.isError ? (
          <button onClick={() => void current.refetch()}>暂时无法读取，重试</button>
        ) : (
          <p>读取中…</p>
        )}
      </section>
    </div>
  )
}
