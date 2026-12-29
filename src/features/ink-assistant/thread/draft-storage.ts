import { useShellStore } from '@/store/useShellStore'
import { decryptTab, deviceKey, encryptTab } from './tab-storage'
import { pendingChatSave } from './ink-retry-cache'
import { readDraftFile, removeDraftFile, storeDraftFile } from './draft-files'
import type { Composition, DraftScope } from './use-ink-draft'

// Only the small encrypted index is updated while typing. The browser keeps
// the original attachments locally, outside Web Storage's string quota.
const slot = 'ink.composer.v1'
// A missing file must not roll back the text or discard its neighbours.
type FileId = string | null
type Saved = {
  value: string
  picker?: string
  references?:Composition['writing']['references']
  files: FileId[]
  edit?: { value: string; files: FileId[] }
}
const fileIssue = '部分附件没能恢复，请重新添加。'
const saveIssue = '浏览器无法保存这份草稿，刷新前请先保留文字和附件。'

function discard(id: Promise<FileId>) {
  void id.then(value => value ? removeDraftFile(value) : undefined).catch(() => { /* Orphaned ciphertext expires in the file store. */ })
}

export function keepComposition(draft: DraftScope, device: string | null) {
  const { owner, epoch } = draft.outbox
  if (!owner || !device || epoch === undefined) return
  const scope = JSON.stringify([slot, owner, device, epoch])
  let key: Promise<CryptoKey> | undefined
  const localKey = () => key ??= deviceKey()
  const records = new Map<File, Promise<FileId>>()
  let warning: string | undefined
  function warnOnce(message?: string) {
    if (message && message !== warning) draft.storageIssue(message)
    warning = message
  }
  let version = 0
  let active = true
  let previous = draft.read()

  async function restore(raw: string) {
    const secret = await localKey()
    const saved: Saved = JSON.parse(await decryptTab(secret, scope, raw))
    const restored: Composition & { issue?: string } = { writing: { value: saved.value, picker: saved.picker,references:saved.references } }
    if (!saved.files.length && !saved.edit) return restored
    const { localFiles, editImage, photo } = await import('./ink-originals')
    const load = async (ids: FileId[]) => {
      const files = await Promise.all(ids.map(async id => {
        if (!id) return
        const file = await readDraftFile(scope, secret, id).catch(() => undefined)
        if (file) records.set(file, Promise.resolve(id))
        return file
      }))
      if (files.some(file => !file)) restored.issue = fileIssue
      return files
    }
    if (saved.files.length) {
      try {
        const files = (await load(saved.files)).filter(file => file !== undefined)
        if (files.length) {
          const result = await localFiles(files, photo)
          if (typeof result === 'string') restored.issue = result
          else Object.assign(restored.writing, result)
        }
      } catch { restored.issue = fileIssue }
    }
    if (saved.edit) {
      try {
        // The two positions mean original and reference. Never promote a reference.
        const [original, reference] = await load(saved.edit.files)
        if (original) {
          const images = reference ? [original, reference] : [original]
          restored.edit = { value: saved.edit.value, ...await editImage(images) }
          if (!reference && saved.edit.files.length > 1) restored.issue = '参考图没能恢复，原图和修改说明已保留。'
        }
      } catch { restored.issue = fileIssue }
    }
    return restored
  }

  function clear() {
    version++
    try { sessionStorage.removeItem(slot) } catch { /* Storage can be disabled. */ }
    for (const id of records.values()) discard(id)
    records.clear()
    warning = undefined
  }

  async function save({ writing, edit }: Composition) {
    const files = writing.files ?? []
    const edits = edit?.editFiles ?? []
    const revision = ++version
    if (!writing.value && !writing.references?.length && !files.length && !edit) {
      const handoff = pendingChatSave(draft.outbox)
      if (handoff) await handoff
      if (active && revision === version) clear()
      return
    }
    try {
      const secret = await localKey()
      if (!active || revision !== version) return
      const wanted = new Set([...files, ...edits])
      const ids = (list: File[]) => Promise.all(list.map(file => {
        let value = records.get(file)
        if (!value) {
          // Do not re-encode a rejected multi-megabyte original on every key.
          value = storeDraftFile(scope, secret, file).catch(() => null)
          records.set(file, value)
        }
        return value
      }))
      const index: Saved = { value: writing.value, picker: writing.picker, references:writing.references, files: await ids(files) }
      if (edit) index.edit = { value: edit.value, files: await ids(edits) }
      if (!active || revision !== version) return
      const cipher = await encryptTab(secret, scope, JSON.stringify(index))
      if (!active || revision !== version) return
      sessionStorage.setItem(slot, cipher)
      warnOnce(index.files.includes(null) || index.edit?.files.includes(null)
        ? '有附件未能暂存，刷新后需要重新添加。' : undefined)
      for (const [file, id] of records) {
        if (wanted.has(file)) continue
        records.delete(file)
        discard(id)
      }
    } catch {
      if (active && revision === version) warnOnce(saveIssue)
    }
  }

  const unsubscribe = draft.subscribe(() => {
    const current = draft.read()
    const before = previous
    previous = current
    if (current.restoring || before.restoring) return
    if (current.writing !== before.writing || current.edit !== before.edit) void save(current)
  })
  let raw: string | null = null
  try { raw = sessionStorage.getItem(slot) } catch { /* Retain the in-memory draft. */ }
  if (raw) {
    const value = raw
    void draft.restore(() => restore(value))
  } else if (previous.edit || previous.writing.value || previous.writing.references?.length || previous.writing.files) void save(previous)
  return () => {
    active = false
    unsubscribe()
    const shell = useShellStore.getState()
    if (shell.sessionUser?.id !== owner || shell.deviceSessionId !== device) clear()
  }
}
