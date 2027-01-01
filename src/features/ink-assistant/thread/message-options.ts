import type { InkAction, InkComponent, InkView } from '../../../../shared/contracts/ink-assistant'
import { icons } from './icons.js'

type Commands = { act(value: InkAction): boolean | void; navigate(path: string): void }
export type ProfileChoice = Pick<InkView, 'version' | 'coverQuestionId' | 'pendingReplacement'> & { nickname: string; latestUserTurnId?: string | null; deliveredAt?: string }
type Choice = { icon?: 'BookMarked' | 'BookOpen' | 'UserRound' | 'RotateCw' | 'Plus' | 'ArrowUpRight'; label: string; disabled?: boolean; once?: boolean; select(): boolean | void }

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
        ...item.remember ? [{ icon: 'BookMarked' as const, label: item.remember,
          select: () => events.act({ kind: 'actionConfirm', offerId: id, remember: true }) }] : [],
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
    case 'picture': {
      const choices: Choice[] = []
      if (!item.applied) choices.push({ icon: 'BookMarked', label: '用作封面', select: () => events.act({ kind: 'choose-book', applyBound: true, imageId: id }) })
      const grantId = item.revokeGrant
      if (grantId) choices.push({ icon: 'RotateCw', label: '取消本书生图授权', select: () => events.act({ kind: 'revokePictureGrant', grantId }) })
      return choices
    }
    case 'books': {
      if (profile && profile.coverQuestionId !== id) return []
      const cancel = profile?.coverQuestionId === id ? [cancelChoice(id, events)] : []
      if (item.askTitle) return cancel
      const choices = item.options.filter(book => item.options.every(other => other === book || other.title !== book.title))
      return [...choices.map(book => ({
        icon: 'BookOpen' as const, label: '设为《' + book.title + '》封面' + (book.public ? '（已公开）' : ''),
        select: () => events.act({ kind: 'apply-cover', offerId: id, novelId: book.id, confirm: '设为作品封面' }),
      })), ...cancel]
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

/** Ordinary options always send the visible text through the normal composer.
 * They are never a substitute for a typed authorization action. */
export function quickReplyOptions(id: string, labels: string[], events: Commands, live: boolean): Choice[] {
  return labels.map(label => ({ label, disabled: !live, once: true, select: () =>
    live ? events.act({ kind: 'chat', text: label, replyTo: { turnId: id, side: 'ink' } }) : false }))
}

export function optionRow(key: string, choices: Choice[]) {
  const row = document.createElement('div')
  row.className = 'message-options'
  row.dataset.optionsFor = key
  choices.forEach(({ icon, label, select, disabled, once }, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.do = String(index + 1)
    button.disabled = !!disabled
    if (icon) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('viewBox', '0 0 24 24')
      svg.setAttribute('aria-hidden', 'true')
      svg.innerHTML = icons[icon]
      button.append(svg)
    }
    const text = document.createElement('span')
    text.textContent = label
    button.append(text)
    button.onclick = () => {
      if (button.disabled) return
      const accepted = select() === true
      if (accepted && once) row.querySelectorAll('button').forEach(option => { option.disabled = true })
      if (accepted && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        button.animate?.([{ opacity: .64, transform: 'scale(.985)' }, { opacity: 1, transform: 'scale(1)' }],
          { duration: 220, easing: 'ease-out' })
      }
    }
    row.append(button)
  })
  return row
}
