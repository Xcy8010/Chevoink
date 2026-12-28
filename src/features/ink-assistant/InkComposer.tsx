import { ArrowUp, Plus } from 'lucide-react'
import { useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { ToastContext } from '@/components/ui/toast-context'
import type { InkSource } from '../../../shared/contracts/ink-assistant'
import { addressedText, privateAttachment, requestsWritingAttachments } from '../../../shared/ink-work-intent'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { useInk } from './ink-context'
import { InkAttachments } from './InkAttachments'
import type { InkThread } from './use-ink-thread'
import { useInkDraft } from './thread/use-ink-draft'
import { editImage, fileAccept, interrupted, localFiles, photo, uploadOriginals } from './thread/ink-originals'

export type Revision = { text: string; file: File; reference?: File }

export function InkComposer({ thread, target, latest, revision, processed }: {
  thread: InkThread; target: () => InkSource | undefined; latest: () => void
  revision?: Revision; processed: () => void
}) {
  const ink = useInk()!
  const input = useRef<HTMLTextAreaElement>(null)
  const choose = useRef<HTMLInputElement>(null)
  const { draft } = ink
  const { restoring, writing, edit, reading, uploading, issue } = useInkDraft(draft)
  const { value, photo: photoData, document: documentFile, files, picker } = edit ?? writing
  const attached = !!(photoData || documentFile || files?.length)
  const { notice, setNotice } = thread
  const toast = useContext(ToastContext)
  useEffect(() => {
    if (!toast || !issue || draft.read().issue !== issue) return
    toast.error(issue)
    draft.dismiss()
  }, [toast, draft, issue])
  const current = useRef<{ thread: InkThread; target: typeof target; ink: typeof ink; latest: () => void } | null>(null)
  useLayoutEffect(() => {
    current.current = { thread, target, ink, latest }
    return () => { current.current = null }
  })
  const attach = useCallback(async (batch: File[], requested?: Revision) => {
    if (!batch.length || !requested && draft.read().edit) return
    setNotice('')
    const ready = await draft.attach(async () => {
      if (!requested) return localFiles(batch, photo)
      return editImage(requested.reference ? [requested.file, requested.reference] : [requested.file])
    }, requested?.text)
    if (ready) input.current?.focus()
  }, [draft, setNotice])
  useLayoutEffect(() => {
    if (!revision) return
    void attach([revision.file], revision)
    processed()
  }, [revision, attach, processed])
  useLayoutEffect(() => {
    const box = input.current!
    box.style.height = 'auto'
    box.style.height = Math.min(box.scrollHeight, 156) + 'px'
  }, [value, attached])
  function add(batch: File[]) {
    if (batch.length && !draft.read().reading) void attach([...(draft.read().writing.files ?? []), ...batch])
  }
  const instruction = files ? addressedText(value.trim(), thread.view?.profile?.name ?? '小墨') : ''
  const task = !!files && requestsWritingAttachments(instruction)
  const guarded = task || !!photoData?.revise || !!picker && !photoData && !documentFile && !target()
  const disabled = !thread.view || reading || !value.trim() || !navigator.onLine ||
    guarded && (!!thread.pending || thread.sending || !!thread.retry)
  function submit() {
    const snapshot = draft.read()
    if (disabled || snapshot.reading || (snapshot.edit ?? snapshot.writing) !== (edit ?? writing)) return
    const replyTo = edit ? undefined : target()
    const image = photoData && { data: photoData.image, reference: photoData.reference, revise: photoData.revise }
    const coverQuestionId = replyTo || image || documentFile ? undefined : picker
    const surface = isWindowsDesktopApp() ? 'windows' : isNativeApp() ? 'android' : window.innerWidth <= 700 ? 'narrow' : 'web'
    const message = { kind: 'chat', surface, text: value.trim(), novelId: replyTo ? undefined : ink.novelId,
      sessionId: replyTo ? undefined : ink.binding.current?.sessionId, zone: Intl.DateTimeFormat().resolvedOptions().timeZone } as const
    if (files) {
      draft.dismiss()
      const warn = toast?.error ?? setNotice
      if (privateAttachment(instruction)) return warn('附件没有发出。我会把它留在本机草稿里。')
      if (task) {
        if (replyTo) return warn('请先取消引用，再把附件交给写作会话。')
        setNotice('')
        void draft.upload(async (cache, active) => {
          const valid = () => {
            const live = current.current
            return active() && !!live?.thread.view && !live.target() && live.ink.draft === draft &&
              live.ink.novelId === message.novelId && live.ink.binding.current?.sessionId === message.sessionId &&
              !live.thread.pending && !live.thread.retry && !live.thread.sending
          }
          const attachments = await uploadOriginals(ink.owner, files, cache, valid)
          if (typeof attachments === 'string') return attachments
          const live = current.current
          if (!valid() || !live?.thread.send({ ...message, attachments })) return interrupted
          draft.sent()
          live.latest()
        })
        return
      }
      if (!image && !documentFile) return warn('聊天可直接发一张图片或 4000 字内的文本。要处理这些附件，请说“把附件交给写作会话”并说明要求。')
    }
    if (thread.send({ ...message, document: documentFile, image, replyTo, coverQuestionId })) {
      draft.sent()
      latest()
    }
  }
  return <footer>
    <div className="notice" role="status" hidden={!thread.retryNotice && !notice && (!issue || !!toast) && !thread.reconnect && !uploading}>
      {thread.retryNotice && thread.retry ? <>{thread.retryNotice > 1 ? '有 ' + thread.retryNotice + ' 条操作还没收到结果。' : '还没收到操作结果。'}
        <button disabled={!navigator.onLine} onClick={thread.retry}>{thread.retryNotice > 1 ? '确认第一条' : '重新确认'}</button></>
        : uploading ? '正在上传附件…' : thread.reconnect ? <>我会在连上后更新消息。<button onClick={thread.reload}>重试</button></>
        : <button onClick={issue ? draft.dismiss : () => setNotice('')}>{issue || notice}</button>}
    </div>
    <form className={attached ? 'composer withAttachments' : 'composer'} onSubmit={event => { event.preventDefault(); submit() }}>
      {attached && <InkAttachments draft={edit ?? writing} remove={index => {
        if (!files || files.length === 1) draft.remove()
        else void attach(files.filter((_, i) => i !== index))
      }}/>}
      <div className="composeLine">
        <button id="attach" type="button" className="ib" aria-label="添加图片或文件" disabled={reading || !!edit} onClick={() => choose.current?.click()}><Plus/></button>
        <textarea ref={input} rows={1} maxLength={4000} aria-label="发送消息" value={value} readOnly={restoring}
          onChange={event => draft.change(event.target.value, thread.coverQuestionId)}
          placeholder={photoData?.revise ? '描述修改内容' : '发送消息'}
          onPaste={e => {
            const pasted = Array.from(e.clipboardData.files)
            if (pasted.length) { e.preventDefault(); add(pasted) }
          }}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 ||
              matchMedia('(pointer:coarse)').matches) return
            e.preventDefault()
            submit()
          }}/>
        <button id="send" type="submit" disabled={disabled} aria-label="发送"
          onMouseDown={event => {
            // Keep a live keyboard on the draft while the submit button
            // becomes disabled. Do not reopen a keyboard the author hid.
            if (event.button === 0 && input.current?.matches(':focus')) event.preventDefault()
          }}><ArrowUp/></button>
      </div>
    </form>
    <input ref={choose} type="file" hidden multiple accept={fileAccept}
      onChange={e => {
        add(Array.from(e.currentTarget.files ?? []))
        e.currentTarget.value = ''
      }}/>
  </footer>
}
