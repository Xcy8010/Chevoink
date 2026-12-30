import { clock, groupLabel, lastTime, lastUser, receiptFor, startsGroup, userTurn, timeOf, hasVisibleAnswer } from './timeline'
import {labeledMessage} from '../../studio/context-display'
import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader } from '@/lib/auth-token'
import { readApiBlobResponse, readOwnerGuard } from '@/app/read-recovery'
import { inkMessage } from '@/features/studio/agent/ink-message'
import { renderInlineEmoji } from './emoji-panel.js'
import type { InkAction, InkReply, InkSource, InkTurn } from '../../../../shared/contracts/ink-assistant'
import { cancelChoice, messageOptions, optionRow, quickReplyOptions, type ProfileChoice } from './message-options'
import { historyWindow, type Ephemeral } from './history-window'
import { inkNavigation } from './ink-navigation'
import { avatarPreview } from './avatar-preview'
import type { messageActions } from './chat-actions.js'

type Actions = Pick<ReturnType<typeof messageActions>, 'record' | 'reference' | 'forget' | 'paint' | 'replyTarget'>
type Events = {
  activity?: boolean
  retryOne?(id: string): Promise<void>
  act(value: InkAction): boolean | void
  navigate(to: string, sessionId?: string): void
  photo(img: HTMLImageElement, button: HTMLElement): void
  preview?(id: string): string | undefined
  watch?(node: HTMLElement): () => void
  end(): void
}
type Record = { node: HTMLElement; signature: string; dispose?(): void; picture?: { source: string; dispose(): void } }
type Painted = { turn: InkTurn; reactions: InkTurn['reactions']; reaction: InkReply['reaction'] }

function deliveryState({ id, reply, pending, message }: InkTurn) {
  if (pending || !message) return
  const card = reply.component
  return reply.delivery ?? (card?.kind === 'recheck' && (!card.request || card.request === id) ? 'unanswered' : undefined)
}

function retryButton(id: string, retry: NonNullable<Events['retryOne']>) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'retry-one'
  button.title = '重试'
  button.setAttribute('aria-label', '重试')
  button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 4v6h6M3 10a9 9 0 1 1 2 8"/></svg>'
  button.onclick = async () => {
    if (button.disabled) return
    button.disabled = true
    try { await retry(id) } finally { button.disabled = false }
  }
  return button
}

function imageButton(path: string, node: HTMLElement, events: Events, disposers: Array<() => void>, placeholder?: HTMLImageElement) {
  if (!/^\/api\/(?:ink-assistant\/(?:pictures|covers|uploads)|cover-assets|image-assets)\/[\w-]+$/u.test(path)) return
  const show = document.createElement('button')
  show.type = 'button'
  show.className = 'picture'
  show.ariaLabel = '查看大图'
  const img = document.createElement('img')
  if (placeholder) { show.disabled = true; show.append(placeholder) }
  img.alt = '插图'
  img.onload = events.end
  const controller = new AbortController()
  const currentOwner = readOwnerGuard()
  let url = ''
  let loading = false
  let terminal = false
  let retryHint: HTMLSpanElement | undefined
  const revoke = () => { if (url) URL.revokeObjectURL(url); url = '' }
  const unavailable = () => {
    terminal = true
    revoke()
    show.disabled = true
    show.onclick = null
    show.style.removeProperty('flex-direction')
    show.textContent = '图片暂时不可用'
    show.ariaLabel = show.textContent
    events.end()
  }
  const live = () => {
    if (controller.signal.aborted) return false
    if (currentOwner()) return true
    unavailable()
    return false
  }
  const load = async () => {
    if (loading || terminal || !live()) return
    loading = true
    show.disabled = true
    show.ariaLabel = '正在加载图片'
    retryHint?.remove()
    retryHint = undefined
    show.style.removeProperty('flex-direction')
    if (!show.firstElementChild) show.textContent = '正在加载图片…'
    try {
      const { response, blob } = await readApiBlobResponse(buildApiUrl(path), {
        signal: controller.signal, headers: buildAuthHeader(), credentials: 'include', redirect: 'error',
      })
      if (!live()) return
      if (!response.ok && [401, 403, 404, 410].includes(response.status)) return unavailable()
      if (!response.ok || !blob || !/^image\/(?:jpeg|webp|png)$/i.test(blob.type.split(';', 1)[0].trim())) throw Error()
      url = URL.createObjectURL(blob)
      img.src = url
      if (placeholder && img.decode) await img.decode()
      if (!live()) return
      show.replaceChildren(img)
      show.ariaLabel = '查看大图'
      show.onclick = () => { if (live()) events.photo(img, show) }
    } catch {
      if (!live()) return
      revoke()
      const hint = '图片暂时没加载出来，点此重试'
      if (placeholder && show.contains(placeholder)) {
        retryHint = document.createElement('span')
        retryHint.textContent = hint
        show.style.flexDirection = 'column'
        show.append(retryHint)
      } else show.textContent = hint
      show.ariaLabel = hint
      show.onclick = load
      events.end()
    } finally {
      loading = false
      if (!terminal && !controller.signal.aborted) show.disabled = false
    }
  }
  node.append(show)
  const observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) { observer.disconnect(); void load() }
  }, { rootMargin: '400px' })
  observer.observe(show)
  disposers.push(() => {
    controller.abort()
    observer.disconnect()
    if (url) URL.revokeObjectURL(url)
  })
  return show
}

// Keep raw draft bytes in the session outbox. Never interpret a server
// image URL as a local preview. Upgrade the image inside the same bubble.
function userPicture(row: Record, id: string, path: string | undefined, provisional: boolean, events: Events) {
  const preview = !path && provisional ? events.preview?.(id) : undefined
  const source = path || (preview?.startsWith('data:image/webp;base64,') ? 'preview' : undefined)
  if (row.picture?.source === source || provisional && !path && row.picture?.source === 'preview') return
  const placeholder = row.picture?.source === 'preview' ? row.node.querySelector<HTMLImageElement>('.picture img') : undefined
  row.picture?.dispose()
  row.picture = undefined
  if (!source) return
  const cleanup: Array<() => void> = []
  let show: HTMLElement | undefined
  if (path) show = imageButton(path, row.node, events, cleanup, placeholder ?? undefined)
  else if (preview) {
    show = document.createElement('span')
    show.className = 'picture'
    const img = document.createElement('img')
    img.alt = '已选图片'
    img.onload = events.end
    img.src = preview
    show.append(img)
  }
  if (!show) return
  const element = show
  row.node.prepend(element)
  row.picture = { source, dispose() { element.remove(); for (const dispose of cleanup) dispose() } }
}

function result(node: HTMLElement, { component: item, links }: InkReply, events: Events, disposers: Array<() => void>) {
  if (!item && !links?.length) return
  const link = inkNavigation(node, links, events.navigate)
  if (!item) return
  switch (item.kind) {
    case 'action': {
      const detail = document.createElement('div')
      detail.className = 'ink-verbatim'
      detail.textContent = item.detail
      node.append(detail)
      break
    }
    case 'picture':
      imageButton(item.url, node, events, disposers)
      break
    case 'target': {
      const choices = document.createElement('div')
      choices.textContent = item.options.map((t, index) =>
        (index + 1) + '. 《' + t.novelTitle + '》「' + t.title + '」').join('\n')
      node.append(choices)
      break
    }
    case 'studio-limit':
      if (item.resetsAt) {
        const time = document.createElement('div')
        time.textContent = '下次恢复时间为' + groupLabel(new Date(item.resetsAt), false, new Date()) + '。'
        node.append(time)
      }
      if (!item.next.includes('confirm-card') && item.next.includes('usage')) link({ kind: 'settings', page: 'usage', label: '用量设置' })
      break
    case 'task': {
      const target = item.target
      const detail = item.result
      if (detail?.summary) node.append(inkMessage(document, detail.summary))
      for (const image of detail?.covers ?? []) imageButton(image, node, events, disposers)
      for (const ref of detail?.sources ?? []) {
        let url
        try { url = new URL(ref.url) } catch { continue }
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue
        const out = document.createElement('a')
        out.className = 'jump'
        out.textContent = ref.title || url.hostname
        out.href = url.href
        out.target = '_blank'
        out.rel = 'noopener noreferrer'
        node.append(out)
      }
      link({ kind: 'session', ...target, label: '查看「' + target.title + '」' })
      break
    }
    case 'session':
      link({ ...item, title: '' })
      break
    case 'passage':
      link({ ...item, kind: 'chapter', label: '打开《' + item.title + '》' })
      break
    case 'book':
    case 'applied':
      link({ ...item, kind: 'book', label: '查看《' + item.title + '》' })
      break
  }
}

// Reconcile individual bubbles, not the transcript. This keeps selections,
// touch targets, reaction popovers and image downloads intact during updates.
export function transcript(paper: HTMLElement, actions: Actions, events: Events) {
  const timeline: { phone: boolean; receipt?: ReturnType<typeof receiptFor> } = { phone: false }
  const pages = historyWindow(paper, actions.replyTarget, node => renderPage(node, actions, events, timeline))
  // One live status at the tail, independent of which (possibly virtualized)
  // turn is unfinished. New messages insert before it without restarting it.
  const dots = document.createElement('div')
  dots.className = 'bubble ink waiting'
  dots.dataset.line = 'status:waiting'
  dots.setAttribute('aria-label', '正在回复')
  dots.append(document.createElement('i'), document.createElement('i'), document.createElement('i'))
  return {
    ...pages,
    render(turns: InkTurn[], ephemeral?: Ephemeral, profile?: ProfileChoice, composing?: string, paged = false, considering = false) {
      timeline.phone = !!paper.closest('[data-ink-phone]')
      const latest = profile?.latestUserTurnId === undefined ? lastUser(turns) : profile.latestUserTurnId
      timeline.receipt = events.activity ? undefined : receiptFor(turns, latest, timeline.phone, profile?.deliveredAt)
      pages.render(turns, ephemeral, profile, paged)
      const provisional = typeof ephemeral === 'string' ? ephemeral === latest : !!latest && ephemeral?.has(latest)
      const read = !provisional && receiptFor(turns, latest, false, profile?.deliveredAt)?.label === '已读'
      const waiting = considering || turns.some(turn => turn.pending && turn.id !== composing &&
        (events.activity || turn.drawing || !userTurn(turn) || !hasVisibleAnswer(turns, turn) &&
          (turn.activity && turn.activity.kind !== 'thinking' || turn.id === latest && read)))
      if (waiting) {
        if (paper.lastElementChild !== dots) paper.append(dots)
      } else dots.remove()
      return waiting
    },
    dispose() { dots.remove(); pages.dispose() },
  }
}

function renderPage(paper: HTMLElement, actions: Actions, events: Events,
  timeline: { phone: boolean; receipt?: ReturnType<typeof receiptFor> }) {
  const rows = new Map<string, Record>()
  function remove(key: string, row: Record) {
    row.picture?.dispose()
    row.dispose?.()
    if (row.node.classList.contains('message-options')) row.node.parentElement?.classList.remove('has-options')
    row.node.remove()
    rows.delete(key)
  }
  let painted: Painted[] = []
  let controls = ''
  function render(turns: InkTurn[], ephemeral?: Ephemeral, profile?: ProfileChoice, paged = false,
    prior?: InkTurn, latest = false) {
    let last = !prior || deliveryState(prior) ? '' : (prior.reply.text ||
      prior.reply.component?.kind === 'action' || prior.reply.component?.kind === 'picture' || prior.reply.component?.kind === 'profileAvatar' || prior.acknowledgement) ? 'ink' : 'user'
    const provisional = (id: string) => typeof ephemeral === 'string' ? ephemeral === id : ephemeral?.has(id)
    const now = new Date()
    const { receipt, phone } = timeline
    const state = JSON.stringify([phone, receipt, now.toDateString(), now.getTimezoneOffset(), turns.map(turn => provisional(turn.id)), profile, paged, lastTime(prior), last, latest])
    // Polling, activity updates and saves normally leave every bubble intact.
    // Avoid parsing, serialising and visiting the entire DOM for one badge.
    if (controls === state && painted.length === turns.length && turns.every((turn, i) => {
      const old = painted[i].turn
      return old === turn || old.id === turn.id && old.at === turn.at && old.resentAt === turn.resentAt && old.ackAt === turn.ackAt && old.replyAt === turn.replyAt && old.message === turn.message &&
        old.acknowledgement === turn.acknowledgement && old.reply === turn.reply && old.image === turn.image &&
        old.pending === turn.pending && old.resultOf === turn.resultOf && old.replyTo === turn.replyTo &&
        old.attachmentNames === turn.attachmentNames && old.contextLabels === turn.contextLabels
    })) {
      turns.forEach((turn, i) => {
        const old = painted[i]
        if (turn.reactions === old.reactions && turn.reply.reaction === old.reaction) return
        for (const side of ['user', 'ack', 'ink'] as const) {
          const key = turn.id + ':' + side
          if (rows.has(key)) actions.paint(key, turn.reactions?.[side]?.emoji, side === 'user' ? turn.reply.reaction : undefined)
        }
        painted[i] = { turn, reactions: turn.reactions, reaction: turn.reply.reaction }
      })
      return
    }
    if (painted.length) {
      const retained = new Set(turns.map(turn => turn.id))
      for (const [key, row] of rows) if (!retained.has(key.split(':', 1)[0])) remove(key, row)
    }
    controls = state
    painted = turns.map(turn => ({ turn, reactions: turn.reactions, reaction: turn.reply.reaction }))
    const present = new Set<string>()
    let previous = prior ? new Date(lastTime(prior)!) : undefined
    let cursor = paper.firstElementChild
    const batch = document.createDocumentFragment()
    function flush() {
      if (batch.firstChild) paper.insertBefore(batch, cursor)
    }
    function place(key: string, signature: string, make: () => Record) {
      let current = rows.get(key)
      present.add(key)
      if (current && current.signature !== signature) {
        if (cursor === current.node) cursor = current.node.nextElementSibling
        remove(key, current)
        current = undefined
      }
      if (!current) {
        current = make()
        current.node.dataset.line = key
        rows.set(key, current)
        batch.append(current.node)
        return current.node
      }
      flush()
      // Prepending a page can retire the first page's date separator. Skip it
      // until cleanup so none of the already visible rows have to be moved.
      if (cursor?.matches('.time') && cursor.nextElementSibling === current.node) cursor = current.node
      if (cursor !== current.node) paper.insertBefore(current.node, cursor)
      cursor = current.node.nextElementSibling
      return current.node
    }
    // Controls have their own stable identity, but belong to their message.
    // Never move an inner row through the outer transcript cursor.
    function placeOptions(key: string, owner: HTMLElement, signature: string, make: () => Record) {
      let current = rows.get(key)
      present.add(key)
      if (current && (current.signature !== signature || current.node.parentElement !== owner)) {
        remove(key, current)
        current = undefined
      }
      if (!current) {
        current = make()
        current.node.dataset.line = key
        rows.set(key, current)
        owner.append(current.node)
        owner.classList.add('has-options')
      }
    }
    for (const turn of turns) {
      const { id, reply, replyTo } = turn
      const status = deliveryState(turn)
      let quoted = false

      const message = (side: InkSource['side'], body?: string) => {
        const final = side === 'ink'
        const media = side === 'user' && (turn.image || turn.attachmentNames?.length || provisional(id) && events.preview?.(id))
        if (!body && !media && !(final && (reply.component?.kind === 'action' || reply.component?.kind === 'picture' || reply.component?.kind === 'profileAvatar' || reply.links?.length))) return
        const instant = timeOf(turn, side)
        const at = new Date(instant)
        if (!provisional(id) && startsGroup(previous, at)) {
          const label = groupLabel(at, phone, now)
          const signature = instant + label
          const time = place(id + ':' + side + ':time', signature, () => {
            const node = document.createElement('time')
            node.className = 'time'
            node.dateTime = instant
            node.textContent = label
            return { node, signature }
          })
          time.classList.toggle('history-date', !previous && paged)
          last = ''
        }
        if (!provisional(id) && Number.isFinite(at.getTime())) previous = at
        const who = side === 'user' ? 'user' : 'ink'
        const key = id + ':' + side
        const topic = replyTo && replyTo.turnId + ':' + replyTo.side
        // A quoted user request is one message, even if its turn later has
        // an acknowledgement and final reply. Assistant-only deliveries
        // likewise have one reference, before their first visible bubble.
        if (topic && !quoted) {
          quoted = true
          place(key + ':quote', topic, () => ({ ...actions.reference(who, topic), signature: topic }))
        }
        const files = side === 'user' ? turn.attachmentNames : undefined
        const labels = side === 'user' ? turn.contextLabels : undefined
        // A server echo can normalize omitted lists to []. Keep the same
        // DOM node and animation while the visible message is unchanged.
        const signature = JSON.stringify([body || '', labels?.length ? labels : null, final && reply.component,
          final && reply.links, final && reply.plain, final && reply.quickReplies, turn.resultOf, files?.length ? files : null, replyTo])
        const node = place(key, signature, () => {
          const node = document.createElement('div')
          const cleanups: Array<() => void> = []
          node.className = 'bubble ' + who
          node.dataset.turn = id
          if (events.watch) cleanups.push(events.watch(node))
          for (const name of files ?? []) {
            const label = document.createElement('div')
            label.className = 'ink-file-name'
            label.dir = 'auto'
            label.textContent = name
            node.append(label)
          }
          if (body && final && (reply.plain || reply.component?.kind === 'profileAvatar')) {
            const text = document.createElement('div')
            text.className = 'content ink-verbatim'
            text.textContent = body
            node.append(text)
          } else if (body) {
            const content = labels?.length ? labeledMessage(document, body, labels) : inkMessage(document, body)
            if (who === 'ink' && !labels?.length) renderInlineEmoji(content)
            node.append(content)
          }
          if (final) result(node, reply, events, cleanups)
          return { node, signature, dispose() { actions.forget(key); for (const dispose of cleanups) dispose() } }
        })
        if (!provisional(id) && clock(at)) node.dataset.group = groupLabel(at, phone, now)
        else delete node.dataset.group
        if (clock(at) && !provisional(id)) node.title = clock(at)
        else node.removeAttribute('title')
        if (side === 'user') userPicture(rows.get(key)!, id, turn.image, !!provisional(id), events)
        const failed = side === 'user' && !!status
        if (failed && !node.classList.contains('send-failed')) {
          // An early acknowledgement may already have mounted reaction tools.
          if (node.dataset.msg) {
            actions.forget(key)
            delete node.dataset.msg
            node.removeAttribute('tabindex')
            node.classList.remove('rx-marked')
            node.querySelectorAll(':scope > :is(.rx-tools,.rx-badges,.rx-exit)').forEach(item => item.remove())
          }
          node.classList.add('send-failed')
          if (events.retryOne) node.append(retryButton(id, events.retryOne))
        } else if (!failed && node.classList.contains('send-failed')) {
          node.classList.remove('send-failed')
          node.querySelector('.retry-one')?.remove()
        }
        if (failed || provisional(id)) {
          // A reply in progress belongs in the focused transcript straight
          // away, but cannot itself be reacted to until the server accepts it.
          if (topic) node.dataset.topic = topic
        } else if (!node.dataset.msg) actions.record(node, who, body || files?.join('、') || (reply.links?.length ? node.textContent || '链接' : '图片'), topic, { turnId: id, side }, clock(at))
        // Pending action cards are independent. The server removes each
        // component on consumption, and verifies its visible offer id.
        const actionCard = reply.component?.kind === 'action'
        const cover = reply.component?.kind === 'books' && profile?.coverQuestionId === id
        if (!events.activity && final && reply.component && (actionCard || cover || latest && turn === turns.at(-1))) {
          // Study, credit redemption, image bytes and an original cover
          // selection stay on their request. Other approvals use the visible card.
          const item = reply.component
          const original = item.kind === 'craft' || item.kind === 'studio-limit' || item.kind === 'picture' ||
            item.kind === 'books' && !cover
          const choices = messageOptions(original ? turn.resultOf ?? id : id, item, events, profile)
          const optionKey = reply.component.kind === 'greeting' ? JSON.stringify(profile) ?? '' : cover ? signature + id : signature
          if (choices.length) placeOptions(key + ':options', node, optionKey, () => {
            const buttons = optionRow(key, choices)
            const dispose = item.kind === 'profileAvatar'
              ? avatarPreview(node, buttons, item.url, id, at.getTime(), events.end) : undefined
            return { node: buttons, signature: optionKey, dispose }
          })
        }
        if (!events.activity && final && reply.quickReplies?.length && !reply.component) {
          // Older questions stay visible as inactive choices. Once a real
          // outgoing reply is accepted, the ordinary retry flow owns it.
          const live = latest && turn === turns.at(-1) && !turn.pending && !provisional(id)
          const optionKey = signature + ':' + live
          placeOptions(key + ':quickReplies', node, optionKey, () => ({
            node: optionRow(key, quickReplyOptions(id, reply.quickReplies!, events, live)),
            signature: optionKey,
          }))
        }
        node.classList.toggle('same', who === last)
        last = who
        const tag = turn.reactions?.[side]
        actions.paint(key, tag?.emoji, side === 'user' ? reply.reaction : undefined)
      }
      message('user', turn.message)
      if (receipt?.id === id && !provisional(id) && !status) {
        const signature = receipt.label + receipt.at + phone
        place(id + ':receipt', signature, () => {
          const node = document.createElement('time')
          node.className = 'ink-receipt'
          node.dataset.read = id + ':user'
          node.dateTime = receipt.at
          node.textContent = receipt.label + (phone ? '' : ' ' + clock(new Date(receipt.at)))
          return { node, signature }
        })
      }
      message('ack', turn.acknowledgement)
      if (turn.pending) {
        const waiting = profile?.pendingReplacement
        if (!events.activity && waiting?.turnId === id && !provisional(id) && (turn.acknowledgement || turn.message)) {
          const key = id + (turn.acknowledgement ? ':ack' : ':user')
          const owner = rows.get(key)?.node
          if (owner) placeOptions(key + ':options', owner, waiting.offerId, () => ({
            node: optionRow(key, [cancelChoice(waiting.offerId, events, '取消改画')]), signature: waiting.offerId,
          }))
        }
        continue
      }
      if (status) {
        place(id + ':delivery', status, () => {
          const node = document.createElement('small')
          node.className = 'delivery failed'
          if (replyTo) node.dataset.topic = replyTo.turnId + ':' + replyTo.side
          node.setAttribute('role', 'status')
          node.textContent = '发送失败'
          return { node, signature: status }
        })
        last = ''
      } else message('ink', reply.text)
    }
    flush()
    for (const [key, row] of rows) if (!present.has(key)) remove(key, row)
  }
  function find(id: string, side: InkSource['side'] = 'user') {
    return (rows.get(id + ':' + side) ?? rows.get(id + ':user') ?? rows.get(id + ':ack') ?? rows.get(id + ':ink'))?.node
  }
  return { render, find, line: (key: string) => rows.get(key)?.node, dispose() { for (const [key, row] of rows) remove(key, row) } }
}
