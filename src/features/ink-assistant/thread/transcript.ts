import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader } from '@/lib/auth-token'
import { inkMessage } from '@/features/studio/agent/ink-message'
import type { InkAction, InkReply, InkSource, InkTurn } from '../../../../shared/contracts/ink-assistant'
import { messageOptions, optionRow, type ProfileChoice } from './message-options'
import { historyWindow, type Ephemeral } from './history-window'
import { inkNavigation } from './ink-navigation'
import { avatarPreview } from './avatar-preview'
import type { messageActions } from './chat-actions.js'

type Events = {
  retryOne?(id: string): Promise<void>
  act(value: InkAction): void
  navigate(to: string, sessionId?: string): void
  photo(img: HTMLImageElement, button: HTMLElement): void
  watch?(node: HTMLElement): () => void
  end(): void
}
type Record = { node: HTMLElement; signature: string; dispose?(): void }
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

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const day = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })
function stamp(date: Date) {
  const today = new Date()
  return (date.toDateString() === today.toDateString() ? '今天 ' : day.format(date) + ' ') + clock.format(date)
}

function imageButton(path: string, node: HTMLElement, events: Events, disposers: Array<() => void>) {
  if (!/^\/api\/(?:ink-assistant\/(?:pictures|covers|uploads)|cover-assets|image-assets)\/[\w-]+$/u.test(path)) return
  const show = document.createElement('button')
  show.type = 'button'
  show.className = 'picture'
  show.ariaLabel = '查看大图'
  const img = document.createElement('img')
  img.alt = '插图'
  img.onload = events.end
  const controller = new AbortController()
  let url = ''
  const load = async () => {
    show.disabled = true
    show.textContent = '正在加载图片…'
    try {
      const response = await fetch(buildApiUrl(path), {
        signal: controller.signal, headers: buildAuthHeader(), credentials: 'include', redirect: 'error',
      })
      if (!response.ok) throw Error()
      const blob = await response.blob()
      if (controller.signal.aborted) return
      if (!/^image\/(?:jpeg|webp|png)$/i.test(blob.type.split(';', 1)[0].trim())) throw Error()
      url = URL.createObjectURL(blob)
      img.src = url
      show.replaceChildren(img)
      show.onclick = () => events.photo(img, show)
    } catch {
      if (controller.signal.aborted) return
      show.textContent = '图片没加载出来，点此重试'
      show.onclick = load
    } finally {
      show.disabled = false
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
}

function result(node: HTMLElement, { component: item, links }: InkReply, events: Events, disposers: Array<() => void>) {
  if (!item && !links?.length) return
  const link = inkNavigation(node, links, events.navigate)
  if (!item) return
  switch (item.kind) {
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
        time.textContent = '下次恢复时间为' + stamp(new Date(item.resetsAt)) + '。'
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
export function transcript(paper: HTMLElement, actions: ReturnType<typeof messageActions>, events: Events) {
  const pages = historyWindow(paper, actions.replyTarget, node => renderPage(node, actions, events))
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
      pages.render(turns, ephemeral, profile, paged)
      if (considering || turns.some(turn => turn.pending && turn.id !== composing)) {
        if (paper.lastElementChild !== dots) paper.append(dots)
      } else dots.remove()
    },
    dispose() { dots.remove(); pages.dispose() },
  }
}

function renderPage(paper: HTMLElement, actions: ReturnType<typeof messageActions>, events: Events) {
  const rows = new Map<string, Record>()
  function remove(key: string, row: Record) {
    row.dispose?.()
    row.node.remove()
    rows.delete(key)
  }
  let painted: Painted[] = []
  let controls = ''
  function render(turns: InkTurn[], ephemeral?: Ephemeral, profile?: ProfileChoice, paged = false,
    prior?: InkTurn, latest = false) {
    let last = !prior || deliveryState(prior) ? '' : (prior.reply.text ||
      prior.reply.component?.kind === 'picture' || prior.reply.component?.kind === 'profileAvatar' || prior.acknowledgement) ? 'ink' : 'user'
    const provisional = (id: string) => typeof ephemeral === 'string' ? ephemeral === id : ephemeral?.has(id)
    const state = JSON.stringify([turns.map(turn => provisional(turn.id)), profile, paged, prior?.at, last, latest])
    // Polling, activity updates and saves normally leave every bubble intact.
    // Avoid parsing, serialising and visiting the entire DOM for one badge.
    if (controls === state && painted.length === turns.length && turns.every((turn, i) => {
      const old = painted[i].turn
      return old === turn || old.id === turn.id && old.at === turn.at && old.message === turn.message &&
        old.acknowledgement === turn.acknowledgement && old.reply === turn.reply && old.image === turn.image &&
        old.pending === turn.pending && old.resultOf === turn.resultOf && old.replyTo === turn.replyTo &&
        old.attachmentNames === turn.attachmentNames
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
    let previous = prior ? Date.parse(prior.at) : 0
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
    for (const turn of turns) {
      const { id, reply, replyTo } = turn
      const status = deliveryState(turn)
      const at = new Date(turn.at)
      const message = (side: InkSource['side'], body?: string) => {
        const final = side === 'ink'
        if (!body && !(final && (reply.component?.kind === 'picture' || reply.component?.kind === 'profileAvatar' || reply.links?.length))) return
        if (previous ? at.getTime() - previous > 300_000 : paged) {
          const time = place(id + ':time', turn.at, () => {
            const node = document.createElement('time')
            node.className = 'time'
            node.dateTime = turn.at
            node.textContent = !previous ? (at.getMonth() + 1) + '月' + at.getDate() + '日 ' + clock.format(at) : stamp(at)
            return { node, signature: turn.at }
          })
          time.classList.toggle('history-date', !previous && paged)
          last = ''
        }
        previous = at.getTime()
        const who = side === 'user' ? 'user' : 'ink'
        const key = id + ':' + side
        const files = side === 'user' ? turn.attachmentNames : undefined
        const signature = JSON.stringify([body, final && reply.component, final && reply.links, final && reply.plain, turn.resultOf, turn.image, files, replyTo])
        const node = place(key, signature, () => {
          const node = document.createElement('div')
          const cleanups: Array<() => void> = []
          node.className = 'bubble ' + who
          node.dataset.turn = id
          if (events.watch) cleanups.push(events.watch(node))
          if (side === 'user' && turn.image) imageButton(turn.image, node, events, cleanups)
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
          } else if (body) node.append(inkMessage(document, body))
          if (final) result(node, reply, events, cleanups)
          return { node, signature, dispose() { actions.forget(key); for (const dispose of cleanups) dispose() } }
        })
        const topic = replyTo && replyTo.turnId + ':' + replyTo.side
        const failed = side === 'user' && !!status
        if (failed && !node.classList.contains('send-failed')) {
          // An early acknowledgement may already have mounted reaction tools.
          if (node.dataset.msg) {
            actions.forget(key)
            delete node.dataset.msg
            node.removeAttribute('tabindex')
            node.classList.remove('rx-marked')
            node.querySelectorAll(':scope > :is(.rx-tools,.rx-badges,.rx-quote,.rx-exit)').forEach(item => item.remove())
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
        } else if (!node.dataset.msg) actions.record(node, who, body || (reply.links?.length ? node.textContent || '链接' : '图片'), topic, { turnId: id, side }, clock.format(at))
        // The transcript retains the conversation, not a backlog of buttons.
        // Only the latest unanswered question offers actions.
        if (latest && final && reply.component && turn === turns.at(-1)) {
          const choices = messageOptions(turn.resultOf ?? id, reply.component, events, profile)
          const optionKey = reply.component.kind === 'greeting' ? JSON.stringify(profile) ?? '' : signature
          const item = reply.component
          if (choices.length) place(key + ':options', optionKey, () => {
            const buttons = optionRow(key, choices)
            const dispose = item.kind === 'profileAvatar'
              ? avatarPreview(node, buttons, item.url, turn.resultOf ?? id, at.getTime(), events.end) : undefined
            return { node: buttons, signature: optionKey, dispose }
          })
        }
        node.classList.toggle('same', who === last)
        last = who
        const tag = turn.reactions?.[side]
        actions.paint(key, tag?.emoji, side === 'user' ? reply.reaction : undefined)
      }
      message('user', turn.message)
      message('ack', turn.acknowledgement)
      if (turn.pending) continue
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
