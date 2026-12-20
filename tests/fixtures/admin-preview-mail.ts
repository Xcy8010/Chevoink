import { planOrder } from '../../shared/membership'
import {
  adminEmailPreviewSchema,
  type AdminEmailBatchDetail,
  type AdminEmailCandidate,
} from '../../shared/contracts/admin-email'

// Fixtures stay in memory. No account lookup, email provider or server mutations.
const candidates: AdminEmailCandidate[] = ['云舟', '半夏', '北岸', '墨川', '波光', '木南'].map((nickname, i) => ({
  id: 'preview-' + i,
  nickname,
  maskedEmail: 'w' + i + '•••@example.invalid',
  exclusion: i === 3 ? 'unsubscribed' : null,
}))
const batches = new Map<string, { detail: AdminEmailBatchDetail; rows: AdminEmailCandidate[] }>()
const ok = (data: unknown) => Response.json({ success: true, data })
const unavailable = () =>
  Response.json({ success: false, error: { code: 'PREVIEW_ONLY', message: '仅支持本页的模拟批次。' } }, { status: 409 })

export function previewMail(url: URL, init?: RequestInit) {
  const [, resource, id, action] = url.pathname.slice('/api/admin/email'.length).split('/')
  const method = init?.method ?? 'GET'
  if (resource === 'settings') return ok({ mode: 'mock', batchLimit: 100 })
  if (resource === 'candidates') {
    const search = url.searchParams.get('search')?.trim() ?? ''
    return ok({
      items: candidates.filter((c) => [c.id, c.nickname, c.maskedEmail].join(' ').includes(search)),
      hasNextPage: false,
    })
  }
  if (resource === 'previews' && method === 'POST') {
    const result = adminEmailPreviewSchema.safeParse(JSON.parse(String(init?.body)))
    if (!result.success || result.data.mode !== 'mock') return unavailable()
    const { campaign, selection, customTemplate, replaces } = result.data
    const rows: AdminEmailCandidate[] =
      selection.mode === 'manual'
        ? candidates.filter((c) => selection.userIds.includes(c.id))
        : selection.mode === 'emails'
          ? selection.emails.map((_, i) => ({
              ...candidates[0],
              id: 'external-' + i,
              nickname: '模拟邮箱 ' + (i + 1),
              maskedEmail: 'e' + i + '•••@example.invalid',
            }))
          : candidates.filter((_, index) => {
              const { plan, role, tester } = selection.filters
              return (!plan || [plan].flat().includes(planOrder[index])) &&
                (!role || [role].flat().includes(index % 2 ? 'author' : 'user')) &&
                (!tester || [tester].flat().includes(index % 2 ? 'other' : 'effective'))
            })
    const eligible = rows.filter((c) => !c.exclusion)
    const selected = selection.mode === 'sample' ? eligible.slice(0, selection.size) : eligible
    const createdAt = new Date().toISOString()
    const detail: AdminEmailBatchDetail = {
      id: crypto.randomUUID(),
      state: 'preview',
      mode: 'mock',
      selection,
      campaign,
      customTemplate,
      previewHash: 'a'.repeat(64),
      replacedById: null,
      createdAt,
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      candidateCount: rows.length,
      eligibleCount: eligible.length,
      recipientCount: selected.length,
      progress: { preview: selected.length },
      exclusions: rows.length > eligible.length ? { unsubscribed: rows.length - eligible.length } : {},
      blocker: !selected.length
        ? 'empty'
        : selection.mode === 'sample' && selection.size > eligible.length
          ? 'sample_size'
          : null,
      template: {
        id: 'preview',
        from: '启创墨域 <notice@example.invalid>',
        replyTo: 'reply@example.invalid',
        subject: customTemplate?.subject ?? (campaign ? '【启创墨域】你有一份创作额度福利！' : '内测邀请'),
        sampleBody: customTemplate?.body ?? '欢迎参与启创墨域内测。',
      },
      recipients: selected.map((c) => ({
        userId: c.id,
        nickname: c.nickname,
        maskedEmail: c.maskedEmail!,
        state: 'preview',
        reason: null,
        providerMessageId: null,
        providerRequestId: null,
        attemptedAt: null,
        updatedAt: createdAt,
      })),
    }
    const previous = replaces && batches.get(replaces)
    if (previous) previous.detail.replacedById = detail.id
    batches.set(detail.id, { detail, rows })
    return ok(detail)
  }
  if (resource === 'batches') {
    if (!id) return ok({ items: Array.from(batches.values(), (b) => b.detail).reverse() })
    const batch = batches.get(id)
    if (!batch) return unavailable()
    const { detail, rows } = batch
    if (action === 'candidates')
      return ok({
        items: rows.map((c) => ({ ...c, selected: detail.recipients.some((r) => r.userId === c.id) })),
        page: 1,
        hasNextPage: false,
        reconstructed: false,
      })
    if (action === 'confirm' && method === 'POST' && !detail.blocker && !detail.replacedById) {
      detail.state = 'confirmed'
      detail.progress = { delivered: detail.recipientCount }
      for (const recipient of detail.recipients) recipient.state = 'delivered'
    }
    return ok(detail)
  }
  return method === 'GET' ? ok({ items: [], hasNextPage: false }) : unavailable()
}
