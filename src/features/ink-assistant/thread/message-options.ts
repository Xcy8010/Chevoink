import type { InkAction, InkComponent, InkView } from '../../../../shared/contracts/ink-assistant'
import { icons } from './icons.js'

type Commands = { act(value: InkAction): boolean | void; navigate(path: string): void }
export type ProfileChoice = Pick<InkView, 'version' | 'coverQuestionId' | 'pendingReplacement'> & { nickname: string; latestUserTurnId?: string | null; deliveredAt?: string; admitted?: string; sending?: boolean }
type Choice = { checked?: boolean; icon?: 'BookMarked' | 'BookOpen' | 'UserRound' | 'RotateCw' | 'Plus' | 'ArrowUpRight'; label: string; disabled?: boolean; once?: boolean; select(): boolean | void }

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
      if (item.applied) choices.push({ icon: 'BookMarked', label: '已用作封面', checked: true, disabled: true, select: () => false })
      else if (!item.coverClosed) choices.push({ icon: 'BookMarked', checked: false, disabled: profile?.sending, label: '用作封面', select: () => events.act({ kind: 'choose-book', applyBound: true, imageId: id }) })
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
        icon: 'BookOpen' as const, label: '设为' + (book.public ? '公开作品' : '') + '《' + book.title + '》封面',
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

// Visual feedback only. Never convert typed text into a structured action.
export function typedOption(labels: string[], text: string) {
  if (labels.includes(text)) return text
  const ordinal = /^(?:我)?(?:选)?第([一二三四五六七八1-8])(?:个|项)[。！!]?$/u.exec(text)?.[1]
  if (ordinal) return labels[(Number(ordinal) || '一二三四五六七八'.indexOf(ordinal) + 1) - 1]
}

/** Ordinary options always send the visible text through the normal composer.
 * They are never a substitute for a typed authorization action. */
export function quickReplyOptions(id: string, labels: string[], events: Commands, live: boolean, selected?: string): Choice[] {
  return labels.map(label => ({ label, checked: selected === label, disabled: !live, once: true, select: () =>
    live ? events.act({ kind: 'chat', buttonReply: true, text: label, replyTo: { turnId: id, side: 'ink' } }) : false }))
}

export function optionRow(key: string, choices: Choice[]) {
  const row = document.createElement('div')
  row.className = 'message-options'
  row.dataset.optionsFor = key
  choices.forEach(({ icon }, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.do = String(index + 1)
    if (icon) {
      button.dataset.icon = icon
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('viewBox', '0 0 24 24')
      svg.setAttribute('aria-hidden', 'true')
      svg.innerHTML = icons[icon]
      button.append(svg)
    }
    button.append(document.createElement('span'))
    row.append(button)
  })
  updateOptionRow(row, choices)
  return row
}

// Preserve the row and its buttons through admission and server echoes.
// A different set of actions still needs a new layout and click targets.
export function updateOptionRow(row: HTMLElement, choices: Choice[]) {
  const buttons = Array.from(row.children).filter((child): child is HTMLButtonElement => child instanceof HTMLButtonElement)
  if (buttons.length !== choices.length || choices.some(({ icon }, i) => buttons[i].dataset.icon !== icon)) return false
  choices.forEach(({ label, select, disabled, once, checked }, index) => {
    const button = buttons[index]
    button.disabled = !!disabled
    if (checked === undefined) button.removeAttribute('aria-pressed')
    else button.setAttribute('aria-pressed', String(checked))
    const text = button.querySelector('span')!
    if (text.textContent !== label) text.textContent = label
    button.onclick = () => {
      if (button.disabled || select() !== true || !once) return
      button.setAttribute('aria-pressed', 'true')
      buttons.forEach(option => { option.disabled = true })
    }
  })
  return true
}
