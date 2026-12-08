export const adminCreditEmailReasons = {
  bonus: '管理员调整了您的奖励额度。',
  reset: '管理员恢复了您的套餐额度。',
  grant: '管理员向您的账户发放了套餐额度重置卡。',
} as const

export const creditMailTemplates = {
  bonus: { id: 241323, subject: '【启创墨域】您的奖励额度已调整',
    preview: '您的奖励额度已调整，可在额度使用情况中查看。',
    fields: ['adjustment_amount', 'bonus_balance', 'reason'],
    copyHash: '2ae56b09e8c6e6841c6fcb8bdca0a9cb2ab43241d9ef40a1eae7aa4d228205f9' },
  reset: { id: 241324, subject: '【启创墨域】您的套餐额度已重置',
    preview: '您的套餐额度已恢复。',
    fields: ['plan', 'reset_mode', 'cycle_description', 'reason'],
    copyHash: 'bde3fe530944801db24e1e775c2e0cfcbc3c134ce58d07975371643717512ae0' },
  grant: { id: 241325, subject: '【启创墨域】您的套餐额度重置卡已到账',
    preview: '您的套餐额度重置卡已到账，可在额度使用情况中查看。',
    fields: ['count', 'reason'],
    copyHash: 'd3508be091c579cdd66ae12d8485fcac4fc27117f50ec9345275a942e673e98c' },
} as const

export function isCreditMailTemplateId(id: number | null | undefined) {
  return Object.values(creditMailTemplates).some(template => template.id === id)
}
