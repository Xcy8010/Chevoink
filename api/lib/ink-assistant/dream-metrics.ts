// Process aggregates only. Never emit owner IDs, manuscript text or tool arguments.
const counters = new Map<string, number>()
let next = 0
export function dreamCount(reason: string, amount = 1) {
  counters.set(reason, (counters.get(reason) ?? 0) + amount)
}
export function flushDreamCounts(now: number) {
  if (now < next || !counters.size) return
  next = now + 3600000
  console.info('[ink-background]', Object.fromEntries(counters))
  counters.clear()
}
