import { z } from 'zod'
import { styleRuleSchema } from '../../../shared/contracts/style-learning.js'
import { styleNameKey } from '../../../shared/style-name.js'
import { activeChapterScope } from '../data/internal.js'
import { extractAuthorStyleProfile } from '../agent/craft-library.js'
import { changePersonalStyle, listOtherStyles } from '../agent/personal-styles.js'
import { owned, personalLibrary } from '../agent/style-access.js'
import { changeStyleLearning } from '../agent/style-learning.js'
import { mergePlan } from '../agent/style-merge.js'
import { clearAppliedStyle, getAppliedStyle } from '../agent/style-publication.js'
import { DataAccessError } from '../prisma.js'
import { safeName, shelf, stamp, stale, type Book, type Plan } from './craft-plan.js'
import type { CraftCommand } from './craft-request.js'

type Style = {
  id: string; name: string; enabled: boolean; origin: 'here' | 'reference' | 'public'
  result?: { jobId: string; revision: number }; detail: string
}
const labels: Record<string, string> = {
  queued: '等待学习', processing: '学习中', analyzing: '分析中', paused: '学习已暂停',
  interrupted: '学习已中断', choosing: '待选择', ready: '已学成',
}

async function styles({ tx, owner, novelId }: Book): Promise<Style[]> {
  const local = await tx.styleProfile.findMany({
    where: { ...owned(owner, novelId), source: { userId: owner, rightsStatus: 'approved' } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, name: true, sampleChars: true, learningJobs: {
      where: { status: { not: 'discarded' } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, status: true, revision: true, enabled: true, error: true },
    } },
  })
  const items: Style[] = local.map(profile => {
    const jobs = profile.learningJobs
    const ready = jobs.filter(job => job.status === 'ready' && !job.error)
    const selected = ready.find(job => job.enabled) ?? ready[0]
    const status = selected ? '已学成' : jobs[0]?.error ? '暂不可用' : labels[jobs[0]?.status] ?? '已保存样章'
    return { id: profile.id, name: profile.name, enabled: !!selected?.enabled, origin: 'here',
      result: selected && { jobId: selected.id, revision: selected.revision },
      detail: status + (profile.sampleChars ? ' · ' + profile.sampleChars + ' 字符' : '') }
  })
  for (const other of await listOtherStyles(tx, owner, novelId)) {
    items.push({ id: other.id, name: other.name, enabled: other.enabled, origin: 'reference', result: other.result,
      detail: '来自《' + safeName(other.novelTitle) + '》 · ' + (other.result ? '已学成' : '暂不可用') })
  }
  const applied = await getAppliedStyle(owner, novelId, tx)
  if (applied) items.push({ id: applied.id, name: applied.title, origin: 'public', enabled: true, detail: '公开文笔' })
  return items.sort((a, b) => Number(b.enabled) - Number(a.enabled))
}

async function switchStyle(book: Book, target: Style, enable: boolean) {
  const { owner, novelId, tx } = book
  if (target.origin === 'public' && !enable) return clearAppliedStyle(tx, owner, novelId)
  const result = target.result
  if (!result) throw new DataAccessError(409, 'STYLE_REFERENCE_CHANGED', stale)
  if (target.origin === 'reference') {
    return changePersonalStyle(owner, novelId, { action: enable ? 'apply' : 'remove', ...result }, tx)
  }
  const job = await tx.styleLearningJob.findFirst({
    where: { id: result.jobId, profileId: target.id, revision: result.revision, profile: owned(owner, novelId), status: 'ready', error: null },
    select: { id: true, revision: true, chunks: true, rules: true },
  })
  if (!job) throw new DataAccessError(409, 'STYLE_LEARNING_CONFLICT', stale)
  const rules = enable && !mergePlan(job) ? z.array(styleRuleSchema).min(1).max(48).parse(job.rules) : undefined
  await changeStyleLearning(owner, novelId, job.id, { action: enable ? 'enable' : 'disable', revision: job.revision, rules }, tx)
}

export async function stylesPlan(book: Book, command: Extract<CraftCommand, { kind: 'shelf' | 'toggle' }>): Promise<Plan> {
  const items = await styles(book)
  if (command.kind === 'shelf') return shelf(book, command, items, item => (item.enabled ? '已启用 · ' : '') + item.detail)
  const active = items.filter(item => item.enabled)
  const matches = command.name ? items.filter(row => styleNameKey(row.name) === styleNameKey(command.name)) : active
  if (!matches.length) return { text: command.name ? '文笔库里找不到这个名称。可先查看文笔清单。' : '这部作品没有启用文笔。' }
  if (matches.length !== 1 || active.length > 1) return { text: '存在多份匹配文笔，请在工作台核对来源后选择。' }
  const target = matches[0]
  const verb = command.enable ? '启用' : '停用'
  const name = '文笔「' + safeName(target.name) + '」'
  const title = '《' + safeName(book.title) + '》'
  if (target.enabled === command.enable) return { text: title + '已' + verb + name + '。' }
  if (!target.result && target.origin !== 'public') return { text: name + '还没有可用的学习结果。请先在来源作品完成学习。' }
  const replace = command.enable && active.length ? '这会替换当前文笔「' + safeName(active[0].name) + '」。' : ''
  return {
    text: '确认在' + title + verb + name + '吗？' + replace + (target.origin === 'reference' ? target.detail + '。' : ''),
    confirm: {
      label: '确认' + verb + '文笔', stamp: stamp([target, active]),
      async commit() {
        await switchStyle(book, target, command.enable)
        const after = (await styles(book)).filter(row => row.enabled)
        if (command.enable ? after.length !== 1 || after[0].id !== target.id : after.length !== 0) {
          throw new DataAccessError(409, 'STYLE_REFERENCE_CHANGED', stale)
        }
        return { text: title + '已' + verb + name + '。', committed: true }
      },
    },
  }
}

export async function samplePlan(book: Book, command: Extract<CraftCommand, { kind: 'sample' }>): Promise<Plan> {
  const { owner, tx, novelId } = book
  const chapters = await tx.chapter.findMany({
    where: { ...activeChapterScope(novelId), authorId: owner, orderIndex: { in: command.orders } },
    select: { id: true, revision: true, orderIndex: true }, orderBy: { orderIndex: 'asc' },
  })
  if (!chapters.length || chapters.length !== command.orders.length) return { text: '没有找到全部指定章节，请核对作品和章号。' }
  if (command.name) {
    const names = await tx.styleProfile.findMany({ where: personalLibrary(owner), select: { name: true } })
    if (names.some(item => styleNameKey(item.name) === styleNameKey(command.name))) return { text: '已有同名文笔，请换个名称。' }
  }
  const label = command.name ? '「' + safeName(command.name) + '」' : ''
  const list = chapters.map(row => '第' + row.orderIndex + '章（版本 ' + row.revision + '）').join('、')
  return {
    text: '确认将《' + safeName(book.title) + '》' + list + '保存为私人文笔' + label +
      '的样章吗？请确认有权使用这些内容。本次不发送给模型，也不启动付费学习。',
    confirm: {
      label: '确认有权使用并保存', stamp: stamp(chapters),
      async commit() {
        const result = await extractAuthorStyleProfile({ userId: owner, novelId, title: command.name, chapterIds: chapters.map(c => c.id) }, tx)
        return { committed: true, text: '已保存私人文笔「' + safeName(result.title) + '」，共 ' + result.stats.sampleCount + ' 份样章、' +
          result.stats.sampleChars + ' 个有效字符。尚未学习或启用。' }
      },
    },
  }
}
