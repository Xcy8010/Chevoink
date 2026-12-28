import { useShellStore } from '@/store/useShellStore'
import { decryptTab, deviceKey, encryptTab } from './tab-storage'
import { pendingChatSave } from './ink-retry-cache'
import { readDraftFile, removeDraftFile, storeDraftFile } from './draft-files'
import type { Composition, DraftScope } from './use-ink-draft'

// Only the small encrypted index is updated while typing. The browser keeps
// the original attachments locally, outside Web Storage's string quota.
const slot = 'ink.composer.v1'
type Saved = {
  value: string
  picker?: string
  files: string[]
  edit?: { value: string; files: string[] }
}
const fileIssue = '部分附件没能恢复，请重新添加。'
const saveIssue = '浏览器无法保存这份草稿，刷新前请先保留文字和附件。'

function discard(id: Promise<string>) {
  void id.then(removeDraftFile).catch(() => { /* Orphaned ciphertext expires in the file store. */ })
}

export function keepComposition(draft: DraftScope, device: string | null) {
  const { owner, epoch } = draft.outbox
  if (!owner || !device || epoch === undefined) return
  const scope = JSON.stringify([slot, owner, device, epoch])
  let key: Promise<CryptoKey> | undefined
  const localKey = () => key ??= deviceKey()
  const records = new Map<File, Promise<string>>()
  let version = 0
  let active = true
  let previous = draft.read()

  async function restore(raw: string) {
    const secret = await localKey()
    const saved: Saved = JSON.parse(await decryptTab(secret, scope, raw))
    const restored: Composition & { issue?: string } = { writing: { value: saved.value, picker: saved.picker } }
    if (!saved.files.length && !saved.edit) return restored
    const { localFiles, editImage, photo } = await import('./ink-originals')
    const load = async (ids: string[]) => {
      const files = await Promise.all(ids.map(id => readDraftFile(scope, secret, id)))
      files.forEach((file, i) => records.set(file, Promise.resolve(ids[i])))
      return files
    }
    if (saved.files.length) {
      try {
        const result = await localFiles(await load(saved.files), photo)
        if (typeof result === 'string') restored.issue = result
        else Object.assign(restored.writing, result)
      } catch { restored.issue = fileIssue }
    }
    if (saved.edit) {
      try {
        restored.edit = { value: saved.edit.value, ...await editImage(await load(saved.edit.files)) }
      } catch { restored.issue = fileIssue }
    }
    return restored
  }

  function clear() {
    version++
    try { sessionStorage.removeItem(slot) } catch { /* Storage can be disabled. */ }
    for (const id of records.values()) discard(id)
    records.clear()
  }

  async function save({ writing, edit }: Composition) {
    const files = writing.files ?? []
    const edits = edit?.editFiles ?? []
    const revision = ++version
    if (!writing.value && !files.length && !edit) {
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
          value = storeDraftFile(scope, secret, file)
          records.set(file, value)
          void value.catch(() => records.delete(file))
        }
        return value
      }))
      const index: Saved = { value: writing.value, picker: writing.picker, files: await ids(files) }
      if (edit) index.edit = { value: edit.value, files: await ids(edits) }
      if (!active || revision !== version) return
      const cipher = await encryptTab(secret, scope, JSON.stringify(index))
      if (!active || revision !== version) return
      sessionStorage.setItem(slot, cipher)
      for (const [file, id] of records) {
        if (wanted.has(file)) continue
        records.delete(file)
        discard(id)
      }
    } catch {
      if (active && revision === version) draft.storageIssue(saveIssue)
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
  } else if (previous.edit || previous.writing.value || previous.writing.files) void save(previous)
  return () => {
    active = false
    unsubscribe()
    const shell = useShellStore.getState()
    if (shell.sessionUser?.id !== owner || shell.deviceSessionId !== device) clear()
  }
}
