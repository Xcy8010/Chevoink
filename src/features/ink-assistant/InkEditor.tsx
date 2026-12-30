import { useLayoutEffect, useRef, useState } from 'react'
import { PencilLine, X } from 'lucide-react'
import { useToast } from '@/components/ui/toast-context'
import { useInk } from './ink-context'
import { inkApi, command } from './ink-client'
import { InkPortrait } from './InkPortrait'
import { InkShadow } from './InkShadow'
import css from './motion/editor.css?inline'
import { inkLookLabel } from '../../../shared/ink-profile-look'

function EditDialog({ close }: { close: () => void }) {
  const ink = useInk()!
  const toast = useToast()
  const [initial] = useState(() => ink.identity!)
  const [name, setName] = useState(initial.profile!.name)
  const [look, setLook] = useState(initial.profile!.look)
  const [saving, setSaving] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const exit = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const unregister = toast.registerDialog?.(dialog)
    exit.current?.focus({ preventScroll: true })
    return () => { unregister?.(); dialog.close() }
  }, [toast])
  async function save() {
    if (!name.trim() || saving) return
    if (name.trim() === initial.profile?.name && look === initial.profile.look) { close(); return }
    setSaving(true)
    try {
      await inkApi.execute(command(initial.epoch, { kind: 'profile', version: initial.version, look, name: name.trim() }))
      const next = await inkApi.view()
      ink.updated(next)
      ink.refresh(true)
      if (next.profile?.name === name.trim() && next.profile.look === look) close()
      else toast.error('伙伴设置有变化，请重新打开后再改。')
    } catch { toast.error('暂时没连上，修改还在这里。') } finally { setSaving(false) }
  }
  return <dialog aria-label="编辑伙伴" ref={ref} onCancel={close}>
    <button id="close" type="button" ref={exit} aria-label="关闭编辑" onClick={close}><X size={18}/></button>
    <form onSubmit={e => { e.preventDefault(); void save() }}>
      <div className="portrait"><InkPortrait fish={look === 'fish'} size={132} preview/></div>
      <label className="name" htmlFor="nickname"><PencilLine/>
        <input maxLength={24} id="nickname" autoComplete="off" aria-label="伙伴名称" spellCheck={false}
          value={name} onChange={event => setName(event.target.value)} placeholder="小墨"
          style={{ width: Math.min(12, Math.max(2.2, [...name].reduce((n, c) => n + (/[^\x20-\x7E]/u.test(c) ? 1 : .64), .24))) + 'em' }}/>
      </label>
      <div className="options" role="group" aria-label="选择形象">
        {(['ink', 'fish'] as const).map(id => <button type="button" key={id} aria-pressed={look === id} onClick={() => setLook(id)}>
          <InkPortrait fish={id === 'fish'} size={82} still/><span>{inkLookLabel(id)}</span>
        </button>)}
      </div>
      <footer><button id="cancel" type="button" onClick={close}>取消</button>
        <button type="submit" id="save" disabled={saving || !name.trim()}>保存</button></footer>
    </form>
  </dialog>
}

export function InkEditor({ close }: { close: () => void }) {
  return <InkShadow id="ink-character-editor" css={css}><EditDialog close={close}/></InkShadow>
}
