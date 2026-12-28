import { File as FileIcon, FileText, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef } from 'react'
import type { DraftScope } from './thread/use-ink-draft'

type Draft = ReturnType<DraftScope['read']>['writing']

function Picture({ name, image, file }: { name: string; image?: string; file?: File }) {
  const description = useId()
  const preview = useRef<HTMLImageElement>(null)
  // A single chat image is already encoded. Batch previews live only
  // in the mounted window and never replace the draft's original files.
  useLayoutEffect(() => {
    if (!file || !URL.createObjectURL) return
    const url = URL.createObjectURL(file)
    preview.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <>
    <img ref={preview} src={image} alt="待发送图片" aria-describedby={description} draggable={false} decoding="async"/>
    <span hidden id={description}>{name}</span>
  </>
}

function DocumentCard({ name }: { name: string }) {
  return <>
    <FileIcon aria-hidden="true"/>
    <div className="attachmentLabel"><FileText aria-hidden="true"/><span dir="auto" title={name}>{name}</span></div>
  </>
}

export function InkAttachments({ draft: { files, photo, document }, remove }: {
  draft: Draft; remove: (index: number) => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  const count = files?.length ?? 1
  const previous = useRef(0)
  useLayoutEffect(() => {
    const row = strip.current!
    if (count > previous.current) row.scrollLeft = row.scrollWidth
    previous.current = count
  }, [count])
  return <div ref={strip} className="attachmentStrip" role="group" aria-label="待发送附件">
    {photo ? <div className="attachmentCard">
      <Picture name={photo.name} image={photo.image}/>
      <button type="button" aria-label={photo.revise ? '取消改图，返回原草稿' : '移除图片'}
        onClick={() => remove(0)}><X/></button>
    </div> : files?.map((file, index) => <div className="attachmentCard" key={index}>
      {file.type.startsWith('image/') ? <Picture name={file.name} file={file}/> : <DocumentCard name={file.name}/>}
      <button type="button" aria-label={document ? '移除文档' : '移除附件 ' + file.name}
        onClick={() => remove(index)}><X/></button>
    </div>)}
  </div>
}
