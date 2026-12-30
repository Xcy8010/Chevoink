import { expect, it } from 'vitest'
import { inkEmojiAssetKeys, inkEmojiMissingLabels } from '../../shared/ink-emoji-assets.generated.js'
import { hasInkEmojiAsset, safeModelEmojiText } from '../../api/lib/ink-assistant/emoji-copy.js'
import pages from '../../src/features/ink-assistant/thread/emoji/map.json'
import catalog from '../../src/features/ink-assistant/thread/emoji/index.json'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'

const canonical = (face: string) => [...face].filter(char => char !== '\ufe0f')
  .map(char => char.codePointAt(0)!.toString(16).padStart(4, '0')).join('-')

it('derives the server catalogue exactly from the actual artwork map and real omitted index labels', () => {
  expect(inkEmojiAssetKeys).toEqual(Object.keys(pages).sort())
  const missing = catalog.flat().filter(([face]) => !Object.hasOwn(pages, canonical(face)))
  expect(inkEmojiMissingLabels).toEqual(Object.fromEntries(missing.map(([face, label]) => [canonical(face), label])))
  expect(inkEmojiAssetKeys.length).toBeGreaterThan(1000)
  expect(missing.length).toBeGreaterThan(0)
  expect(hasInkEmojiAsset('❤️')).toBe(true)
  expect(hasInkEmojiAsset('🙂‍↔️')).toBe(false)
  expect(safeModelEmojiText('说得对👍，🙂‍↔️，🫫')).toBe('说得对👍，（左右摇头），（裂开）')
  expect(safeModelEmojiText('字母 A，编号123。')).toBe('字母 A，编号123。')
  expect(hasInkEmojiAsset('🏽')).toBe(false)
  expect(safeModelEmojiText('回复🏽。')).toBe('回复（表情暂不可显示）。')
  // The actual catalogue has no skin-tone variants; don't invent an asset.
  expect(hasInkEmojiAsset('👍🏽')).toBe(false)
  expect(safeModelEmojiText('👍🏽')).toBe('（表情暂不可显示）')
  expect(safeModelEmojiText('👍')).toBe('👍')
})

it('preserves the original user Unicode while unsupported model reactions and prose use only honest readable fallback', async () => {
  const f = fixture()
  await f.adopt()
  const first = command({ kind: 'chat', text: '🫫🏽' })
  f.post.mockResolvedValueOnce(receipt('🙂‍↔️'))
  expect(await f.service.execute('a', first)).toEqual({ text: '（左右摇头）' })
  expect((await f.view()).turns.find(t => t.id === first.id)?.message).toBe('🫫🏽')
  const second = command({ kind: 'chat', text: '今天终于完成了' })
  f.post.mockResolvedValueOnce(receipt('👍'))
  expect(await f.service.execute('a', second)).toEqual({ text: '', reaction: '👍' })
  const third = command({ kind: 'chat', text: '再聊聊吧' })
  f.post.mockResolvedValueOnce(receipt('说得对🫫。'))
  expect(await f.service.execute('a', third)).toEqual({ text: '说得对（裂开）。' })
  expect(f.store.read().charges).toHaveLength(3)
  expect(await f.service.execute('a', second)).toEqual({ text: '', reaction: '👍' })
  expect(f.store.read().charges).toHaveLength(3)
  expect(f.post).toHaveBeenCalledTimes(3)
})

it('applies readable fallback after validating model-sent independent messages and visible choices', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_message_send', { text: '你觉得呢🫫？', quickReplies: ['当然👍', '🫫'] })] })
  f.post.mockResolvedValueOnce(receipt(''))
  const commandValue = command({ kind: 'chat', text: '你想听听我的意见吗？' })
  await f.service.execute('a', commandValue)
  const child = (await f.view()).turns.find(turn => turn.modelMessageOf === commandValue.id)
  expect(child?.reply).toMatchObject({ text: '你觉得呢（裂开）？', quickReplies: ['当然👍', '（裂开）'] })
  expect(f.store.read().charges).toHaveLength(2)
})