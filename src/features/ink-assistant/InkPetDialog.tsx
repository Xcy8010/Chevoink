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
    <h2 id="adopt-title">你还没有小墨</h2>
    <p id="adopt-copy">领养小墨后，就能让它在屏幕上陪你写作。</p>
    <div className="adopt-actions">
      <button type="button" id="adopt-later" onClick={onDismiss}>稍后再说</button>
      <button type="button" id="adopt-go" onClick={onAdopt}>立即前往</button>
    </div>
  </dialog>
}
export default function InkPetDialog(options: Options) {
  return <InkShadow id="ink-adoption" css={css}><Adoption {...options}/></InkShadow>
}
