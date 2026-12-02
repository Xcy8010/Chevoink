import { BookPlus, Compass, UsersRound } from 'lucide-react'
import { useMemo } from 'react'
import { useShellStore } from '@/store/useShellStore'

import { useAgentStore } from '../agentStore'

type Props = {
  novelName: string
  initializingNovel?: boolean
  seed: string
  showSuggestions?: boolean
  mobile?: boolean
}

const NOVEL_GENRES = ['玄幻', '都市悬疑', '古代言情', '科幻', '仙侠', '历史架空', '现代言情', '末日生存']

const CREATE_PROMPTS = [
  '帮我从一句灵感开始，设计主角、核心冲突和世界观',
  '帮我规划一部节奏紧凑、开篇有强钩子的长篇小说',
  '根据当下网文读者偏好，给我三个原创题材方向',
  '帮我设计一组有张力的人物关系和长期矛盾',
  '从零搭建故事大纲，并规划前三章的关键推进',
  '帮我把脑海里的零散设定整理成一部完整小说',
]

const BUILD_PROMPTS = [
  '检查现有设定，找出逻辑冲突并给出修订方案',
  '为下一章设计三个可推进主线的场景方向',
  '梳理主要人物关系，并补全缺失的动机',
  '优化作品简介和标签，让定位更清晰',
  '检查最近章节的节奏、连续性和人物表现',
  '根据现有正文规划下一卷的核心矛盾',
  '帮我设计一个自然但有冲击力的剧情转折',
  '把当前计划细化成可以直接写作的章节任务',
  '分析这部作品最值得强化的卖点',
  '为主要角色补充独特声口和行为习惯',
]

const CARD_ICONS = [BookPlus, Compass, UsersRound] as const

function hashSeed(value: string) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function seededShuffle(values: string[], seed: string) {
  const result = [...values]
  let state = hashSeed(seed) || 1
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const target = state % (index + 1)
    ;[result[index], result[target]] = [result[target], result[index]]
  }
  return result
}

export function AgentWelcomeTitle({ novelName, initializingNovel }: Pick<Props, 'novelName' | 'initializingNovel'>) {
  const nickname = useShellStore(state => state.sessionUser?.nickname)
  return <h2 className="agent-welcome-title">
    {nickname ? `${nickname}，` : ''}
    {initializingNovel ? '你有什么想法需要我帮你实现？' : `你想让我们在《${novelName}》构建什么？`}
  </h2>
}

export function AgentWelcomeSuggestions({ seed, initializingNovel }: Pick<Props, 'seed' | 'initializingNovel'>) {
  const setComposerDraft = useAgentStore(state => state.setComposerDraft)
  const suggestions = useMemo(() => {
    if (initializingNovel) {
      const genre = NOVEL_GENRES[hashSeed(`${seed}:genre`) % NOVEL_GENRES.length]
      return [`帮我创建一部${genre}类型的小说`, ...seededShuffle(CREATE_PROMPTS, `${seed}:create`).slice(0, 2)]
    }
    return seededShuffle(BUILD_PROMPTS, `${seed}:build`).slice(0, 3)
  }, [initializingNovel, seed])

  return <div className="agent-welcome-suggestions">
    {suggestions.map((suggestion, index) => {
      const Icon = CARD_ICONS[index]
      return <button type="button" key={suggestion} onClick={() => setComposerDraft(suggestion)}>
        <Icon aria-hidden="true" />
        <span>{suggestion}</span>
      </button>
    })}
  </div>
}

export default function AgentEmptyWelcome({ novelName, initializingNovel, seed, showSuggestions = true, mobile = false }: Props) {
  return <div data-agent-welcome={mobile ? 'mobile' : 'desktop'} className="agent-welcome-stack">
    <AgentWelcomeTitle novelName={novelName} initializingNovel={initializingNovel} />
    {showSuggestions && <AgentWelcomeSuggestions seed={seed} initializingNovel={initializingNovel} />}
  </div>
}
