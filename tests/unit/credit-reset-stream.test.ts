import { EventEmitter } from 'node:events'
import type { Request, Response } from 'express'
import { afterEach, expect, it, vi } from 'vitest'
import { closeConfigurationStreams, notifyCreditResetCommitted, streamConfigurationChanges } from '../../api/lib/live-configuration.js'

vi.mock('../../api/lib/auth-session.js', () => ({
  getSessionUserId: (req: { viewer: string | null }) => req.viewer,
}))

function connect(viewer: string | null) {
  const response = Object.assign(new EventEmitter(), { write: vi.fn(() => true), set: vi.fn(), end: vi.fn() })
  streamConfigurationChanges({ method: 'GET', viewer } as unknown as Request, response as unknown as Response, vi.fn())
  response.write.mockClear()
  return response
}

afterEach(closeConfigurationStreams)

it('sends reset invalidations only to the affected authenticated streams', () => {
  const selected = connect('selected')
  const other = connect('other')
  const guest = connect(null)
  notifyCreditResetCommitted(['selected'])
  expect(selected.write).toHaveBeenCalledExactlyOnceWith('event: credit-reset\ndata: changed\n\n')
  expect(other.write).not.toHaveBeenCalled()
  expect(guest.write).not.toHaveBeenCalled()
  notifyCreditResetCommitted('all')
  expect(selected.write).toHaveBeenCalledTimes(2)
  expect(other.write).toHaveBeenCalledTimes(1)
  expect(guest.write).not.toHaveBeenCalled()
})
