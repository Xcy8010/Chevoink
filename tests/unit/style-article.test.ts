import { nextStyleName, styleNameKey } from '../../shared/style-name'
import { eligibleStyleFiles, studyFiles } from '../../shared/style-study-intent'
import { expect, it } from 'vitest'
import { splitStyleArticle } from '../../api/lib/agent/style-article'
import { styleSampleRequestSchema } from '../../shared/contracts/craft-library-contracts'

it.each([
  ['文章.md', '题记\n# 渡口\n雨点。\n\n# 旧钟楼\n老钟停摆。\n# 来信\n纸条。', 3],
  ['长篇.txt', '第一章 风声\n大雨。\n第二章 人影\n风停了。', 2],
  ['小记.txt', '风从窗缝里钻进来。\n\n他抬起头。', 1],
] as const)('uses the headings already in %s without requesting a model', (name,content,count) => {
  const result = splitStyleArticle({ name, content })
  expect(result).toHaveLength(count)
  expect(result.map(part => part.content).join('')).toBe(content)
})

it('does not accept or require a model choice to save sources', () => {
  const raw = { title: '样本', consent: true, chapterIds: ['one'] }
  expect(styleSampleRequestSchema.parse({ ...raw, model: { modelTier: 'speed' } })).toEqual(raw)
})

it('numbers the first free work-specific name without nesting book quotes', () => {
  const names: string[] = []
  for (const suffix of ['', '1', '2', '3']) {
    const next = nextStyleName(' 《渡口》 ', names)
    expect(next).toBe('《渡口》文笔' + suffix)
    names.push(next)
  }
  expect(nextStyleName('渡口', [names[0], names[2]])).toBe(names[1])
  expect(nextStyleName('归途', names)).toBe('《归途》文笔')
  expect(styleNameKey('  Ａbc１ ')).toBe(styleNameKey('abc1'))
})

it('only admits author requests for learning from attachments', () => {
  const files = ['A.md','B.txt'].map((name,i) => ({ name, kind:'file', url:'/files/' + i }))
  expect(studyFiles('蒸馏 A 的对白和 B 的写景文笔', files).map(f => f.name)).toEqual(['A.md','B.txt'])
  for (const prompt of ['先不要学习文笔','可以帮我蒸馏文笔吗？','帮我导入作品','总结两篇的对白']) {
    expect(studyFiles(prompt,files)).toEqual([])
  }
})

it('makes supported sources available independently of routing hints', () => {
  const file = { kind: 'file', name: '对白.md', url: '/files/1' }
  expect(eligibleStyleFiles([file, { ...file, kind: 'image' }, { ...file, name: 'x.exe' }]))
    .toEqual([{ name: file.name, url: file.url }])
  expect(eligibleStyleFiles()).toEqual([])
})
