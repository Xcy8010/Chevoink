import {
  AGENT_FILE_ACCEPT, AGENT_IMAGE_MIME_TYPES, MAX_AGENT_FILE_COUNT, MAX_AGENT_IMAGE_BYTES,
  MAX_AGENT_IMAGE_COUNT, type AgentAttachmentMeta,
} from '../../../../shared/contracts/agent-attachments'
import { prepareAgentImage, readFileAsDataUrl, validateAgentFile } from '@/features/studio/agent/agent-attachments'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { useShellStore } from '@/store/useShellStore'
import { useLayoutEffect, useRef } from 'react'
import type { InkCommand, InkComponent, InkTurn } from '../../../../shared/contracts/ink-assistant'
import { inkApi } from '../ink-client'
import type { InkSessionState } from '../ink-context'

export const fileAccept = [...AGENT_IMAGE_MIME_TYPES, AGENT_FILE_ACCEPT].join(',')
export type OriginalCache = WeakMap<File, { generation: number; meta: AgentAttachmentMeta }>
export const interrupted = '草稿或会话有变化，附件没有发出。请检查后重新发送。'
const isImage = (file: File) => file.type.startsWith('image/')
const isText = (file: File) => /^text\/(?:plain|markdown)$/u.test(file.type) || /\.(md|txt)$/iu.test(file.name)

function invalid(files: File[], ordinary = false) {
  const count = files.filter(isImage).length
  if (count > MAX_AGENT_IMAGE_COUNT || files.length - count > MAX_AGENT_FILE_COUNT) {
    return `一次最多添加 ${MAX_AGENT_IMAGE_COUNT} 张图片和 ${MAX_AGENT_FILE_COUNT} 个文件。`
  }
  for (const file of files) {
    if (isImage(file)) {
      if (!(AGENT_IMAGE_MIME_TYPES as readonly string[]).includes(file.type) || !file.size) return '请选择 PNG、JPG 或 WebP 图片。'
      if (file.size > (ordinary ? 12 * 1024 * 1024 : MAX_AGENT_IMAGE_BYTES)) {
        return ordinary ? '这张图片超过了 12MB。' : '交给写作任务的图片每张不能超过 5MB。'
      }
    } else if (!(ordinary && isText(file) && file.size > 0 && file.size <= 16_000)) {
      const error = validateAgentFile(file)
      if (error) return error
    }
  }
}

export async function photo(file: File) {
  if (!/^image\/(png|jpeg|webp)$/u.test(file.type) || file.size > 12 * 1024 * 1024) throw Error()
  const image = await createImageBitmap(file)
  try {
    if (image.width * image.height > 32e6 || !image.width || !image.height) throw Error()
    const ratio = Math.min(1, 1536 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * ratio))
    canvas.height = Math.max(1, Math.round(image.height * ratio))
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/webp', .87)
    if (data.length > 2400000 || !data.startsWith('data:image/webp;base64,')) throw Error()
    return data
  } finally { image.close() }
}

export async function editImage(files: File[]) {
  const [file, reference] = files
  const preview = await photo(file)
  return { editFiles: files, photo: { name: file.name, image: preview,
    reference: reference ? await photo(reference) : undefined, revise: true } }
}

export async function localFiles(files: File[], photo: (file: File) => Promise<string>) {
  const error = invalid(files, files.length === 1)
  if (error) return error
  // Only a single image or a short piece of text has a chat representation.
  // Nothing is uploaded during file selection or when a draft changes window.
  if (files.length === 1) {
    const [file] = files
    if (isImage(file)) return { files, photo: { name: file.name, image: await photo(file), revise: false } }
    if (isText(file) && file.size <= 16_000) {
      const text = await file.text()
      if (!text.trim() || text.includes('\0')) return '这份文档里没有可读取的文字。'
      if (text.length <= 4000) return { files, document: { name: file.name.slice(0, 128), text } }
    }
  }
  return { files }
}

export async function uploadOriginals(owner: string, files: File[], cache: OriginalCache, current: () => boolean) {
  // Validate the complete batch before sending any bytes, including when
  // an ordinary 12 MB chat image becomes a 5 MB Studio reference.
  const error = invalid(files)
  if (error) return error
  const scope = getSessionQueryScope()
  const authorized = () => {
    const shell = useShellStore.getState()
    return current() && scope === getSessionQueryScope() && shell.authStatus === 'authenticated' &&
      shell.sessionUser?.id === owner && navigator.onLine
  }
  if (!authorized()) return interrupted
  const { uploadAgentAttachment } = await import('@/features/studio/agent/agentApi')
  const attachments: AgentAttachmentMeta[] = []
  for (const file of files) {
    if (!authorized()) return interrupted
    const prior = cache.get(file)
    let meta = prior?.generation === scope.generation ? prior.meta : undefined
    if (!meta) {
      const kind = isImage(file) ? 'image' : 'file'
      const dataUrl = await (kind === 'image' ? prepareAgentImage(file) : readFileAsDataUrl(file))
      if (!authorized()) return interrupted
      meta = await uploadAgentAttachment({ kind, name: file.name || '粘贴图片.png', dataUrl })
      // Save a completed upload even if the user edited the text while waiting.
      // The map belongs to one draft scope. Never persist files or URLs.
      cache.set(file, { generation: scope.generation, meta })
    }
    attachments.push(meta)
  }
  return authorized() ? attachments : interrupted
}

// An ordinary message exposes only a count in addition to its normal inline
// content. A model proposal cannot upload files. Only its confirmation can.
export function useOriginals(ink: InkSessionState, turns: InkTurn[], busy: boolean, submit: (command: InkCommand) => boolean) {
  const { draft, owner } = ink
  const live = useRef<{ ink: InkSessionState; turns: InkTurn[]; busy: boolean; submit: typeof submit }>()
  useLayoutEffect(() => {
    live.current = { ink, turns, busy, submit }
    return () => { live.current = undefined }
  })
  return (next: InkCommand) => {
    const { action } = next
    if (action.kind === 'chat' && action.localOriginals) {
      const files = draft.read().writing.files
      if (!files || files.length !== action.localOriginals || !submit(next)) return false
      const { novelId, sessionId } = action
      draft.keepOriginals(next.id, { files, cache: new WeakMap(), novelId, sessionId, generation: getSessionQueryScope().generation })
      return true
    }
    if (action.kind !== 'actionConfirm' && action.kind !== 'actionCancel') return submit(next)
    const { offerId } = action
    const card = () => live.current?.turns.find(turn => turn.id === offerId)?.reply.component
    const offer = card()
    if (offer?.kind !== 'action') return action.kind === 'actionCancel' && submit(next)
    if (!offer.localOriginals) return submit(next)
    const source = offer.originalsTurnId ?? offerId
    const batch = draft.offers.get(source)
    if (batch?.closedOffers.has(offerId)) return false
    function closeOffer() {
      if (!batch || draft.offers.get(source) !== batch) return
      batch.closedOffers.add(offerId)
      const remaining = live.current?.turns.some(({ id, reply: { component } }) =>
        component?.kind === 'action' && (component.originalsTurnId ?? id) === source &&
        component.localOriginals === batch.files.length && !batch.closedOffers.has(id))
      if (!remaining) draft.forgetOriginals(source)
    }
    if (action.kind === 'actionCancel') {
      if (!submit(next)) return false
      closeOffer()
      return true
    }
    const sameOffer = (item?: InkComponent) => item?.kind === 'action' && item.localOriginals === offer.localOriginals &&
      item.originalsTurnId === offer.originalsTurnId && item.label === offer.label && item.detail === offer.detail
    const valid = () => {
      const current = live.current
      return !!batch && draft.offers.get(source) === batch && !batch.closedOffers.has(offerId) &&
        sameOffer(card()) && offer.localOriginals === batch.files.length &&
        draft.outbox.owner === owner && draft.outbox.epoch === next.epoch &&
        !!current && !current.busy && current.ink.draft === draft && current.ink.owner === owner &&
        current.ink.novelId === batch.novelId && current.ink.binding.current?.sessionId === batch.sessionId &&
        batch.generation === getSessionQueryScope().generation
    }
    if (draft.read().reading || draft.read().edit || busy) return false
    if (!batch || !valid()) { draft.storageIssue(interrupted); return false }
    void draft.upload(async active => {
      const current = () => active() && valid()
      // A cached card can outlive its server deadline or be consumed in a
      // different tab. An empty stamp asks for this one fresh projection.
      const delta = await inkApi.checkHistory({ epoch: next.epoch, items: [{ id: offerId, stamp: '' }] }).catch(() => undefined)
      if (!delta || !current()) return interrupted
      const turn = delta.changed.find(row => row.id === offerId)
      if (delta.epoch !== next.epoch) { draft.forgetOriginals(source); return interrupted }
      if (!turn || turn.pending || !sameOffer(turn.reply.component)) {
        closeOffer()
        return interrupted
      }
      const attachments = await uploadOriginals(owner, batch.files, batch.cache, current)
      if (typeof attachments === 'string') return attachments
      if (!current() || !live.current?.submit({ ...next, action: { ...action, attachments } })) return interrupted
      closeOffer()
    })
    return true
  }
}
