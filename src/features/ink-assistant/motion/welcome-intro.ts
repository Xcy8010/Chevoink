import type { InkTurn } from '../../../../shared/contracts/ink-assistant'
import { isPhoneViewport } from '@/lib/handheld'
import { transcript } from '../thread/transcript'
import { messageActions } from '../thread/chat-actions.js'
import { prepareArrival } from '../thread/message-motion'
import { admission, admissionMs } from '../thread/timeline'
import conversation from '../thread/conversation.css?inline'
import actions from '../thread/chat-actions.css?inline'
import motion from '../thread/ink-agent-motion.css?inline'

type Topic = {
  id: string
  title: string
  question: string
  reply: string
  choices?: [label: string, answer: string][]
  followUp?: string
  reaction?: string
  quote?: boolean
}

export const topics: Topic[] = [
  {
    id: 'personal', title: '认识你，也记得你',
    question: '小墨，推荐书的时候别剧透。',
    reaction: '👌',
    quote: true,
    reply: '好，结局我替你保密 🤐',
    followUp: '打开长期记忆后，我就能记住这件事。下次你来找书，我也只聊文风和看点。',
  },
  {
    id: 'read', title: '陪你挑书',
    question: '书荒了，能帮我挑一本吗？',
    reply: '好呀 📚 你平时挑书，最看重什么？',
    choices: [
      ['看文笔', '告诉我喜欢的题材，我去启创墨域找几本，读读开篇，帮你比较它们的语言和节奏。'],
      ['看情节', '跟我说说你爱看哪类情节。我可以翻翻简介和目录，只聊看点，把结局留给你。'],
    ],
  },
  {
    id: 'books', title: '一起打理多部作品',
    question: '几本书换着写，有点接不上了。',
    reply: '我可以把几部作品放在一起看。你想先找回进度，还是找我们聊过的想法？',
    choices: [
      ['看看每本写到哪儿了', '我会按书名列出最近写到的章节和保存时间。选好哪本，我们就接着往下写。'],
      ['找回之前聊过的想法', '还记得一两个关键词吗？我可以跨作品找之前的对话，再把你选中的想法整理成大纲，存进对应的作品。'],
    ],
  },
  {
    id: 'community', title: '帮你看社区消息',
    question: '几天没上启创墨域，想看看错过了什么。',
    reply: '我可以先帮你理一理未读消息。想先看哪一类？',
    choices: [
      ['评论和回复', '我可以把原帖和回复放在一起，帮你接上话。想回一句的话，我也能帮你拟稿。'],
      ['私信', '我可以先告诉你有几条未读私信。想看谁发来的消息，告诉我对方的昵称就好。'],
    ],
  },
  {
    id: 'create', title: '把创作任务交给我',
    question: '小墨，按大纲续写下一章，自己审一遍，写进作品里。',
    reply: '交给我。我先读前两章，核对角色卡和没收回的伏笔，再列细纲、写正文。',
    followUp: '写好了 ✅ 复查时发现一处称呼和前文对不上，已经改好。细纲存进了「计划」，正文在第十二章，新埋的伏笔也记进了作品记忆。',
  },
]

export type IntroState = { selections?: Record<string, string> }

export function introState(saved?: IntroState): IntroState {
  const selections: Record<string, string> = {}
  for (const topic of topics) {
    const value = saved?.selections?.[topic.id]
    if (value && topic.choices?.some(([label]) => label === value)) selections[topic.id] = value
  }
  return { selections }
}


// Only the server snapshots are simulated. The live transcript owns every
// bubble, receipt, emoji, reference, option row and typing interval.
export function introduction(container: HTMLElement, step: number, state: IntroState, save: () => void,
  platform: string, nickname: string) {
  const topic = topics[step - 1]
  const host = document.createElement('div')
  host.dataset.inkUi = platform
  host.dataset.docked = ''
  container.append(host)
  const root = host.attachShadow({ mode: 'open' })
  const css = document.createElement('style')
  // The tour supplies its own outer frame. No composer, header or history fade.
  css.textContent = [conversation, actions, motion, `
    :host([data-docked]){position:relative!important;inset:auto!important;width:100%;height:clamp(220px,42dvh,302px);pointer-events:auto!important}
    .sheet.wide{background:transparent}
    .sheet .thread>.history{mask-image:none;scrollbar-gutter:auto;overflow-anchor:none}
    .sheet .thread>.history>.paper{padding:18px 4px 6px;justify-content:safe center}
    .sheet .paper::before,.sheet .history .time{display:none}
    .sheet .thread .history-page{overflow:visible;contain:layout style}
  `].join('\n')
  root.append(css)
  const sheet = document.createElement('div')
  sheet.className = 'sheet wide'
  sheet.innerHTML = '<div class="thread"><header hidden></header><div class="history"><div class="paper" aria-live="polite"></div></div><footer hidden><textarea disabled></textarea></footer></div>'
  root.append(sheet)
  const thread = sheet.querySelector<HTMLElement>('.thread')!
  const log = sheet.querySelector<HTMLElement>('.history')!
  const paper = sheet.querySelector<HTMLElement>('.paper')!
  const input = sheet.querySelector('textarea')!
  const sync = () => {
    const phone = document.documentElement.hasAttribute('data-studio-pocket') || isPhoneViewport()
    host.toggleAttribute('data-studio-pocket', phone)
    sheet.toggleAttribute('data-ink-phone', phone)
    sheet.classList.toggle('light', platform !== 'windows' && !document.documentElement.classList.contains('dark'))
  }
  sync()
  const controls = messageActions({ thread, log, paper, input, preview: true, name: () => nickname,
    onReaction() {}, onViewport() {}, openPhoto() {} })
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let turns: InkTurn[] = []
  let admitted: string | undefined
  let timer: number | undefined
  const selections = state.selections ??= {}
  const selected = topic.choices?.find(([label]) => label === selections[topic.id])
  const at = new Date().toISOString()
  const id = topic.id
  const user = { id, at, message: topic.question }
  const messages = (): InkTurn[] => {
    const first: InkTurn = { ...user, modelHandedAt: at, reply: { text: topic.reply,
      reaction: topic.reaction, quickReplies: topic.choices?.map(([label]) => label) } }
    return topic.followUp ? [first, { id: id + '-next', at, resultOf: id, reply: { text: topic.followUp },
      replyTo: topic.quote ? { turnId: id, side: 'user' } : undefined }] : [first]
  }
  const response = ([message, text]: [string, string]): InkTurn => ({
    at, id: id + '-answer', buttonReply: true, message, replyTo: { turnId: id, side: 'ink' },
    modelHandedAt: at, reply: { text },
  })
  const list = transcript(paper, controls, {
    end() {}, navigate() {}, photo() {}, repaint: () => render(),
    act(action) {
      if (action.kind !== 'chat' || !action.buttonReply || selections[id]) return false
      const answer = topic.choices?.find(([label]) => label === action.text)
      if (!answer) return false
      selections[id] = answer[0]
      save()
      turns = [...turns, response(answer)]
      render()
      return true
    },
  })
  function render(sent?: string, initial = false) {
    const run = !initial && !reduced.matches && !document.hidden && typeof Element.prototype.animate === 'function'
      ? prepareArrival(paper, log, sent) : undefined
    list.render(turns, undefined, { nickname, version: 1, ...admission({ turns }), admitted })
    log.scrollTop = log.scrollHeight
    run?.()
  }
  const resize = () => { sync(); render(undefined, true) }
  window.addEventListener('resize', resize)
  if (selected) {
    turns = [...messages(), response(selected)]
    render(undefined, true)
  } else {
    render(undefined, true)
    turns = [{ ...user, pending: true, reply: { text: '' } }]
    admitted = id
    render(id)
    timer = window.setTimeout(() => {
      admitted = undefined
      turns = messages()
      render()
    }, admissionMs)
  }
  return () => {
    window.clearTimeout(timer)
    window.removeEventListener('resize', resize)
    list.dispose()
    controls.dispose()
    host.remove()
  }
}
