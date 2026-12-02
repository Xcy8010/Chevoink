// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { claimGuestDraft, guestStudioReturnPath, readGuestDraft, takeGuestDraft, writeGuestDraft } from '@/features/studio/guest-composer-draft'

beforeEach(() => { sessionStorage.clear(); writeGuestDraft('') })

describe('Studio guest composer handoff', () => {
  it('moves text once, only into the account that completed sign-in', () => {
    const draft = writeGuestDraft('尚未提交的故事')!
    const path = guestStudioReturnPath('/studio', '?panel=meta', draft)
    expect(path).not.toContain(draft.text)
    expect(new URLSearchParams(path.split('?')[1]).get('session')).toBe('new')
    expect(readGuestDraft()).toEqual(draft)
    claimGuestDraft(path, 'author-a')
    expect(readGuestDraft()).toBeNull()
    expect(takeGuestDraft('author-b', draft.id)).toBeNull()
    expect(takeGuestDraft('author-a', draft.id)).toBe(draft.text)
    expect(takeGuestDraft('author-a', draft.id)).toBeNull()
  })

  it('never replays an old return link against a newly typed guest draft', () => {
    const old = writeGuestDraft('旧草稿')
    writeGuestDraft('')
    const fresh = writeGuestDraft('新草稿')!
    claimGuestDraft(guestStudioReturnPath('/studio', '', old), 'author')
    expect(takeGuestDraft('author', fresh.id)).toBeNull()
    expect(takeGuestDraft('author', old!.id)).toBeNull()
    expect(guestStudioReturnPath('/studio', '?session=old', null)).toBe('/studio?session=new')
  })
})
