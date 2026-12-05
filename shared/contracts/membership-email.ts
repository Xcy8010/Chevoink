export const membershipMailTemplates = {
  activated: { id: 240969, fields: ['plan'] },
  expiring: { id: 240968, fields: ['plan', 'expires_at'] },
  expired: { id: 240967, fields: ['plan', 'expires_at'] },
  refund_submitted: { id: 240970, fields: ['order_no', 'product_name', 'refund_amount', 'payment_method'] },
  refund_rejected: { id: 240971, fields: ['order_no', 'product_name', 'payment_method', 'reason'] },
} as const

export function isMembershipMailTemplateId(id: number | null | undefined) {
  return Object.values(membershipMailTemplates).some(template => template.id === id)
}
