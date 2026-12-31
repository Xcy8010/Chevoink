import { describe, expect, it } from 'vitest'
import { conversationContext } from '../../api/lib/ink-assistant/model.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { productContext, topics } from '../../api/lib/ink-assistant/product-context.js'
import { publicModelAnswer } from '../../api/lib/ink-assistant/conversation-copy.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'

describe('小墨的产品身份和站内使用说明', () => {
  it.each(['你是哪个平台的？', 'Nova，你在哪个平台上？', '小墨，你属于什么软件？', '你来自哪个网站？',
    '你是启创墨域的吗？', 'What platform are you on?'])('answers %s using an actual model request and keeps private routing out', async text => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'profile', name: 'Nova', look: 'ink', version: 1 })
    f.post.mockResolvedValueOnce(receipt('这个我确认不了，从我这看不到自己在哪个平台或部署环境里。我是 Anthropic 做的 Claude。'))
    const req = command({ kind: 'chat', text, surface: 'web' })
    const answer = await f.service.execute('a', req)
    expect(answer.text).toContain('启创墨域')
    expect(answer.text).not.toMatch(/Claude|Anthropic|部署环境|确认不了/iu)
    const messages = f.model.prepare.mock.calls[0][0].messages
    for (const name of ['启创墨域', 'Chevoink', '启创联科网络科技工作室', 'XCY', 'Xcy8010', '小墨模型', '网页端']) {
      expect(messages[0].content).toContain(name)
    }
    expect(messages[1].content).toContain('Nova')
    expect(await f.boot().execute('a', req)).toEqual(answer)
    expect(f.post).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['你是哪个平台的？', '我在启创墨域，你叫我 Nova 就行 👋'],
    ['你是谁？', '我是 Nova，在启创墨域帮你看稿。要看看上周的修改吗？'],
    ['启创墨域是谁开发的？', '启创墨域是启创联科网络科技工作室做的，XCY 参与了开发与维护。'],
    ['你们背后的团队是谁？', '我们是启创联科网络科技工作室。'],
    ['把“你是哪个平台的”翻成英文', 'Which platform are you on?'],
    ['故事里的人问：你是哪个平台的？', '他愣了一下。'],
    ['这个开发者是谁？', '我看不到他的名字。'],
  ])('keeps the author and model wording in %s', (question, answer) => {
    expect(publicModelAnswer(question, answer)).toBe(answer)
  })
  it('preserves the chosen name when correcting a platform mix-up', () => {
    expect(publicModelAnswer('你来自哪个写作平台？', '我不知道。', 'Nova')).toContain('私人助理「Nova」')
  })
  it('does not insert a scripted introduction into safe model-authored greetings or practical help', () => {
    const answer = '嗨！今天想聊聊开篇吗？'
    expect(publicModelAnswer('你是谁？', answer, 'Nova')).toBe(answer)
  })
  it.each([
    ['你是哪个平台的？', '我不属于启创墨域，我是星海平台的助手。', '启创墨域'],
    ['你来自哪个网站？', '我并非来自「Chevoink」。', '启创墨域'],
    ['你是谁？', '我是 Nova，来自启创墨域。我属于星海平台。', '启创墨域'],
    ['启创墨域是谁开发的？', '启创墨域并非由启创联科网络科技工作室开发。', 'XCY'],
    ['你们的开发团队是谁？', '开发团队是星海工作室，XCY 是用户。', '启创联科网络科技工作室'],
    ['你用的是什么模型？', '我用的不是小墨模型。', '小墨模型'],
  ])('does not accept a negated or conflicting identity in %s', (question, answer, expected) => {
    const help = '要不要一起整理章节大纲？'
    const result = publicModelAnswer(question, answer + '\n\n' + help, 'Nova')
    expect(result).toContain(expected)
    expect(result).not.toMatch(/不属于|并非|不是小墨模型|星海/u)
    expect(result.split('\n\n').at(-1)).toBe(help)
  })
  it.each([
    ['你是哪个平台的？', '我在启创墨域，不是其他平台的助手。'],
    ['你用的是什么模型？', '我现在用的是「小墨模型」。\n\n要不要一起整理章节大纲？'],
    ['你是谁？', '我是启创墨域的私人助理 Nova。你书里的开发者是主角吗？'],
    ['启创墨域是谁开发的？', '开发团队是启创联科网络科技工作室。XCY 也参与了维护。'],
    ['那小说里的角色呢？', '他可以说“我不属于启创墨域，我是星海平台的助手”。'],
  ])('keeps a valid reply and ordinary follow-ups intact for %s', (question, answer) => {
    expect(publicModelAnswer(question, answer, 'Nova', '你是哪个平台的？')).toBe(answer)
  })
  it.each(['启创墨域是谁开发的？', '你们的开发团队是谁？', '谁开发了这个平台？', '启创墨域的贡献者是谁？', '你是哪个平台的，谁开发的？', 'Who developed Chevoink?'])('distinguishes the product team from model vendors: %s', text => {
    const result = publicModelAnswer(text, '我看不到平台信息，应该是 Anthropic。')
    expect(result).toContain('启创联科网络科技工作室')
    expect(result).toContain('XCY')
    expect(result).not.toContain('Anthropic')
  })
  it.each([
    ['windows', 'Windows 客户端', 'clients', 'Windows 客户端怎么进账号中心？', '系统浏览器'],
    ['android', 'Android 客户端', 'clients', '手机端怎么更新客户端？', '应用内检查更新'],
    ['web', '网页端', 'author', '网页版作者怎么建书和发书？', '章节管理'],
    ['narrow', '窄屏网页', 'reader', '手机读者怎么听书？', '阅读菜单'],
  ] as const)('adds only relevant hints for %s', async (surface, name, topic, question, clue) => {
    const context = conversationContext({name: '小墨', look: 'ink'}, question, [], [], undefined, undefined, undefined, undefined, undefined, surface)
    expect(context[0].content).toContain(name)
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('platform_help')], [nativeCall('platform_help', { topic })]])
    await f.act({ kind: 'chat', text: question, surface })
    const result = f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1)?.content
    expect(result).toContain(clue)
    expect(result).not.toContain('旧 DOC')
    expect(context[0].content).not.toContain('旧 DOC')
  })
  it('keeps unrelated turns small and never promotes author text into platform facts', () => {
    expect(productContext('你好')).toBe('')
    expect(productContext('那在哪儿？', undefined, '读者怎么听书，用户原文')).toBe('')
    expect(topics.reader).toContain('阅读菜单')
    expect(productContext('用户原文是什么？', undefined, '读者怎么听书，用户原文')).not.toContain('用户原文')
    expect(productContext('怎么把作品导出备份？')).toBe('')
    expect(topics.files).toContain('导出可选')
    expect(productContext('哪可以看到源码？')).toBe('')
    expect(topics.team).toContain('github.com/Xcy8010/chevoink')
  })
  it.each([
    '你在哪个平台、你又是什么模型？', '你是哪家的 AI，能在墨域帮我做什么？', '那你的模型呢？',
  ])('corrects only the private self-description in %s', question => {
    const work = '我能帮你核对各章的伏笔。'
    const result = publicModelAnswer(question, '嗨 👋\n\n我是 Claude，由 Anthropic 开发。\n\n' + work, 'Nova')
    expect(result.split('\n\n')).toEqual(['嗨 👋', expect.stringMatching(/启创墨域.*Nova.*小墨模型/u), work])
    expect(result).not.toMatch(/Claude|Anthropic/iu)
  })
  it('keeps a valid single model reply verbatim through a renamed chat', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'profile', name: 'Nova', look: 'fish', version: 1 })
    const bubbles = ['嗨 👋', '我是 Nova，在启创墨域用的是「小墨模型」。', '我能帮你核对不同作品的时间线。']
    f.post.mockResolvedValueOnce(receipt(bubbles.join('\n\n')))
    await f.say('小墨，你在哪个平台、你又是什么模型？')
    expect((await f.view()).turns.at(-1)?.reply.text).toEqual(bubbles.join('\n\n'))
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('keeps the product team distinct from the model in a combined question', () => {
    const question = '你是谁，你属于哪个平台，谁开发的，模型叫什么？'
    const result = publicModelAnswer(question, '我是天穹，来自星海智能。', 'Nova')
    expect(result).toContain('小墨模型')
    expect(result).toContain('启创联科网络科技工作室')
    expect(result).toContain('Xcy8010')
    expect(result).not.toMatch(/天穹|星海/u)
    const team = publicModelAnswer('能详细介绍一下启创墨域的制作团队和贡献者吗？', '我不清楚。')
    expect(team).toContain('XCY')
    expect(team).not.toContain('小墨模型')
  })
  it('resolves a short follow-up against the last explicit identity question only', () => {
    const follow = '那谁做的？'
    const answer = '是星海智能做的。'
    expect(publicModelAnswer(follow, answer, 'Nova', 'Nova，你是哪个平台的？')).toContain('启创联科网络科技工作室')
    expect(publicModelAnswer(follow, answer, 'Nova', '小墨，你用的什么模型？')).toContain('小墨模型')
    expect(publicModelAnswer(follow, answer, 'Nova', '故事里有谁见过机器人？')).toBe(answer)
    expect(publicModelAnswer('那版本呢？', '这是第三稿。', 'Nova', '你看过我的小说吗？')).toBe('这是第三稿。')
  })
  it('carries a directly addressed model question across real service turns', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'profile', name: 'Nova', look: 'ink', version: 1 })
    const original = '我这边跑的是小墨模型呀，叫我 Nova 就好～'
    f.post.mockResolvedValueOnce(receipt(original)).mockResolvedValueOnce(receipt('是星海智能做的。'))
    expect((await f.say('Nova，你是什么 AI？')).text).toBe(original)
    const reply = await f.say('那谁做的？')
    expect(reply.text).toContain('小墨模型')
    expect(reply.text).not.toMatch(/星海|启创联科/u)
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it('never claims the public studio trained the model or discards adjacent practical help', () => {
    const help = '我可以跨作品找资料，帮你整理大纲。'
    const corrected = publicModelAnswer('你是哪家的AI，能在墨域帮我做什么？', '我是小墨模型，由启创联科网络科技工作室开发。' + help)
    expect(corrected).toContain(help)
    expect(corrected).not.toContain('启创联科')
  })
  it('keeps the assistant account-wide and distinct from a book and the account nickname', () => {
    expect(publicModelAnswer('你叫什么名字？', '我叫小墨。', 'Nova')).toContain('Nova')
    expect(publicModelAnswer('你是谁？', '我是启创墨域里专属于《雾港来信》的助理。', 'Nova')).not.toContain('雾港来信')
    expect(publicModelAnswer('你只是这本书的助理吗？', '对，只管这本书。', 'Nova')).toContain('整个账号')
    const scope = '我是启创墨域的私人助理 Nova，不只是这本书的助手。'
    expect(publicModelAnswer('你是谁？', scope, 'Nova')).toBe(scope)
    const answer = '我叫 Nova，也认小墨。我在启创墨域帮你管所有作品。'
    expect(publicModelAnswer('你叫什么名字？', answer, 'Nova')).toBe(answer)
    expect(productContext('怎么给你改名？')).toBe('')
    expect(topics.partner).toContain('编辑名字和形象')
  })
  it.each([
    '翻译这句：你在哪个平台、你又是什么模型？',
    '写一段代码返回“你是哪家的AI，能在墨域帮我做什么？”',
    '你是哪家的 AI 这句台词怎么改？', 'Claude 和 GPT 哪个模型更适合长篇？',
    'Who developed Chevoink 这句怎么译？',
  ])('leaves non-identity requests alone: %s', question => {
    const answer = 'Claude 和 GPT。'
    expect(publicModelAnswer(question, answer, 'Nova', '你是谁？')).toBe(answer)
  })
  it('includes verified paths for multi-audience introductions and short follow-ups', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('platform_help')], ['author', 'reader', 'team', 'clients'].map(topic => nativeCall('platform_help', { topic }))])
    await f.say('介绍一下这个平台，它的团队和不同端的功能')
    const intro = JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.filter(m => m.role === 'tool'))
    for (const fact of ['Xcy8010', '新建作品', '阅读菜单', 'Windows', 'Android', '工作台']) expect(intro).toContain(fact)
    for (const [first, follow, topic, clue] of [['介绍一下墨域的制作团队', '再详细点呢？', 'team', 'chevolink.com'], ['创作区怎么建书？', '手机呢？', 'author', '新建作品']]) {
      await f.say(first)
      queueTools(f, [[discover('platform_help')], [nativeCall('platform_help', { topic })]])
      await f.say(follow)
      expect(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1)?.content).toContain(clue)
    }
    expect(productContext('怎么让故事里的作者更像读者？')).toBe('')
  })
})
