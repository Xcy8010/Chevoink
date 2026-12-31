import { createHash } from 'node:crypto'
import { z } from 'zod'
import { offer } from './action-tools.js'
import { dialogueCopy, publicModelAnswer } from './conversation-copy.js'
import { containsCredential } from './disclosure.js'
import { currentContextRevision } from './archive.js'
import { privateReceipt, readableSource } from './history.js'
import { letterTime } from './memory.js'
import type { Agreement, ControlJournal } from './store.js'
import type { StudioBridge } from './workspace.js'
import { DataAccessError } from '../prisma.js'
import { failed } from './personal-common.js'
import { ianaZone, maxReminderDelaySeconds, scheduledWall } from './schedule-clock.js'
import { inkTool } from './tool-contract.js'

export type LetterOffer = {
  kind: 'letter'; owner: string; origin: string; instant: string; zone: string; digest: string
}
export const letterDigest = (text: string) => createHash('sha256').update(text).digest('hex')
export const letterDetail = (item: LetterOffer) =>
  '确认后，小墨会在 ' + letterTime(Date.parse(item.instant), item.zone) +
  ' 把这封已准备好的短信留在本账号会话里。内容不提前显示，不外发，不修改作品。到期不再调用模型。可随时取消。重置、撤权或记忆依据变化后不再投递。'

// Both rescheduling and delivery check the original agreement. Appending
// unrelated notes advances the revision, but not the source's revocation floor.
export async function checkLetter(tx: ControlJournal, studio: StudioBridge, owner: string,
  item: Extract<Agreement, { kind: 'remind' }>) {
  const { account } = tx
  const source = item.anchor ? await tx.entry(item.anchor) : undefined
  const letter = item.letter
  if (!letter || !source?.preparedLetter || !account.profile || item.repeat || source.phase !== 'done' ||
      source.outcome === 'cancelled' || letterDigest(source.preparedLetter) !== letter.digest ||
      !currentContextRevision(account, { ...source, memoryRevision: letter.revision }, item.novelId)) {
    return { state: 'invalid' as const, source }
  }
  try {
    await studio.assertBackgroundAllowed(owner)
    if (item.novelId && !await studio.hasBook(owner, item.novelId) || await studio.access(owner) ||
        !await readableSource(studio, owner, source)) return { state: 'invalid' as const, source }
  } catch (error) {
    if (error instanceof DataAccessError && (error.code === 'ACCOUNT_FEATURE_RESTRICTED' || error.code === 'AUTH_INVALID_SESSION'))
      return { state: 'invalid' as const, source }
    // Temporary failure is not a revocation. Preserve the original due time,
    // sealed text and agreement for a later scheduler pass.
    return { state: 'retry' as const, source }
  }
  return { state: 'ready' as const, source }
}

export const letterTool = inkTool('assistant_letter_prepare', '提醒关注',
  '仅当本人明确要求在未来收到一封来自小墨的私人短信或惊喜时，准备一张一次性确认卡。source 必须是本人本轮完整原话。body 是现在写好的简短原创文字，不能引用私人资料、包含外链或执行指令。不要在回复中泄露内容。时间必须明确，不能用来代替普通提醒、约定执行任务或发送给其他人。',
  z.strictObject({
    source: z.string().min(1).max(6000), body: z.string().trim().min(1).max(1200),
    instant: z.iso.datetime({ offset: true }), zone: z.string().max(64),
  }), 'confirm', (ctx, { source, body, instant, zone }) => {
    const { entry, action, tx, now } = ctx
    const at = Date.parse(instant)
    if (source !== action.text || !ianaZone(zone) || !scheduledWall(instant, zone) || at <= now ||
        at - now > maxReminderDelaySeconds * 1000 || entry.noArchive || entry.preparedLetter ||
        tx.account.assistantMemoryDisabled || privateReceipt(entry) || containsCredential(body) ||
        !dialogueCopy(body) || publicModelAnswer(source, body, tx.account.profile?.name) !== body ||
        /(?:https?:|www\.|mailto:|tool_call|system_prompt)/iu.test(body)) return failed('未能核对信件、时间或保存权限')
    const effect: LetterOffer = { kind: 'letter', owner: ctx.owner, origin: entry.turn.id, instant, zone, digest: letterDigest(body) }
    const drafts = tx.account.letterDrafts ??= []
    if (drafts.length >= 4) return failed('还有待确认的信件')
    drafts.push({ id: entry.turn.id, deadline: now + 300000 })
    entry.preparedLetter = body
    return offer(ctx, effect, '确认定时收信', letterDetail(effect))
  })
