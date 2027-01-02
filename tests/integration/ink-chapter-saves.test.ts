import type { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { consumeChapterSaves } from '../../api/lib/ink-assistant/chapter-saves.js'

it('captures committed chapter writes from every SQL writer without capturing restore, metadata or old revisions', async () => {
  const owner = randomUUID()
  const rollback = new Error('rollback isolated fixture')
  await expect(prisma.$transaction(async tx => {
    // Exercise the actual trigger in a private outbox. Polling must not claim
    // another test's jobs. Reverting this transaction also removes all fixtures.
    await tx.$executeRaw`CREATE TEMP TABLE ink_chapter_saves (LIKE ink_chapter_saves INCLUDING ALL) ON COMMIT DROP`
    expect(await tx.$queryRaw`SELECT current_setting('chevoink.capture_ink_saves', true) AS capture`).toEqual([{ capture: 'on' }])
    await tx.user.create({ data: { id: owner, nickname: 'ink-' + owner.slice(0, 8), passwordHash: 'test-only' } })
    const novel = await tx.novel.create({ data: { authorId: owner, title: '测试卷', slug: owner, summary: '' } })
    const volume = await tx.volume.create({ data: { novelId: novel.id, title: '一', orderIndex: 1 } })
    const make = (n: number) => ({ id: randomUUID(), novelId: novel.id, volumeId: volume.id, authorId: owner,
      orderInVolume: n, orderIndex: n, title: '章' + n, content: '测试初稿' + n })
    const count = async () => (await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM ink_chapter_saves`)[0].n
    const old = await tx.chapter.create({ data: make(1) })
    expect(await count()).toBe(0)
    await tx.$executeRaw`INSERT INTO ink_assistant_accounts(owner,data) VALUES (${owner}, '{"profile":{"name":"小墨"},"epoch":7}'::jsonb)`
    await tx.chapter.update({ where: { id: old.id }, data: { title: '标题', commentCount: 3 } })
    await tx.chapter.update({ where: { id: old.id }, data: { content: old.content } })
    await tx.$executeRaw`SET LOCAL chevoink.capture_ink_saves = 'off'`
    await tx.chapter.create({ data: make(2) })
    await tx.$executeRaw`SET LOCAL chevoink.capture_ink_saves = 'on'`
    expect(await count()).toBe(0)
    const author = await tx.chapter.create({ data: make(3) })
    const change = async (content: string) => tx.chapter.updateMany({ where: { id: author.id },
      data: { content, revision: { increment: 1 } } })
    await change('手动和 Agent 连续改写')
    await change(author.content)
    expect(await count()).toBe(1)
    const consume = (fn: () => Promise<void>) => consumeChapterSaves(tx as PrismaClient, () => false, fn)
    // A save made during a claim must survive acknowledgement of its predecessor.
    await consume(async () => { await change('小墨再次写入') })
    expect(await count()).toBe(1)
    const receive = vi.fn(async () => {})
    await consume(receive)
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ owner, epoch: 7, chapterId: author.id, revision: 4 }))
    expect(await count()).toBe(0)
    await tx.$executeRaw`SAVEPOINT before_import`
    await tx.chapter.createMany({ data: [make(4), make(5)] })
    expect(await count()).toBe(2)
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT before_import`
    expect(await count()).toBe(0)
    throw rollback
  })).rejects.toBe(rollback)
})
