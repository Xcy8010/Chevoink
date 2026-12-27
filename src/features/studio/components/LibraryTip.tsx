import { useCallback, useId, useState, type ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import { OptionTooltip } from '../agent/components/AgentQuestionCard'
import { useStudioPresence } from './use-studio-presence'

export function LibraryTip({ label, children, maxHeight }: {label: string; children: ReactNode; maxHeight?: number}) {
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const close = useCallback(() => setAnchor(null), [])
  const tip = useStudioPresence(anchor)
  return <>
    <button type="button" className="studio-setting-tip" aria-label={label} aria-expanded={!!anchor}
      aria-describedby={anchor ? id : undefined}
      onKeyDown={event => {
        if (event.key === 'Escape' && anchor) {
          event.preventDefault()
          event.stopPropagation()
          close()
        }
      }}
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
      <CircleAlert size={15} aria-hidden/>
    </button>
    {tip.rendered && <OptionTooltip id={id} phase={tip.phase} anchor={tip.rendered} maxHeight={maxHeight} onClose={close} detail={children}/>}
  </>
}

export function StyleLearningTip() {
  return <LibraryTip label="文笔学习与计费说明" maxHeight={316}>
    <div className="space-y-2">
      <p><strong>使用哪个模型</strong><br/>开始学习时，所选原文会分段发送给创作区输入框里选中的模型。</p>
      <p><strong>什么是文笔蒸馏</strong><br/>模型会从原文中提炼写作规则，例如用短句写对白、由近及远写景。学完时如果还没有在用的文笔，新文笔会自动用于本作品。已有的选择会保留。墨域写作助手在续写和改稿时参考这些规则，不会改动已写好的章节或重新训练模型。</p>
      <p><strong>如何计费</strong><br/>内置模型按实际用量和模型费率消耗创作额度。自定义模型不扣启创墨域的创作额度，是否收费及费用由你配置的服务商决定。</p>
    </div>
  </LibraryTip>
}
