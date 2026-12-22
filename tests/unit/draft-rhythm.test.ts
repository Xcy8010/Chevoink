import { sceneDraft, sceneSchema, scenes } from '../../api/lib/agent/local-chapter-draft.js'
import { expect, it } from 'vitest'
import { draftRhythm, dropRecap, exchangeSchema, repeatedPassage } from '../../api/lib/agent/draft-rhythm.js'
import { measuredStyleRules } from '../../api/lib/agent/style-focus.js'
import { renderLearnedStyle } from '../../api/lib/agent/style-learning-analysis.js'

it('keeps the measured rhythm without turning short samples into a one-action rule', () => {
  const sample = ['她转身。', '他没动。', '有人敲门。', '门开了。', '风吹进来。']
  const rules = measuredStyleRules(sample, '语言与句式')
  expect(rules.map(rule => rule.rule).join('')).toContain('样本句长中位数')
  expect(rules.map(rule => rule.rule).join('')).not.toContain('一句只落')
})

it('distinguishes a turn from a sentence and measures action spacing',()=>{
  const lines = ['“多远？要多久？”','“三里。”','他停了。','“累吗？”','“还行。”','她坐下。','“还有？”','“没了。”']
  const rules = measuredStyleRules(lines,'对白')
  const cue = draftRhythm(renderLearnedStyle('每句约8字','test',1,rules))
  expect(cue.target).toBe(2)
  expect(cue.interval).toBe(2)
  expect(cue.cue).not.toContain('打断对话')
  expect(cue.cue).toContain('别按固定句数')
  expect(exchangeSchema(cue).required).toEqual(['问话（约2字）','答话（约2字）','动作'])
  expect(exchangeSchema({...cue,interval:4}).required).toEqual(['问话（约2字）','答话（约2字）','追问（约2字）','回应（约2字）','动作'])
  expect(draftRhythm().cue).toBe('')
  expect(draftRhythm(renderLearnedStyle('每句约3字','p',1,[{dimension:'语言与句式',rule:'每句约6字'}])).target).toBeUndefined()
  expect(draftRhythm(renderLearnedStyle('p','p',1,[...rules,{dimension:'对白',rule:'每句约7字'}])).target).toBeUndefined()
})

it('constrains only the corrected speech when the author set a hard cap',()=>{
  const rhythm = {...draftRhythm(),limit:12}
  expect(exchangeSchema(rhythm).required).toEqual(['问话','答话','动作'])
  expect(exchangeSchema(draftRhythm(),true).required).toEqual(['问话','答话','动作'])
  expect(exchangeSchema(rhythm,true).required).toEqual(['问话（最多12字）','答话（最多12字）','动作'])
  const fields = exchangeSchema(rhythm,true).properties
  const speech = new RegExp(fields['问话（最多12字）'].pattern!)
  expect(speech.test('你去哪儿？')).toBe(true)
  expect(speech.test('掌柜：“你去哪儿？”')).toBe(false)
  expect(speech.test('你去哪儿"？')).toBe(false)
  expect(speech.test('你去\\哪儿？')).toBe(false)
  const action = new RegExp(fields.动作.pattern)
  expect(action.test('那人抬起头，向后退了一步。')).toBe(true)
  expect(action.test('],')).toBe(false)
  expect(action.test('他'.repeat(120)+'。')).toBe(false)
  expect(speech.test('你'.repeat(120)+'？')).toBe(false)
})

it('checks long continuous reuse across paragraphs and chapters, ignoring punctuation',()=>{
  const text = '春水第一次漫过了河岸，渡船系在门前的老树上，没有人肯下来。鞋底撞着船帮，雨落在每一个人的肩上。'
  expect(repeatedPassage('天亮了。'+text.replace('，','\n'), ['前文。'+text])).toBe(true)
  expect(repeatedPassage(text+'\n'+text,[])).toBe(true)
  const passage = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸春夏秋冬东西南北风霜雨雪日月星辰'
  expect(repeatedPassage('甲'+passage+'乙',[passage])).toBe(true)
  expect(repeatedPassage(passage+'停'+passage,[])).toBe(true)
  expect(repeatedPassage('另起话头。\n她左手藏在袖里，右手指向停航的木牌。',['靠岸时，她左手藏在袖里，右手指向停航的木牌。'])).toBe(true)
  expect(repeatedPassage('鞋底撞着船帮，他低下头，认出了那双打过补丁的鞋。',[text])).toBe(false)
})

it('uses independent samples for perspective, sensory order, diction and interaction without including excerpts',()=>{
  const lines=['我听见阁楼响了一声，手指攥着门环，却没有答。','我捏着伞柄，听见木门吱呀响了。','我没开口，指尖捻过冰凉的锁扣。','我摸到墙上粗糙的刻痕，听到回声，没说话。']
  const rules=measuredStyleRules(lines)
  expect(rules.map(r=>r.dimension)).toEqual(expect.arrayContaining(['叙述视角','场景与格式','语言与句式','人物塑造']))
  const {cue}=draftRhythm(renderLearnedStyle('练习','test',1,rules))
  expect(cue).toContain('第一人称')
  expect(cue).toContain('接触')
  expect(cue).not.toContain('阁楼')
  expect(measuredStyleRules(lines.map(l=>'“'+l+'”'),'叙述视角')).toEqual([])
  expect(measuredStyleRules(lines,'人物塑造').every(r=>r.dimension==='人物塑造')).toBe(true)
})
it('detects a lightly paraphrased opening without blocking changed action involving the same objects',()=>{
  const original='天快亮了，船夫把缆绳拴在铁环上。最后一班客船已经离岸，空船旁只剩阿芦。她站在岸边的石阶上，左手藏在袖里，右手指向停航的木牌。'
  expect(repeatedPassage(original.replace('船夫','老齐').replace('空船旁','岸边').replace('藏在','放在'),[original])).toBe(true)
  expect(repeatedPassage('阿芦从石阶上跳下来，抢在船夫之前挑开了缆绳。铁环摇了两下，落在了她的脚背上。她疼得眼前一黑。',[original])).toBe(false)
})
it('keeps scene state out of the chapter and rejects incomplete or malformed prose',()=>{
  const content=Array.from({length:12},(_,i)=>'天亮之前她还得走过第'+i+'道关口，手上的信封已经被雨水淋得透湿。')
  const value={title:'雨夜',[sceneSchema.required[0]]:'人物站位',...Object.fromEntries(scenes.map((name,i)=>[name,content.slice(i*4,i*4+4)]))}
  const numbered='第一组行动与对话（四段）：1. '+content[0]+'2. '+content[1]
  expect(sceneDraft({...value,[scenes[0]]:[numbered,content[2],content[3]]})?.content.startsWith(content[0]+content[1])).toBe(true)
  const label='”] , // 请按要求写完整小说章节。'
  expect(sceneDraft({...value,[scenes[2]]:[...content.slice(8,11),content[11]+label]})?.content).not.toContain('//')
  expect(dropRecap(content.join('\n\n'),[content[0]])).toBe(content.slice(1).join('\n\n'))
  expect(sceneDraft(value)).toEqual({title:'雨夜',content:content.join('\n\n')})
  expect(sceneDraft({...value,[scenes[0]]:content.slice(0,1)})).toBeUndefined()
  expect(sceneDraft({...value,[scenes[2]]:[...content.slice(8),'截断']})).toBeUndefined()
})
