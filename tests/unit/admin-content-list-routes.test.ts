import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DataAccessError } from '../../api/lib/prisma.js'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), novels: vi.fn(), comments: vi.fn() }))
vi.mock('../../api/lib/admin-auth.js', async original => ({ ...await original<object>(), requireAdmin: mocks.auth }))
vi.mock('../../api/lib/data-access.js', async original => ({
  ...await original<object>(), listAdminNovelsData: mocks.novels, listAdminCommentsData: mocks.comments,
}))
import router from '../../api/routes/admin.js'

const app = express().use('/api/admin', router)
beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ id: 'synthetic-admin' })
  for (const read of [mocks.novels, mocks.comments]) read.mockResolvedValue({ items: [], pagination: { total: 0 } })
})

describe.each([
  { path: 'novels', key: 'status', values: ['draft', 'archived'], read: mocks.novels },
  { path: 'comments', key: 'category', values: ['novel', 'post'], read: mocks.comments },
])('admin $path query', ({ path, key, values, read }) => {
  const get = (params = '') => request(app).get('/api/admin/' + path + params)
  it('allows a first load, clearing filters, single and multiple selections with search and paging', async () => {
    expect((await get()).body).toMatchObject({ success: true, data: { items: [] } })
    expect(read).toHaveBeenLastCalledWith({ page: 1, pageSize: 20 })
    expect((await get('?page=1&pageSize=10')).status).toBe(200)
    expect(read).toHaveBeenLastCalledWith({ page: 1, pageSize: 10 })
    expect((await get('?' + key + '=' + values[0])).status).toBe(200)
    expect(read).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, [key]: values[0] })
    expect((await get('?' + key + '=' + values.join(',') + '&page=2&pageSize=50&search=%20test%20')).status).toBe(200)
    expect(read).toHaveBeenLastCalledWith({ page: 2, pageSize: 50, [key]: values, search: 'test' })
    expect((await get('?' + key + '=&search=')).status).toBe(200)
    expect(read).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, [key]: undefined, search: '' })
  })
  it('rejects duplicate, malformed, unknown and out-of-range parameters before querying data', async () => {
    for (const invalid of [
      key + '=bad', key + '=' + values[0] + ',' + values[0], key + '=' + values[0] + ',',
      key + '=' + values[0] + '&' + key + '=' + values[1], 'search=a&search=b', 'page=1&page=2',
      'search=' + 'x'.repeat(161), 'page=0', 'page=1.5', 'page=1000001', 'pageSize=101', 'pageSize=all', 'other=1',
    ]) {
      const response = await get('?' + invalid)
      expect(response.status, invalid).toBe(400)
      expect(response.body).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } })
    }
    expect(read).not.toHaveBeenCalled()
  })
  it('authenticates before validation, even for a malformed request', async () => {
    mocks.auth.mockRejectedValueOnce(new DataAccessError(403, 'ADMIN_REQUIRED', '需要管理员权限。'))
    expect((await get('?' + key + '=bad')).status).toBe(403)
    expect(read).not.toHaveBeenCalled()
  })
})
