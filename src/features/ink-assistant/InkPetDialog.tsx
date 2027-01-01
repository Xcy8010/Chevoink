import { useLayoutEffect, useRef } from 'react'
import { still } from './motion/player.js'
import { InkShadow } from './InkShadow'
import css from './motion/workspace.css?inline'

type Options = { onDismiss: () => void; onAdopt: () => void }
function Adoption({ onDismiss, onAdopt }: Options) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const target = dialog.current!
    target.showModal()
    return () => target.close()
  }, [])
  return <dialog ref={dialog} id="adopt" aria-labelledby="adopt-title" aria-describedby="adopt-copy" onCancel={onDismiss}>
    <img src={still} alt="" draggable="false"/>
    <h2 id="adopt-title">认识小墨</h2>
    <p id="adopt-copy">小墨是启创墨域全平台的智能助手。领养后，点一下小墨，就能问功能、找好书、管理作品或查看消息。</p>
    <div className="adopt-actions">
      <button type="button" id="adopt-later" onClick={onDismiss}>下次再聊</button>
      <button type="button" id="adopt-go" onClick={onAdopt}>了解小墨</button>
    </div>
  </dialog>
}
export default function InkPetDialog(options: Options) {
  return <InkShadow id="ink-adoption" css={css}><Adoption {...options}/></InkShadow>
}
