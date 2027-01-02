import { dreamCount } from './dream-metrics.js'
import type { StudioBridge } from './workspace.js'
import type { Dependency } from './catalog-access.js'
import type { Observation } from './store.js'
import { digest } from './catalog-access.js'
import { containsCredential } from './disclosure.js'
import { topicTerms, matchedExcerpt } from './memory-context.js'

type Evidence = { ref: Dependency; tool: string; stamp: string; fact: string[]; score: number }

// Read through the same permission checks and chapter projections as interactive tools.
// Only version references survive the request. Never promote a plan to a fact.
export async function dreamSources(studio: StudioBridge, owner: string, novelId: string, chapterId: string, text: string) {
  const result: Evidence[] = []
  const terms = topicTerms(text.slice(-480))
  const add = (ref: Dependency, tool: string, stamp: string, kind: string, title: string, content: string, score: number) => {
    if (!score || !content.trim() || containsCredential(title) || containsCredential(content)) return
    result.push({ ref, tool, stamp, score, fact: [kind + ' · ' + title.slice(0, 60), matchedExcerpt(content, terms, 180)] })
  }
  const passage = text.slice(-4000)
  const overlap = (title: string, body: string) => (title.length > 1 && passage.includes(title) ? 10 : 0) +
    terms.filter(t => title.includes(t) || body.slice(0, 1600).includes(t)).length
  if (studio.readSettings && await studio.accountAllowed(owner, ['memory_search'])) {
    const cards = await studio.readSettings(owner, novelId, undefined, true).catch(() => { dreamCount('cards-unavailable'); return [] })
    for (const card of cards) {
      if (card.staleSources?.length || ['pending', 'rejected'].includes(card.reviewStatus)) continue
      const { id, title, content, updatedAt } = card
      const alias = Array.isArray(card.aliases) && card.aliases.some(a => typeof a === 'string' && a.length > 1 && passage.includes(a))
      add({ asset: 'memory', setting: true, id, novelId, savedAt: Date.parse(updatedAt) }, 'memory_search',
        digest([id, card.version, updatedAt, card.sourceHash, content]), '作品资料', title, content, alias ? 9 : overlap(title, content))
    }
  }
  if (studio.readPlans && await studio.accountAllowed(owner, ['plan_read'])) {
    const plans = await studio.readPlans(owner, novelId, undefined, true).catch(() => { dreamCount('plans-unavailable'); return [] })
    for (const plan of plans) {
      if (plan.reviewState === 'stale' || plan.reviewState === 'missing_parent') continue
      const { id, title, content, updatedAt, target } = plan
      if (target && (target.kind !== 'chapter' || target.chapterId !== chapterId)) continue
      add({ asset: 'material', id, novelId, savedAt: Date.parse(updatedAt) }, 'plan_read',
        digest([id, plan.planHash, updatedAt, plan.parentPlanHash]), '创作计划，非既成事实', title, content,
        target ? 12 : overlap(title, content))
    }
  }
  return result.sort((a, b) => b.score - a.score).slice(0, 4)
}

export async function evidenceCurrent(studio: StudioBridge, owner: string, check: Observation, text: string) {
  if (!check.sources?.length) return true
  const current = await dreamSources(studio, owner, check.novelId, check.chapterId, text)
  return check.sources.every((stamp, i) => current[i]?.stamp === stamp)
}
