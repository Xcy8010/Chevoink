import { styleNameKey } from '../../../shared/style-name.js'
import { readNovelSkillShelf, updateNovelSkill } from '../agent/skills/service.js'
import { DataAccessError } from '../prisma.js'
import type { CraftCommand } from './craft-request.js'
import { safeName, shelf, stale, stamp, type Book, type Plan } from './craft-plan.js'

type Request = Extract<CraftCommand, { kind: 'toggle' | 'shelf' }>

export async function skillsPlan(book: Book, command: Request): Promise<Plan> {
  const { owner, novelId, tx } = book
  const items = await readNovelSkillShelf(tx, owner, novelId)
  if (command.kind === 'shelf') return shelf(book, command, items, item =>
    (item.enabled ? '已启用' : item.active ? '未启用' : '未发布') + ' · ' + safeName(item.version))
  const matches = items.filter(skill => skill.id === command.name || styleNameKey(skill.name) === styleNameKey(command.name))
  if (!matches.length) return { text: '这部作品里没有找到这个技能。可先查看技能清单。' }
  if (matches.length > 1) return { text: '有多个同名技能，请用技能编号指定。' + matches.slice(0, 6).map(item => safeName(item.id)).join('、') }
  const item = matches[0]
  if (!item.active) return { text: '这个技能还没有可用的已发布版本。' }
  const verb = command.enable ? '启用' : '停用'
  const label = '技能「' + safeName(item.name) + '」' + safeName(item.version)
  const title = '《' + safeName(book.title) + '》'
  if (item.enabled === command.enable) return { text: title + '已' + verb + label + '。' }
  const before = stamp(item)
  return {
    text: '确认在' + title + verb + label + '吗？原有任务继续使用各自锁定的版本。',
    confirm: {
      label: '确认' + verb + '技能', stamp: before,
      async commit() {
        // Studio edits do not need the ink journal lock. Re-read after taking
        // the installation lock so a concurrent version change wins.
        await tx.$queryRaw`SELECT id FROM agent_skill_installations WHERE skill_id = ${item.id} AND user_id = ${owner}
          AND scope = 'novel' AND scope_id = ${novelId} FOR UPDATE`
        const current = (await readNovelSkillShelf(tx, owner, novelId)).find(row => row.id === item.id)
        if (!current || before !== stamp(current)) return { text: stale, error: 'conflict' }
        const result = await updateNovelSkill(owner, novelId, item.id, { enabled: command.enable }, tx)
        const saved = result.items.find(row => row.id === item.id)
        if (!saved || saved.enabled !== command.enable || saved.activeVersion !== item.version) {
          // Never commit a partially applied switch or manufacture a receipt.
          throw new DataAccessError(409, 'SKILL_VERSION_CHANGED', stale)
        }
        return { text: title + '已' + verb + label + '。', committed: true }
      },
    },
  }
}
