export type WritingExample = {
  slug: string
  name: string
  purpose: string
  scenarios: string[]
  steps: string[]
  example: string
  check: string
}

export const writingExamples: WritingExample[] = [
  {
    slug: 'plant-a-clue',
    name: '悬疑伏笔',
    purpose: '让读者第一次读时觉得自然，揭晓后能想起那处细节。',
    scenarios: ['埋伏笔', '设置悬念', '铺设线索', '回收伏笔'],
    steps: [
      '先从后文要揭开的事实里，选一件当下能看见的小事。',
      '给这个动作一个眼下说得通的理由，让人物照常做下去。',
      '揭晓时再用一次同样的细节，让读者自己把两处连起来。',
    ],
    example: '初见时，他替我把院门带上，顺手往上一提，门闩就落进了槽里。\n隔天我才想起来，他说过自己从没来过这座院子。',
    check: '回看第一次出现的细节。人物当时能看到吗？删掉解释，线索还成立吗？',
  },
  {
    slug: 'revise-dialogue',
    name: '对白润色',
    purpose: '让读者听出人物没说出口的那半句话。',
    scenarios: ['润色对白', '改写对话', '调整台词'],
    steps: [
      '先弄清两个人的关系，以及说话的人希望对方做什么。',
      '删掉双方都知道的背景，留下这个人惯用的称呼和语气。',
      '把难以直说的意思放进一句日常问话，给对方留出回应的余地。',
    ],
    example: '原句　“我舍不得你走，能不能再住一晚？”\n改后　她没接那只箱子。“明早的粥，还给你留吗？”',
    check: '遮住人名读一遍。还能听出是谁在说话吗？原有事实和人物关系有没有变？',
  },
  {
    slug: 'plan-a-volume',
    name: '长篇分卷',
    purpose: '给每一卷安排一件能办完的事，让结果自然带出下一卷。',
    scenarios: ['分卷', '整理卷纲', '规划长篇', '设计大纲'],
    steps: [
      '从全书主线找出这一卷要解决的具体问题。',
      '安排一个让人物改变做法的转折，写清他为此付出的代价。',
      '让卷末回答开头的问题，再从这个结果里找出下一卷的起点。',
    ],
    example: '第一卷，女儿找到了失踪的父亲。他却在渡口当众指认她是冒名顶替的人。\n第二卷，她得先查清，家里那个用了她名字十年的人是谁。',
    check: '只读每卷的开头和结尾，能说清人物得到了什么、又失去了什么吗？',
  },
  {
    slug: 'review-character-knowledge',
    name: '视角审查',
    purpose: '检查视角人物有没有提前知道尚未揭晓的事。',
    scenarios: ['核对人物知情范围', '检查视角', '排查视角越界'],
    steps: [
      '标出本段的视角人物，找出他对他人想法、身份和经历的判断。',
      '回查他亲眼见到、听说或能推断出的依据，保留有线索的猜测。',
      '只列出缺少依据的原句，说明矛盾和最小修改方向。没有发现时直接说明。',
    ],
    example: '“隔着门，他看清她在信尾签了假名。”如果门一直关着，他只能听到笔尖划过纸面。',
    check: '每一条判断能否对应到原文？有没有把人物猜测当成已知事实？',
  },
]

export function writingExampleFile(example: WritingExample) {
  const { slug, name, purpose, scenarios, steps, example: excerpt, check } = example
  return [
    ['---', 'name: ' + slug, 'description: ' + purpose, '---'].join('\n'),
    '# ' + name,
    '## 适用场景\n' + scenarios.join('、'),
    (slug.startsWith('review-') ? '## 审查步骤\n' : '## 写作步骤\n') + steps.map((step, i) => (i + 1) + '. ' + step).join('\n'),
    '## 示例\n' + excerpt,
    '## 自检\n' + check,
  ].join('\n\n') + '\n'
}
