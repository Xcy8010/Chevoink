import { BadgePercent, BookOpen, CalendarDays, Check, Cloud, Cpu, Feather, FilePenLine, Gauge, Layers, MessagesSquare } from 'lucide-react'
import { isPlan, type PlanId, type PackId } from '../../../shared/membership'
import { InkIcon } from '../ink-assistant/InkIcon'

// Public comparisons only. The assistant and Studio have independent grants.
const assistantRatio = { pro69: 2.4, pro149: 5, pro299: 10, ultra: 16 }

export function OfferBenefits({ id }: { id: PlanId | PackId }) {
  const free = id === 'free'
  const plus = id === 'plus'
  const ratio = { pro69: 3, pro149: 6, pro299: 12, ultra: 20 }
  const project = {
    pro69: '长篇连载与多轮章节修订',
    pro149: '并行推进多部连载作品',
    pro299: '密集创作与整卷打磨',
    ultra: '最高用量，适合多项目持续创作',
  }
  const lines = !isPlan(id)
    ? ['一次购买，不自动续费', '适用于所有套餐', '独立于套餐周期使用']
    : free
      ? [
          '每月重置创作区基础额度',
          '与墨域写作助手讨论灵感与情节',
          '规划大纲、撰写与修订章节',
          '管理作品、角色与世界观',
          '阅读、发布与社区交流',
          '支持自定义模型',
        ]
      : plus
        ? [
            '创作区用量约为 Free 的 10 倍¹',
            '解锁你的私人助理小墨',
            '每周重置创作区额度',
            '支持更频繁的章节更新',
            '适合反复润色与续写',
            '包含 Free 的全部功能',
          ]
        : [
            `创作区用量约为 Plus 的 ${ratio[id]} 倍`,
            `小墨用量约为 Plus 的 ${assistantRatio[id]} 倍`,
            '每周重置创作区额度',
            '支持 Agent 云端运行',
            project[id],
            id === 'ultra' ? '包含 Pro 的全部功能' : '包含 Plus 的全部功能',
          ]
  const icons = !isPlan(id)
    ? [CalendarDays, Check, Layers]
    : free
      ? [CalendarDays, MessagesSquare, FilePenLine, Layers, BookOpen, Feather]
      : plus
        ? [Gauge, InkIcon, CalendarDays, FilePenLine, Feather, Check]
        : [Gauge, InkIcon, CalendarDays, Cloud, Layers, Check]
  return (
    <ul>
      {lines.map((line, i) => {
        const Icon = icons[i]
        return (
          <li key={line}>
            <Icon aria-hidden size={18} />
            <span>{line}</span>
          </li>
        )
      })}
      {isPlan(id) && !free ? <>
        <li><BadgePercent aria-hidden size={18} /><span>更多模型优惠折扣</span></li>
        <li><Cpu aria-hidden size={18} /><span>使用更优秀的模型</span></li>
      </> : null}
      {plus && <li className="offer-basis"><span>¹ 按 Plus 连续使用四周与 Free 一个月比较。</span></li>}
      {id === 'pro69' || id === 'pro149' ? <li className="offer-basis"><span>创作区用量按周比较，取近似整数。</span></li> : null}
    </ul>
  )
}
