import { ArrowUp, Plus, X } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { InkSource } from '../../../shared/contracts/ink-assistant'
import { useInk } from './ink-context'
import type { InkThread } from './use-ink-thread'

export type Revision = { text: string; file: File; reference?: File }

async function photo(file: File) {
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

export function InkComposer({ thread, target, latest, revision, processed }: {
  thread: InkThread; target: () => InkSource | undefined; latest: () => void
  revision?: Revision; processed: () => void
}) {
  const ink = useInk()!
  const input = useRef<HTMLTextAreaElement>(null)
  const choose = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  // Capture the question at the first keystroke, not after a background refresh.
  const picker = useRef<string | undefined>(undefined)
  const [photoData, setPhoto] = useState<{ name: string; image: string; reference?: string; revise: boolean }>()
  const [documentFile, setDocumentFile] = useState<{ name: string; text: string }>()
  const [reading, setReading] = useState(false)
  const serial = useRef(0)
  const { notice, setNotice } = thread
  const attach = useCallback(async (file: File, requested?: Revision) => {
    const token = ++serial.current
    setReading(true)
    setNotice('')
    try {
      if (/^text\/(?:plain|markdown)$/.test(file.type) || /\.(md|txt)$/iu.test(file.name)) {
        if (file.size > 16_000) throw Error()
        const data = await file.text()
        if (token !== serial.current) return
        if (!data.trim() || data.length > 4000 || data.includes('\0')) { setNotice('选一段不超过 4000 字的文字发给我吧。'); return }
        setPhoto(undefined)
        setDocumentFile({ name: file.name.slice(0, 128), text: data })
      } else {
        const image = await photo(file)
        const reference = requested?.reference ? await photo(requested.reference) : undefined
        if (token !== serial.current) return
        setDocumentFile(undefined)
        setPhoto({ name: file.name, image, reference, revise: !!requested })
      }
      input.current?.focus()
    } catch {
      if (token === serial.current) setNotice('这个文件打开不了，换一张图片或一段文字试试。')
    } finally {
      if (token === serial.current) setReading(false)
    }
  }, [setNotice])
  useLayoutEffect(() => {
    if (!revision) return
    picker.current = undefined
    setValue(revision.text)
    void attach(revision.file, revision)
    processed()
  }, [revision, attach, processed])
  useLayoutEffect(() => {
    const box = input.current!
    box.style.height = 'auto'
    box.style.height = Math.min(box.scrollHeight, 156) + 'px'
  }, [value])
  const disabled = !thread.view || reading || !value.trim() || !!thread.pending || !navigator.onLine
  function submit() {
    if (disabled) return
    const replyTo = target()
    const image = photoData && { data: photoData.image, reference: photoData.reference, revise: photoData.revise }
    const coverQuestionId = replyTo || image || documentFile ? undefined : picker.current
    if (thread.send({ kind: 'chat', text: value.trim(), document: documentFile, image, replyTo, coverQuestionId,
      novelId: replyTo ? undefined : ink.novelId,
      sessionId: replyTo ? undefined : ink.binding.current?.sessionId, zone: Intl.DateTimeFormat().resolvedOptions().timeZone })) {
      setPhoto(undefined)
      setDocumentFile(undefined)
      picker.current = undefined
      setValue('')
      latest()
    }
  }
  return <footer>
    <div className="notice" role="status" hidden={!thread.retry && !notice && !thread.reconnect}>
      {thread.retry ? <>还没收到发送结果。<button onClick={thread.retry}>重新确认</button></>
        : thread.reconnect ? <>我会在连上后更新消息。<button onClick={thread.reload}>重试</button></>
        : <button onClick={() => setNotice('')}>{notice}</button>}
    </div>
    <form className="composer" onSubmit={event => { event.preventDefault(); submit() }}>
      {documentFile && <div className="attached"><span>{documentFile.name}</span>
        <button type="button" aria-label="移除文档" onClick={() => setDocumentFile(undefined)}><X/></button></div>}
      {photoData && <div className="attached"><img src={photoData.image} alt="待发送图片"/>
        <span>{photoData.name}</span><button type="button" aria-label="移除图片" onClick={() => setPhoto(undefined)}><X/></button></div>}
      <div className="composeLine">
        <button id="attach" type="button" className="ib" aria-label="添加图片或文字" disabled={reading} onClick={() => choose.current?.click()}><Plus/></button>
        <textarea ref={input} rows={1} maxLength={4000} aria-label="发送消息" value={value}
          onChange={event => {
            if (!value.trim()) picker.current = thread.coverQuestionId
            setValue(event.target.value)
          }}
          placeholder={photoData?.revise ? '描述修改内容' : '发送消息'}
          onPaste={e => {
            const file = e.clipboardData.files[0]
            if (file?.type.startsWith('image/')) { e.preventDefault(); void attach(file) }
          }}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 ||
              matchMedia('(pointer:coarse)').matches) return
            e.preventDefault()
            submit()
          }}/>
        <button id="send" type="submit" disabled={disabled} aria-label="发送"><ArrowUp/></button>
      </div>
    </form>
    <input ref={choose} type="file" hidden accept="image/png,image/jpeg,image/webp,.txt,.md"
      onChange={e => {
        const file = e.currentTarget.files?.[0]
        if (file) void attach(file)
        e.currentTarget.value = ''
      }}/>
  </footer>
}
