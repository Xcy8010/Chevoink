import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { createInkOutbox } from './ink-outbox'
import type { OriginalCache } from './ink-originals'

type Photo = { name: string; image: string; reference?: string; revise: boolean }
export type Draft = {
  value: string
  references?:import('../../studio/agent/agentStore').ComposerReference[]
  picker?: string
  photo?: Photo
  files?: File[]
  editFiles?: File[]
  document?: { name: string; text: string }
}
export type Composition = { writing: Draft; edit?: Draft }
type Originals = { files: File[]; cache: OriginalCache; generation: number; novelId?: string; sessionId?: string }
type Snapshot = Composition & { reading: boolean; restoring?: boolean; uploading?: boolean; issue?: string }
const empty = (): Snapshot => ({ writing: { value: '' }, reading: false })

// A session owns the only live draft. A switch between the dock and Studio
// can replace the composer while the decoder is still working. Subscribers
// are just views, so unmounting one must neither clear nor resend anything.
function createScope(owner: string | null, epoch?: number, device?: string | null) {
  let state = empty()
  const outbox = createInkOutbox(owner, epoch)
  // Files stay in this owner/device/epoch scope across dock remounts. Only
  // server offers for the original request can share its upload receipts.
  const offers = new Map<string, Originals & { timer: number; closedOffers: Set<string> }>()
  function forgetOriginals(id: string) {
    window.clearTimeout(offers.get(id)?.timer)
    offers.delete(id)
  }
  let token = 0
  const observers = new Set<() => void>()
  const update = (value: Snapshot) => {
    state = value
    for (const observer of observers) observer()
  }
  return {
    outbox, device, offers, forgetOriginals,
    keepOriginals(id: string, files: Originals) {
      // The proposal is short-lived. Bound in-memory retention even when
      // the reply is lost and the user never reopens the conversation.
      const timer = window.setTimeout(() => forgetOriginals(id), 10 * 60_000)
      offers.set(id, { ...files, timer, closedOffers: new Set() })
    },
    read: () => state,
    subscribe(observe: () => void) {
      observers.add(observe)
      return () => { observers.delete(observe) }
    },
    change(value: string, question?: string, references?:Draft['references']) {
      if (state.edit) return update({ ...state, edit: { ...state.edit, value } })
      const picker = state.writing.value.trim() ? state.writing.picker : question
      update({ ...state, writing: { ...state.writing, value, picker, references } })
    },
    async restore(load: () => Promise<Composition & { issue?: string }>) {
      if (state.reading || state.edit || state.writing.value || state.writing.references?.length || state.writing.files) return
      const attempt = ++token
      update({ ...state, reading: true, restoring: true })
      try {
        const saved = await load()
        if (token === attempt) update({ ...saved, reading: false })
      } catch {
        if (token === attempt) update(empty())
      }
    },
    storageIssue(issue: string) {
      if (!state.issue) update({ ...state, issue })
    },
    async attach(load: () => Promise<{ photo: Photo; editFiles?: File[] } | { files: File[]; photo?: Photo; document?: Draft['document'] } | string>, editText?: string) {
      const attempt = ++token
      update({ ...state, reading: true, uploading: false, issue: undefined })
      try {
        const attachment = await load()
        if (token !== attempt) return false
        if (typeof attachment === 'string') {
          update({ ...state, reading: false, issue: attachment })
          return false
        }
        // Only a successful conversion can enter image editing. Keep the
        // ordinary draft, including any pending cover question, untouched.
        if (editText !== undefined) update({ ...state, reading: false, edit: { value: editText, ...attachment } })
        else update({ reading: false, writing: { value: state.writing.value, picker: state.writing.picker, references:state.writing.references, ...attachment } })
        return true
      } catch {
        if (token === attempt) update({ ...state, reading: false, issue: '这个文件打开不了，换一张图片或一段文字试试。' })
        return false
      }
    },
    async upload(send: (current: () => boolean) => Promise<string | undefined>) {
      if (state.edit || state.reading) return
      const attempt = ++token
      const original = state.writing
      update({ ...state, reading: true, uploading: true, issue: undefined })
      let issue: string | undefined
      try {
        issue = await send(() => token === attempt && original === state.writing)
      } catch {
        issue = '附件上传未完成，草稿已保留。请重新发送。'
      }
      if (token === attempt) update({ ...state, reading: false, uploading: false, issue })
    },
    dismiss() { update({ ...state, issue: undefined }) },
    remove() {
      token++
      const { value, picker, references } = state.writing
      update({ reading: false, writing: state.edit ? state.writing : { value, picker, references } })
    },
    sent() {
      token++
      update(state.edit ? { reading: false, writing: state.writing } : empty())
    },
    clear() {
      token++
      for (const id of offers.keys()) forgetOriginals(id)
      state = empty()
      outbox.clear()
    },
  }
}
export type DraftScope = ReturnType<typeof createScope>

export function useInkDraftScope(owner: string | null, epoch?: number, device?: string | null) {
  const scope = useMemo(() => createScope(owner, epoch, device), [owner, epoch, device])
  useLayoutEffect(() => () => scope.clear(), [scope])
  return scope
}

export function useInkDraft(scope: DraftScope) {
  return useSyncExternalStore(scope.subscribe, scope.read, scope.read)
}
