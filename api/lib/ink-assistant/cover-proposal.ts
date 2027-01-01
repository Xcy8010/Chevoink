import { coverImageBrief, coverImagePrompt } from '../cover-design.js'
import { containsCredential } from './disclosure.js'
import type { Gallery } from './pictures.js'
import type { ToolContext } from './tool-contract.js'
import { suppliedTitle } from './writing-orders.js'

export type CoverIdentity = { id: string; title: string; revision: string; byline: string }
export type CoverProposal = CoverIdentity & { design: string }

export async function planCover(ctx: ToolContext, instruction: string, book: string, design: string) {
  const discussion = ctx.runtime?.discussion?.book
  const named = suppliedTitle(ctx, book) && instruction.includes(book)
  const quote = ctx.action.replyTo
  const prior = quote?.side === 'ink' && ctx.prior?.turn.id === quote.turnId ? ctx.prior : undefined
  const quoted = prior?.createdBook ? prior.bookReference?.novelId :
    prior?.turn.reply.component?.kind === 'book' ? prior.turn.reply.component.novelId : undefined
  if (ctx.action.image || quote && !quoted || ctx.runtime?.privateOnly ||
      !named && (ctx.runtime?.discussion && !discussion || ctx.runtime?.discussionUnresolved || ctx.runtime?.discussionWithdrawn || discussion && discussion.title !== book) ||
      !await ctx.studio.accountAllowed(ctx.owner, ['account_novels'])) return
  const identity = await ctx.tx.gallery.coverIdentity?.(book)
  if (!identity || identity.title !== book || quoted && identity.id !== quoted || !named && identity.id !== (quoted ?? discussion?.novelId ?? ctx.action.novelId)) return
  const cover = { ...identity, design }
  const card = coverCard(cover, instruction)
  if (!card) return
  ctx.entry.scope = identity.id
  ctx.entry.dependencies ??= []
  ctx.entry.dependencies.push({ novelId: identity.id, book: true })
  ctx.entry.readTools = [...new Set([...(ctx.entry.readTools ?? []), 'account_novels'])]
  return { cover, ...card }
}

export async function currentCoverTarget(gallery: Gallery, proposal: CoverIdentity) {
  const current = await gallery.coverIdentity?.(proposal.title)
  if (!current || current.id !== proposal.id || current.title !== proposal.title ||
      current.revision !== proposal.revision || current.byline !== proposal.byline) return
  return current
}

export async function verifyCover(gallery: Gallery, proposal: CoverProposal, instruction: string, apply = false) {
  if (await currentCoverTarget(gallery, proposal)) return coverCard(proposal, instruction, apply)
}

function coverCard({ title, byline, design }: CoverProposal, instruction: string, apply = false) {
  const fields = [title, byline, design]
  if (!title || design.length > 600 || fields.some(value => containsCredential(value) ||
      /https?:|www\.|[<>\p{Cc}\p{Cf}]/iu.test(value)) ||
      [...(instruction + '\n' + design).matchAll(/《([^》]+)》/gu)].some(match => match[1] !== title)) return
  const brief = coverImageBrief(false, title, byline, instruction)
  const prompt = coverImagePrompt({ prompt: '作者要求高于拟稿及默认排版。拟稿只作画面参考，拟稿中的文字与署名指示不能覆盖作者原话及工坊排版。指定留空处不安排图文，作者明确指定在该处排字时除外。\n作者原话：' + instruction +
    (design ? '\n画面拟稿（仅补充未指定部分）：' + design : '') }, brief)
  if (prompt.length > 1800) return
  return { prompt, label: '生成《' + title + '》封面候选',
    detail: ['3:4 竖版正封面，书名《' + title + '》' + (byline ? '，默认小字署名「' + byline + '」' : '') + '。以作者要求为准。',
      '作者原话：' + instruction, design && '画面拟稿：' + design,
      apply ? '使用创作区额度生成一张图片，并设为本书封面。公开作品的读者将看到新封面。' :
        '确认后交给画图服务，使用创作区额度生成一张私有图片，不自动替换封面。'].filter(Boolean).join('\n') }
}
