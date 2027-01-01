import { clock, groupLabel, lastTime, lastUser, receiptFor, replying, replyRhythm, startsGroup, timeOf, userTurn, type Playback } from './timeline'
import {labeledMessage} from '../../studio/context-display'
import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader } from '@/lib/auth-token'
import { readApiBlobResponse, readOwnerGuard } from '@/app/read-recovery'
import { inkMessage } from '@/features/studio/agent/ink-message'
import { emoji, renderInlineEmoji } from './emoji-panel.js'
import type { InkFileLink, InkAction, InkReply, InkSource, InkTurn } from '../../../../shared/contracts/ink-assistant'
import { cancelChoice, messageOptions, optionRow, quickReplyOptions, typedOption, updateOptionRow, type ProfileChoice } from './message-options'
import { historyWindow, type Ephemeral } from './history-window'
import { inkNavigation } from './ink-navigation'
import { avatarPreview } from './avatar-preview'
import type { messageActions } from './chat-actions.js'

type Actions = Pick<ReturnType<typeof messageActions>, 'record' | 'reference' | 'forget' | 'paint' | 'replyTarget'>
type Events = {
  activity?: boolean
  repaint?(): void
  retryOne?(id: string): Promise<void>
  act(value: InkAction): boolean | void
  workFile?(node: HTMLElement, link: InkFileLink): () => void
  navigate(to: string, sessionId?: string): void | boolean
  photo(img: HTMLImageElement, button: HTMLElement): void
  preview?(id: string): string | undefined
  watch?(node: HTMLElement): () => void
  end(): void
}
type Record = { node: HTMLElement; signature: string; dispose?(): void; picture?: { source: string; dispose(): void } }
type Painted = { turn: InkTurn; reactions: InkTurn['reactions']; reaction: InkReply['reaction'] }

// Old action cards can bundle the tool ledger and the actual approval
// terms into one field. Never filter an authored message or the action detail.
function cardTerms(text?: string, length?: number) {
  if (length !== undefined && text) return text.slice(Math.max(0, text.length - length))
  return text?.split('\n').filter(line =>
    !/^(?:[\p{Script=Han}]{1,24}(?: \d+)? · (?:已生效|等待确认|结果待核对|未完成|未获准|暂无有效确认|未核实|仅部分记录已核实|已新增|已更正|已开启|已关闭|无回执|已改期|已删除 \d+ 条)(?:（仅名字）.*)?)$/u.test(line.trim())).join('\n').trim()
}

function deliveryState(turn: InkTurn) {
  const { id, reply, pending } = turn
  if (pending || !userTurn(turn)) return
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
  show.ariaLabel = '正在加载图片'
  show.disabled = true
  const skeleton = document.createElement('span')
  skeleton.className = 'ink-picture-skeleton'
  if (!placeholder) show.append(skeleton)
  const img = document.createElement('img')
  if (placeholder) { show.disabled = true; show.append(placeholder) }
  img.alt = '插图'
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
    if (!show.firstElementChild) show.replaceChildren(skeleton)
    try {
      const { response, blob } = await readApiBlobResponse(buildApiUrl(path), {
        signal: controller.signal, headers: buildAuthHeader(), credentials: 'include', redirect: 'error',
      })
      if (!live()) return
      if (!response.ok && [401, 403, 404, 410].includes(response.status)) return unavailable()
      if (!response.ok || !blob || !/^image\/(?:jpeg|webp|png)$/i.test(blob.type.split(';', 1)[0].trim())) throw Error()
      url = URL.createObjectURL(blob)
      img.src = url
      if (img.decode) await img.decode()
      if (!live()) return
      show.replaceChildren(img)
      events.end()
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

function result(node: HTMLElement, { component: item, links, status }: InkReply, events: Events, disposers: Array<() => void>) {
  if (!item && !links?.length) return
  const link = inkNavigation(node, links?.filter(l => l?.kind !== 'workFile'), events.navigate)
  for (const file of links ?? []) if (file?.kind === 'workFile' && events.workFile) {
    disposers.push(events.workFile(node, file))
  }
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
      if (!status || events.activity) link({ kind: 'session', ...target, label: '查看「' + target.title + '」' })
      break
    }
    case 'session':
      link({ ...item, title: '' })
      break
    case 'passage':
      link({ ...item, kind: 'chapter', label: '打开《' + item.title + '》' })
      break
    case 'book':
      link({ ...item, kind: 'book', label: '查看《' + item.title + '》' })
      break
  }
}

// Reconcile individual bubbles, not the transcript. This keeps selections,
// touch targets, reaction popovers and image downloads intact during updates.
export function transcript(paper: HTMLElement, actions: Actions, events: Events) {
  const timeline = { phone: false, receipt: undefined as ReturnType<typeof receiptFor>, covers: new Set<string>(), selections: new Map<string, string>() }
  const rhythm = events.repaint && replyRhythm(events.repaint)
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
    render(turns: InkTurn[], ephemeral?: Ephemeral, profile?: ProfileChoice, composing?: string, paged = false, considering = false,
      playback?: Playback) {
      timeline.phone = !!paper.closest('[data-ink-phone]')
      const latest = profile?.latestUserTurnId === undefined ? lastUser(turns) : profile.latestUserTurnId
      timeline.receipt = receiptFor(turns, latest, timeline.phone, profile?.deliveredAt)
      const admitted = profile?.admitted
      if (admitted && timeline.receipt?.id === admitted && profile?.deliveredAt) {
        timeline.receipt = { id: admitted, label: '已送达', at: profile.deliveredAt }
      }
      // Legacy selections can have a separate applied receipt on another page.
      timeline.covers.clear()
      timeline.selections.clear()
      // Read across page boundaries. Typed answers keep their own bubble,
      // even when the author happens to quote the exact option by hand.
      let previous: InkTurn | undefined
      let visibleUser: InkTurn | undefined
      let lastInputWasButton = false
      for (const turn of turns) {
        if (timeline.phone && userTurn(turn)) {
          lastInputWasButton = !!turn.buttonReply
          if (!turn.buttonReply) visibleUser = turn
        }
        const { reply: { component }, message, replyTo } = turn
        if (message && !turn.image && !turn.attachmentNames?.length) {
          if (turn.buttonReply && replyTo?.side === 'ink') timeline.selections.set(replyTo.turnId, message)
          else if (previous?.reply.quickReplies && (!replyTo || replyTo.side === 'ink' && replyTo.turnId === previous.id)) {
            const choice = typedOption(previous.reply.quickReplies, message)
            if (choice) timeline.selections.set(previous.id, choice)
          }
        }
        previous = turn
        if ((component?.kind === 'applied' || component?.kind === 'picture' &&
            (component.applied || component.coverClosed)) && component.url) timeline.covers.add(component.url)
      }
      let waiting = considering || turns.some(turn => replying(turn) && turn.id !== composing && turn.id !== admitted &&
        !(typeof ephemeral === 'string' ? ephemeral === turn.id : ephemeral?.has(turn.id)))
      if (rhythm) {
        const phase = rhythm.update(turns, timeline.receipt, waiting, admitted, playback)
        waiting = phase.waiting
        if (!timeline.phone && phase.hideRead) timeline.receipt = undefined
        // Do not insert unseen bubbles into the DOM, the reaction registry or
        // the viewport observer. Keep the real row order and user controls.
        if (phase.queued.size) {
          const buffered = new Set<string>()
          turns = turns.map(turn => {
            const ack = phase.queued.has(turn.id + ':ack')
            const ink = phase.queued.has(turn.id + ':ink')
            if (ack || ink) buffered.add(turn.modelMessageOf ?? turn.resultOf ?? turn.id)
            // The primary offer is a result, extra offers quote the user.
            // Show their terms together with the introduction, never as
            // another typing step. An unrelated approval stays interactive.
            const source = turn.resultOf ?? (turn.replyTo?.side === 'user' ? turn.replyTo.turnId : turn.id)
            const card = turn.reply.component?.kind === 'action' && (ack || buffered.has(source))
            if (!ack && !ink && !card) return turn
            return { ...turn, ...(ack && { acknowledgement: undefined }), ...(ink || card ? { reply: { text: '' } } : {}) }
          })
        }
      }
      // The button drives typing, but cannot take the phone's receipt away
      // from the last visible user bubble. Never transfer its timestamps.
      if (lastInputWasButton) timeline.receipt = visibleUser && receiptFor([visibleUser], visibleUser.id, true)
      pages.render(turns, ephemeral, profile, paged)
      // Focus and activity views have their own transcript. Never leave an
      // old indicator behind when this surface is reattached.
      for (const child of paper.querySelectorAll(':scope > .waiting')) if (child !== dots) child.remove()
      if (waiting) {
        if (paper.lastElementChild !== dots) paper.append(dots)
      } else dots.remove()
      return waiting
    },
    dispose() { rhythm?.dispose(); dots.remove(); pages.dispose() },
  }
}

function renderPage(paper: HTMLElement, actions: Actions, events: Events,
  timeline: { phone: boolean; receipt?: ReturnType<typeof receiptFor>; covers: Set<string>; selections: Map<string, string> }) {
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
    const state = JSON.stringify([phone, receipt, now.toDateString(), now.getTimezoneOffset(), turns.map(turn => timeline.selections.get(turn.id) || provisional(turn.id) ||
      turn.reply.component?.kind === 'picture' && timeline.covers.has(turn.reply.component.url)), profile, paged, lastTime(prior), last, latest])
    // Polling, activity updates and saves normally leave every bubble intact.
    // Avoid parsing, serialising and visiting the entire DOM for one badge.
    if (controls === state && painted.length === turns.length && turns.every((turn, i) => {
      const old = painted[i].turn
      return old === turn || old.id === turn.id && old.at === turn.at && old.resentAt === turn.resentAt && old.ackAt === turn.ackAt && old.replyAt === turn.replyAt && old.message === turn.message &&
        old.acknowledgement === turn.acknowledgement && old.reply === turn.reply && old.image === turn.image &&
        old.pending === turn.pending && old.buttonReply === turn.buttonReply && old.resultOf === turn.resultOf && old.replyTo === turn.replyTo &&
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
    function placeOptions(key: string, owner: HTMLElement, signature: string, make: () => Record,
      update?: (row: HTMLElement) => boolean) {
      let current = rows.get(key)
      present.add(key)
      if (current && current.node.parentElement === owner && current.signature !== signature && update?.(current.node)) {
        current.signature = signature
        return
      }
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
      const { id } = turn
      const replyTo = turn.buttonReply ? undefined : turn.replyTo
      const raw = turn.reply
      const reply = raw.component && (raw.status || raw.statusText)
        ? { ...raw, text: raw.status ? cardTerms(raw.text, raw.cardTermsLength) ?? '' : raw.text,
          statusText: cardTerms(raw.statusText, raw.cardTermsLength) } : raw
      const status = deliveryState(turn)
      let quoted = false

      const message = (side: InkSource['side'], body?: string, part: InkReply = reply, suffix = '') => {
        const final = side === 'ink'
        const reply = part
        const coverState = reply.component?.kind === 'books'
        const welcome = final && reply.component?.kind === 'greeting' && reply.component.name
        const notice = final && (reply.status || coverState || !!welcome)
        const picture = final && reply.component?.kind === 'picture'
        const media = side === 'user' && (turn.image || turn.attachmentNames?.length || provisional(id) && events.preview?.(id))
        if (!body && final && reply.component?.kind === 'books') body = '请选择作品或输入完整书名。'
        if (!body && !media && !welcome && !(final && (reply.component?.kind === 'action' || reply.component?.kind === 'task' && reply.component.result || picture || coverState || reply.component?.kind === 'profileAvatar' || reply.links?.length))) return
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
        const key = id + ':' + side + suffix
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
        const signature = JSON.stringify([body || '', labels?.length ? labels : null, final && (reply.component?.kind === 'picture' ? reply.component.url : reply.component),
          final && reply.links, final && reply.plain, final && reply.quickReplies, notice, final && reply.sticker,
          turn.resultOf, files?.length ? files : null, replyTo])
        const node = place(key, signature, () => {
          const node = document.createElement('div')
          const cleanups: Array<() => void> = []
          // Consent still belongs to the server offer, never to quoted/copyable model text.
          const approval = notice && !welcome && !!reply.component &&
            (reply.component.kind === 'action' || coverState || !!messageOptions(id, reply.component, events, profile).length)
          node.className = welcome ? 'ink-welcome' : approval ? 'bubble ink ink-confirm' : notice ? 'ink-notice' : 'bubble ' + who
          if (notice) {
            node.setAttribute('role', welcome ? 'group' : 'status')
            if (!suffix) node.dataset.receiptKey = key
          }
          if (picture) node.classList.add('ink-media')
          if (suffix === ':caption') node.dataset.caption = ''
          node.dataset.turn = id
          if (events.watch) cleanups.push(events.watch(node))
          for (const name of files ?? []) {
            const label = document.createElement('div')
            label.className = 'ink-file-name'
            label.dir = 'auto'
            label.textContent = name
            node.append(label)
          }
          if (welcome) {
            // An interactive introduction, not a generated message or receipt.
            const heading = document.createElement('strong')
            heading.append(emoji('👋'), document.createTextNode(welcome))
            const prompt = document.createElement('div')
            prompt.textContent = '怎么称呼你？'
            node.setAttribute('aria-label', welcome + ' · ' + prompt.textContent)
            node.append(heading, prompt)
          } else if (body && final && reply.sticker) {
            node.classList.add('ink-sticker')
            const face = emoji(body)
            face.removeAttribute('aria-hidden')
            node.append(face)
          } else if (body && final && (notice || reply.plain || reply.component?.kind === 'profileAvatar')) {
            const text = document.createElement('div')
            text.className = 'content ink-verbatim'
            text.textContent = body
            node.append(text)
          } else if (body) {
            const content = labels?.length ? labeledMessage(document, body, labels) : inkMessage(document, body)
            renderInlineEmoji(content, Boolean(labels?.length))
            node.append(content)
          }
          if (final) result(node, reply, events, cleanups)
          return { node, signature, dispose() { if (!notice) actions.forget(key); for (const dispose of cleanups) dispose() } }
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
          node.setAttribute('aria-description', '发送失败')
          if (events.retryOne) node.append(retryButton(id, events.retryOne))
        } else if (!failed && node.classList.contains('send-failed')) {
          node.classList.remove('send-failed')
          node.removeAttribute('aria-description')
          node.querySelector('.retry-one')?.remove()
        }
        if (notice || failed || provisional(id)) {
          // A reply in progress belongs in the focused transcript straight
          // away, but cannot itself be reacted to until the server accepts it.
          if (topic) node.dataset.topic = topic
        } else if (!node.dataset.msg) actions.record(node, who, body || files?.join('、') || (reply.links?.length ? node.textContent || '链接' : '图片'), topic, { turnId: id, side }, clock(at))
        // Pending action cards are independent. The server removes each
        // component on consumption, and verifies its visible offer id.
        const actionCard = reply.component?.kind === 'action'
        const cover = reply.component?.kind === 'books' && !!profile?.coverQuestionId &&
          (profile.coverQuestionId === id || profile.coverQuestionId === turn.resultOf)
        if (!events.activity && final && reply.component && (picture || actionCard || cover || latest && turn === turns.at(-1))) {
          // Study, credit redemption, image bytes and an original cover
          // selection stay on their request. Other approvals use the visible card.
          const item = reply.component.kind === 'picture' && timeline.covers.has(reply.component.url)
            ? { ...reply.component, coverClosed: true as const } : reply.component
          const original = item.kind === 'craft' || item.kind === 'studio-limit' || item.kind === 'picture' ||
            item.kind === 'books' && !cover
          const owner = cover ? profile.coverQuestionId! : original ? turn.resultOf ?? id : id
          const choices = messageOptions(owner, item, events, profile)
          const optionKey = item.kind === 'picture' ? JSON.stringify([owner, item.applied, item.coverClosed, item.revokeGrant, profile?.sending])
            : item.kind === 'greeting' ? JSON.stringify(profile) ?? '' : cover ? signature + owner : signature
          if (choices.length) placeOptions(key + ':options', node, optionKey, () => {
            const buttons = optionRow(key, choices)
            const dispose = item.kind === 'profileAvatar'
              ? avatarPreview(node, buttons, item.url, id, at.getTime(), events.end) : undefined
            return { node: buttons, signature: optionKey, dispose }
          }, picture ? row => updateOptionRow(row, choices) : undefined)
        }
        if (!events.activity && final && reply.quickReplies?.length && !reply.component) {
          // Older questions stay visible as inactive choices. Once a real
          // outgoing reply is accepted, the ordinary retry flow owns it.
          const live = latest && turn === turns.at(-1) && !turn.pending && !provisional(id)
          const selected = timeline.selections.get(id)
          const optionKey = JSON.stringify([live, selected])
          const choices = () => quickReplyOptions(id, reply.quickReplies!, events, live, selected)
          placeOptions(key + ':quickReplies', node, optionKey, () => ({
            node: optionRow(key, choices()), signature: optionKey,
          }), row => updateOptionRow(row, choices()))
        }
        node.classList.toggle('same', who === last)
        last = notice ? '' : who
        const tag = turn.reactions?.[side]
        if (!notice && !suffix) actions.paint(key, tag?.emoji, side === 'user' ? reply.reaction : undefined)
      }
      if (!turn.buttonReply) message('user', turn.message)
      else if (status && events.retryOne) {
        // A failed choice still retries its original id, without replaying the text.
        place(id + ':retry', id, () => ({ node: retryButton(id, events.retryOne!), signature: id }))
      }
      if (!turn.buttonReply && receipt?.id === id && !provisional(id) && !status) {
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
        // The outgoing bubble already owns the failure icon and retry action.
        last = ''
      } else if (reply.component?.kind === 'task' && reply.status && !events.activity) {
        // Activity owns task state. Only actual delivered material belongs here.
        const detail = reply.component.result
        if (detail?.summary || detail?.covers?.length || detail?.sources?.length) {
          message('ink', '', { text: '', status: true, component: reply.component })
        }
      } else if (reply.component?.kind === 'applied') {
        // The application receipt is for sync, never a second message.
        if (!reply.status && reply.text.trim()) {
          const { novelId, title } = reply.component
          message('ink', reply.text, { text: reply.text, component: { kind: 'book', novelId, title } })
        }
      } else if (reply.component?.kind === 'action') {
        // Keep the author-visible terms outside any model-authored bubble.
        // Only the latter is a target for reactions, quotes and copying.
        const speech = !reply.status && reply.text.trim()
        if (speech) message('ink', reply.text, { ...reply, component: undefined })
        const terms = [reply.status && reply.text, reply.statusText].filter(Boolean).join('\n')
        message('ink', terms, { text: terms, status: true, component: reply.component,
          links: speech ? undefined : reply.links }, speech ? ':status' : '')
      } else if (reply.component?.kind === 'picture') {
        // Older rows bundled a caption and media under a single source.
        // Keep that source on the image and never split authored paragraphs.
        if (!reply.status && reply.text.trim() && reply.text !== '图片已生成。') {
          message('ink', reply.text, { text: reply.text, plain: reply.plain }, ':caption')
        }
        message('ink', '', { ...reply, status: undefined })
      } else if (!reply.component && (reply.status || reply.statusText)) {
        // Program receipts never own a chat line, timestamp or quote. Keep
        // a non-text viewport anchor for ordered inbox acknowledgement.
        if (!reply.status && reply.text.trim()) message('ink', reply.text)
        else if (events.watch && reply.text) place(id + ':receipt-anchor', id, () => {
          const node = document.createElement('span')
          node.dataset.receiptKey = id + ':ink'
          node.setAttribute('aria-hidden', 'true')
          node.style.cssText = 'flex:none;width:1px;height:1px;margin-bottom:-1px'
          return { node, signature: id, dispose: events.watch!(node) }
        })
      } else if (reply.statusText && !reply.status && reply.text.trim() &&
          reply.component && !messageOptions(id, reply.component, events, profile).length) {
        message('ink', reply.text)
      } else if (reply.statusText && !reply.status && reply.text.trim()) {
        message('ink', reply.text, { ...reply, component: undefined })
        message('ink', reply.statusText, { text: reply.statusText, status: true, component: reply.component }, ':status')
      } else if (reply.statusText) {
        message('ink', reply.statusText, { ...reply, status: true })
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
