import type { InkAction, InkComponent, InkView } from '../../../../shared/contracts/ink-assistant'
import { icons } from './icons.js'

type Commands = { act(value: InkAction): void; navigate(path: string): void }
export type ProfileChoice = Pick<InkView, 'version' | 'coverQuestionId' | 'pendingReplacement'> & { nickname: string; latestUserTurnId?: string | null; deliveredAt?: string }
type Choice = { icon: 'BookMarked' | 'BookOpen' | 'UserRound' | 'RotateCw' | 'Plus' | 'ArrowUpRight'; label: string; select(): void }

export function cancelChoice(id: string, events: Commands, label = '取消'): Choice {
  return { icon: 'RotateCw', label, select: () => events.act({ kind: 'actionCancel', offerId: id }) }
}

// Only explicit, server-issued choices become controls. References stay with
// the message text and model-authored Markdown cannot create an action.
export function messageOptions(id: string, item: InkComponent | undefined, events: Commands, profile?: ProfileChoice): Choice[] {
  const upgrade: Choice = {
    icon: 'ArrowUpRight', label: '升级套餐', select: () => events.navigate('/plan?from=companion'),
  }
  switch (item?.kind) {
    case 'action':
      return [{ icon: 'ArrowUpRight', label: item.label, select: () => events.act({ kind: 'actionConfirm', offerId: id }) },
        cancelChoice(id, events)]
    case 'authorModel':
      return [{ icon: 'RotateCw', label: item.label, select: () => events.act({ kind: 'authorModelConfirm', offerId: id }) },
        ...item.cancellable ? [{ icon: 'RotateCw' as const, label: '取消', select: () => events.act({ kind: 'authorModelCancel', offerId: id }) }] : []]
    case 'global-memory':
      return [{ icon: 'BookMarked', label: item.label, select: () => events.act({ kind: 'global-memory', id: item.id, offerId: id, accept: true }) },
        { icon: 'RotateCw', label: '取消', select: () => events.act({ kind: 'global-memory', id: item.id, offerId: id, accept: false }) }]
    case 'communitySend':
      return [{ icon: 'ArrowUpRight', label: item.label, select: () => events.act({ kind: 'communitySendConfirm', offerId: id }) },
        { icon: 'RotateCw', label: '取消', select: () => events.act({ kind: 'communitySendCancel', offerId: id }) }]
    case 'profileAvatar':
      return [{ icon: 'UserRound', label: '确认更换公开头像', select: () => events.act({ kind: 'profileAvatarConfirm', offerId: id }) },
        { icon: 'RotateCw', label: '取消', select: () => events.act({ kind: 'profileAvatarCancel', offerId: id }) }]
    case 'draftBook':
      return [{ icon: 'BookOpen', label: '确认新建作品', select: () => events.act({ kind: 'draftBook', offerId: id, accept: true }) },
        { icon: 'RotateCw', label: '取消', select: () => events.act({ kind: 'draftBook', offerId: id, accept: false }) }]
    case 'studio':
      return [{ icon: 'ArrowUpRight', label: item.label, select: () => events.act({ kind: 'studioConfirm', offerId: id }) },
        { icon: 'RotateCw', label: '取消', select: () => events.act({ kind: 'studioCancel', offerId: id }) }]
    case 'craft':
      return [{ icon: 'BookMarked', label: item.label, select: () => events.act({ kind: 'craftConfirm', offerId: id }) }]
    case 'greeting':
      return profile?.nickname ? [{
        icon: 'UserRound', label: profile.nickname,
        select: () => events.act({ kind: 'remember', scope: { kind: 'personal' }, label: '称呼',
          value: profile.nickname, version: profile.version }),
      }] : []
    case 'picture':
      return [{ icon: 'BookMarked', label: '用作封面', select: () => events.act({ kind: 'choose-book', imageId: id }) }]
    case 'books': {
      if (profile && profile.coverQuestionId !== id) return []
      const cancel = profile?.coverQuestionId === id ? [cancelChoice(id, events)] : []
      if (item.askTitle || item.options.length !== 1) return cancel
      return [{ icon: 'BookOpen', label: '确认更换',
        select: () => events.act({ kind: 'apply-cover', offerId: id, novelId: item.options[0].id, confirm: '设为作品封面' }),
      }, ...cancel]
    }
    case 'limit':
      return item.upgrade ? [upgrade] : []
    case 'studio-limit': {
      if (item.next.includes('confirm-card')) return [{
        icon: 'RotateCw', label: '确认使用一张重置卡',
        select: () => events.act({ kind: 'redeem', offerId: id, confirm: '确认使用一张重置卡' }),
      }]
      const choices = item.next.includes('upgrade') ? [upgrade] : []
      if (item.next.includes('packs')) {
        choices.push({ icon: 'Plus', label: '购买额度', select: () => events.navigate('/packs') })
      }
      return choices
    }
    default: return []
  }
}

export function optionRow(key: string, choices: Choice[]) {
  const row = document.createElement('div')
  row.className = 'message-options'
  row.dataset.optionsFor = key
  choices.forEach(({ icon, label, select }, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.do = String(index + 1)
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.innerHTML = icons[icon]
    const text = document.createElement('span')
    text.textContent = label
    button.append(svg, text)
    button.onclick = select
    row.append(button)
  })
  return row
}
