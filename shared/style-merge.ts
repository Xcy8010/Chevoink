import type { StyleConflict } from './contracts/style-learning.js'

// When the author rejects a rule, a later comparison with that rule is
// redundant. Recompute the trail on backtracking, including on the server.
export function resolveStyleChoices(questions: StyleConflict[], answers:(number|null)[]) {
  const removed = new Set<number>()
  const trail: number[] = []
  let pending = -1
  for (const [index,question] of questions.entries()) {
    const available = question.options.filter(option=>option.ids.some(id=>!removed.has(id)))
    if (available.length < 2) continue
    trail.push(index)
    const chosen = answers[index]
    if (chosen == null || !available.includes(question.options[chosen])) {
      if (pending === -1) pending = index
      continue
    }
    for (const other of available) if (other !== question.options[chosen]) for (const id of other.ids) removed.add(id)
  }
  return {removed, trail, pending}
}
