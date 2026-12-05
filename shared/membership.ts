/** Public catalogue. Subscription allowances and settlement rates belong on the server. */
export const planOrder = ['free', 'plus', 'pro69', 'pro149', 'pro299', 'ultra'] as const
export type PlanId = (typeof planOrder)[number]

export const plans = {
  free: { name: 'Free', price: 0, title: '开启创作', description: '从灵感和大纲开始，试写你的第一个章节。' },
  plus: { name: 'Plus', price: 29, title: '日常写作', description: '每周补充创作额度，陪你稳定更新章节。' },
  pro69: {
    name: 'Pro 69',
    price: 69,
    title: '深入创作',
    description: '更充裕的每周额度，适合长篇连载与反复打磨。',
  },
  pro149: {
    name: 'Pro 149',
    price: 149,
    title: '多线创作',
    description: '进一步提高每周额度，同时推进多部作品。',
  },
  pro299: {
    name: 'Pro 299',
    price: 299,
    title: '密集创作',
    description: 'Pro 中最高的每周额度，适合持续写作与修订。',
  },
  ultra: {
    name: 'Ultra',
    price: 499,
    title: '全力创作',
    description: '最高的每周额度，为高强度创作和多项目写作而设。',
  },
} satisfies Record<PlanId, { name: string; price: number; title: string; description: string }>

export const packOrder = ['pack20', 'pack100', 'pack200'] as const
export type PackId = (typeof packOrder)[number]
export const packs = {
  pack20: { name: '轻量额度包', price: 20, amount: 1200 },
  pack100: { name: '标准额度包', price: 100, amount: 6500 },
  pack200: { name: '大容量额度包', price: 200, amount: 14000 },
}
export function isPlan(id: unknown): id is PlanId {
  return planOrder.some((item) => item === id)
}

export function planFamily(plan: PlanId) {
  return plan === 'pro69' || plan === 'pro149' || plan === 'pro299' ? 'pro' : plan
}

export const planFamilyLabels = { free: 'Free', plus: 'Plus', pro: 'Pro', ultra: 'Ultra' } as const
