import { lexAuthorWritingRequest } from '../author-writing-request.js'
import { genreMethods } from './genre-methods.js'

/**
 * 写作文笔知识集（plan/14 §六 D2）：怎么写得好，分通用规范卡与题材文风卡。
 * 题材只影响可选提示，正文范围和权限仍以原任务为准。
 */

export type WritingKnowledgeCard = {
  /** 主题：开篇/对话/打斗/情感/悬念钩子/节奏… */
  topic: string
  /** 守则内容（≤400 字） */
  content: string
  /** 注入优先级，越大越优先 */
  importance: number
}

/** 通用文笔规范卡（题材无关）：常驻注入 top3 */
export const GENERAL_WRITING_CARDS: WritingKnowledgeCard[] = [
  {
    topic: '展示优于陈述',
    content: '当情绪或性格缺少可信依据时，优先补一个与人物处境有关的动作、选择、对话或生活细节；直述、概括和留白本身并非错误，不要把每句「感到/觉得」机械替换成攥拳、颤抖等模板动作。',
    importance: 10,
  },
  {
    topic: '章节钩子结构',
    content: '只有当本章承担连载拉读或悬念推进任务时，才检查结尾是否保留未完成动作、信息差或情感余波；舒缓章、收束章可以自然落地。开篇应让读者尽快定位人物处境，但不规定字数，也不禁止有剧情作用的环境或回忆。',
    importance: 9,
  },
  {
    topic: 'AI 痕迹规避',
    content: '只处理原文中真实出现的机械模式：无铺垫的孤立华丽词、同构句式、解释性复述、与人物无关的修饰堆砌和连续总结。词语本身不设黑名单；结合题材、视角、语域和作者既有声音判断，删除通常优先于同义替换。',
    importance: 8,
  },
  {
    topic: '对话推动剧情',
    content: '当对话篇幅较长却没有改变信息、关系、行动或气氛时，再判断是否需要压缩。寒暄可以承担关系质感和潜台词；动作标签只在有新信息时使用，不要求每句对白都配动作。人物差异来自目的、知识边界和回避方式，而不只是口头禅。',
    importance: 8,
  },
  {
    topic: '视角一致性',
    content: '默认延续作品已经采用的视角规则。限知视角下检查人物是否无依据知道他人心理或不可见信息；全知、多视角及有意切换不应被误判，切换只需让读者能够识别。',
    importance: 8,
  },
  {
    topic: '节奏控制',
    content: '句段节奏应服务当前视角与场景压力。只有当连续同构影响阅读、或设定说明让人物行动停滞时才提示调整；不规定连续段数和说明字数，也不把短句等同紧张、长句等同抒情。',
    importance: 7,
  },
]

/** 类型是阅读体验的软指导，当前作者请求优先于保存的作品标签。 */
export const GENRE_WRITING_CARDS: Record<string, WritingKnowledgeCard[]> = {
  爽文: [
    {
      topic: '爽文的阅读承诺与兑现',
      content: '爽文以主角获得主动权、优势被验证、愿望得到兑现带来鲜明满足感。围绕读者欲望或处境压力→主角优势与机会→主动行动、博弈和具体阻力→读者看得懂的收益与情绪释放→更大的下一步期待组织情节；这是因果参考，不是固定节拍。连载既兑现本章的一部分承诺，又打开下一步，不能把全部收益推迟到章末钩子之后。同一核心优势应驱动变化的兑现循环：收益改变后续资源、地位和选择，打开更大的具体目标，不重置成长或重复空洞震惊；只展开本次授权范围。',
      importance: 13,
    },
    {
      topic: '首章收益与情绪强度',
      content: '机会出现、能力觉醒、看见资源价值或确认翻身可能，本身就能成为首章兑现。要求捡漏爽感时，在正文突出别人不知而主角独享的优势、读者看得懂的获利空间、由此产生的兴奋或野心，以及主角主动抓住机会的决定；不能只写冷静观察或笼统允许情绪。低谷按作者限定快速交代，把篇幅留给强反差、发现与选择，保留指定身份和字数。清晰面板与有依据的喜悦可以直接呈现；隐藏优势而压住表情是策略，内心仍有反应。若要求停在问价、报价或交易前，就在发现与获利期待中兑现，不补成交或现金到账，不硬加反派、打脸或收益惩罚。',
      importance: 12,
    },
  ],
  异能: [{
    topic: '异能优势与规则',
    content: '让读者理解能力能做什么、主角知道什么、如何验证并主动使用。能力带来的机会可以明确、令人兴奋；规则严谨是遵守已确立的边界和因果，不是每次觉醒或收益都额外索取代价。既有代价必须承接，未设定的惩罚不强加。面板、提示和数值是世界内信息，可用清晰结构呈现。',
    importance: 11,
  }],
  慢热: [{ topic: '慢热的积累', content: '按作者要求让关系、线索或生活变化逐步积累；每场提供有意义的新理解或细微变化，允许舒缓、留白和自然收束，不强加爆发、升级或打脸。', importance: 12 }],
  现实: [{ topic: '现实题材的经验与后果', content: '阅读体验来自具体处境、可信选择、关系与生活后果；人物可以成功、喜悦或失意，不默认必须逆袭，也不把克制当唯一真实。让细节服务人物当前关心的事。', importance: 12 }],
  幽默: [{ topic: '喜剧的节奏与回响', content: '按作者要求让错位、人物欲望、对白节奏与可理解的反应产生笑点，允许夸张和刻意排比。笑点要有语境和后果，不能只靠无关段子；不强加文学克制或爽文打脸。', importance: 12 }],
  科幻: [
    {
      topic: '硬设定自洽',
      content: '科技设定一旦写出就是铁律：能力边界、代价、限制条件全书一致，新章节使用设定前先核对已有描述。禁止为剧情方便临时扩充能力（「其实它还能…」）。设定服务于两难困境而不是万能解药。',
      importance: 10,
    },
    {
      topic: '术语密度控制',
      content: '新术语按场景需要引入，让读者理解它如何影响判断和行动；不规定数量。已有术语优先复用，必要说明可以直接写清。科技奇观、探索或困境按作者的阅读承诺展开，不默认每项技术都必须换来损失。',
      importance: 9,
    },
    {
      topic: '尺度感与陌生化',
      content: '科幻的爽点在尺度与陌生感：宇宙尺度的数字要落到人的体感上（「信号往返一次，地球上已过去三代人」）。日常物件的异化比全新造物更有冲击力。留一处「不给答案的谜」维持世界的深度。',
      importance: 8,
    },
  ],
  悬疑: [
    {
      topic: '信息释放节奏',
      content: '悬疑的承诺是好奇、推理与不确定感。让调查、线索、推断或危险有实质变化，局部答案可以带来满足并打开更深问题；关键揭晓应有可回看的依据，但不规定每章线索数、埋设次数或回收比例。不要为爽感提前揭底或强行让主角碾压。',
      importance: 10,
    },
    {
      topic: '红鲱鱼与公平性',
      content: '误导（红鲱鱼）必须基于真实存在的线索让读者自己推错，而不是靠叙述者说谎。揭晓时所有伏笔要能闭环：凶手/真相的每个要素都在正文出现过。禁止最后一章空降新人物新动机。',
      importance: 9,
    },
    {
      topic: '压迫感营造',
      content: '恐惧来自「知道危险存在但不知道在哪」：写脚步声消失比写脚步声逼近更瘆人。环境细节做威胁的放大器（停摆的钟、半杯还温的水）。让主角犯合理的错，读者比主角早半步看到危险时张力最大。',
      importance: 8,
    },
  ],
  玄幻: [
    {
      topic: '力量体系规则感',
      content: '遵守已确立的境界、功法与能力边界；越级胜利要有可信的能力、策略或条件依据。觉醒与突破可以带来清晰收益，不必额外编造惩罚；已有代价不能遗忘。力量变化应让读者理解新的机会和敌我关系。',
      importance: 10,
    },
    {
      topic: '爽点节奏',
      content: '玄幻可承担冒险、成长、奇观、悬疑或爽感，先服从作者本次承诺。若要求爽感，优势与阶段收益应明确，反应要有具体对象与原因；不规定憋屈章数，不把所有玄幻都改成打脸模板。',
      importance: 9,
    },
    {
      topic: '战斗描写',
      content: '战斗让读者看懂目标、攻防与胜负依据，光效和强烈情绪可以服务体验。胜负手承接已知条件，节奏随压力变化，不规定招数、回合或视角切换。',
      importance: 8,
    },
  ],
  都市: [
    {
      topic: '生活质感',
      content: '都市只是环境，不等于日常琐碎或低情绪。生活、职场、财富与圈层细节按当前情节需要选择，人物行为符合其资源与已知信息；都市异能或爽文应让生活压力衬托机会与收益，不用房租和通勤细节淹没主线。',
      importance: 10,
    },
    {
      topic: '口语化对话',
      content: '对话贴近真实口语：有省略、有打断、有话里有话。职场、圈层用语要准（甲方、对齐、走流程），但密度控制在提味即可。潜台词优先：让人物说「没事」的方式暴露他有事。',
      importance: 9,
    },
  ],
  言情: [
    {
      topic: '情感递进层次',
      content: '言情的承诺是心动、关系变化与情感回应。递进要有人物经历和选择依据，重逢、先婚后爱、快节奏或慢热按作者要求展开，不套固定四阶段；允许直接承认心动，也可以用行为与感受呈现。',
      importance: 10,
    },
    {
      topic: '张力与误会',
      content: '关系张力来自成立的欲望、立场、顾虑和选择；误会要有可信依据与发展，不靠无理由拒绝交流拖延。甜、虐、平静相处按作者承诺决定，不强制虐后立刻甜，也不把关系推进改成力量碾压。',
      importance: 9,
    },
  ],
}

export const MANUSCRIPT_WRITING_CORE = `【正文写作核心】
按作者这次的明确要求写这本书，承接已确认的设定、发生过的事和人物经历。当前要求可以改变旧风格。只有关键要求无法协调、且会改变交付时才问一个具体问题。作品标签、样章风格和通用技巧作为参考。

先想读者为什么愿意接着看。写一场争夺，尽早让人看见谁可能失去什么，秘密可以晚揭。安静的相处也可以靠一句没等到的回答、一件盼着做成的小事牵住读者。反击写到对手最能反驳的地方。让他有理由改口或让步，主角才算赢到了手。专业判断若只够起疑，别让众人一笑就坐实了它。按本书和本场选择开头、详略与收束。

顺着各人急着办的事写。听到同一句指责，谁忙着撇清，谁只问东西在哪儿？让人物自己挑着答。拿掉插在话里的动作，若仍认得说话人、语气和下半句也没变，就让他一口气说完。动作真能逼人改口时，停顿才有分量。旁白留给话里听不出的盘算、误会或代价。

让重要选择的结果进入后续处境。按已建立的条件判断救援、交易、送达和其他行动是否完成。已经发生的收益、照顾和安稳继续有效，除非后来有故事内的充分原因改变它们。交锋中留意新证据怎样改变对方的应对，别把知识点逐条讲完再让对方认输。保留新条件、误会被澄清和人物有理由的复述，删去已经说清且没有新作用的重复解释。

按作者所需的情绪幅度写。允许直写心理、热烈宣泄、幽默和克制。爽文交付约定的主动与收益，悬疑提供可回看的依据，科幻让规则影响选择，关系故事让相处留下变化，治愈和日常允许拒绝与平静。同人及非人角色遵守已确认的设定和改写边界。混合题材按本段要兑现的体验取舍。

交付前只处理会影响这次阅读的具体问题。保留有效的原稿、声口、情感和节奏，在授权范围内作最小调整。按作者指定的正文或格式交付，审读意见留给明确要求分析或修稿的任务。`

export const LOCAL_FICTION_REVIEW_GUIDANCE = '用一句话说明作者想让读者体验什么。找出至多三处实质影响，逐项给出原文位置、读者会失去的理解或期待、最小修法及应保留的内容。把疑点、事实错误和审美选择分开。现稿成立时可以零修改。需要改变作者意图才能修正时，把冲突交还作者决定。'

/** 保留已冻结的通用写作卡，供旧提示与离线基线对照。 */
export function buildGeneralWritingDigest(limit = 3): string {
  const cards = [...GENERAL_WRITING_CARDS].sort((a, b) => b.importance - a.importance).slice(0, limit)
  return `写作软质量信号（仅在原文有证据时使用，作品自身风格优先）：\n${cards
    .map((card) => `[${card.topic}] ${card.content}`)
    .join('\n')}`
}

/** 按作品标签匹配题材文风卡：命中多个题材时按卡片重要性混排取 top */
export const WRITING_REQUEST_GUIDANCE = '本次完整原始作者请求是创作与点评的首要依据：题材、情绪承诺、节奏、人物身份、剧情顺序、篇幅、精确停笔位置及输出格式均须保留。作品标签、旧文风、知识卡、Skill 和场景建议是次级背景，不能覆盖本次明确要求；否定某类型或本次改换风格时，不沿用旧标签的相反承诺。逻辑严谨指人物知识、因果、时空与已确立世界规则自洽，不等于审美克制或压低情绪。'

const genreAliases: Record<string, string[]> = { 言情: ['言情', '爱情'], 慢热: ['慢热', '舒缓', '慢节奏'], 现实: ['现实', '写实'], 幽默: ['幽默', '喜剧', '搞笑', '沙雕'], 爽文: ['爽文', '爽感'] }

const CURRENT_GENRE_GUIDANCE: Record<string, string> = {
  劳动与回报: '手艺要让外行看得出做前做后的差别。交易时换到对方的位置想一想：他还有什么选择，亲见了什么，为什么现在肯付这笔钱？让他还价、验收或坚持自己的条件，别让顾客替主角总结人品。区分应许、交货和到账，照应成本与信用。',
  爽文的阅读承诺与兑现: '把篇幅给读者等过的那一下。让人看懂主角用了哪一手、局面为何翻转。对方有自己的算盘，能拒绝，能试出真假。让主角亲自享用刚挣来的选择权，哪怕只是一件刚才还做不到的小事。让这次赢带来下一步具体的机会或难题。换赢法与后果，别重置成长。',
  首章收益与情绪强度: '让读者尽早看见主角能改变什么。写出第一次尝试带来的具体变化，尊重本章约定的停笔位置。',
  捡漏与议价: '捡漏时写清别人不知道的优势、可理解的获利空间，以及主角据此作出的主动决定。发现和期待可以兑现爽感，按作者要求停在问价、报价或交易前。',
  情感递进层次: '为什么偏偏是这个人？用两人独有的经历写出心意。可以坦诚、拒绝、共同做事或安静相处。',
  张力与误会: '确有立场差异时写清双方各自顾虑。能说清的事允许说清，不必例行制造误会。',
  爽点节奏: '作者约定突破时，让能力产生可感的新用途。休息和游历也可以完整展开。',
  硬设定自洽: '遵守已确立的能力边界、代价和完成条件。让读者理解什么规则改变了人物的选择；探索、协作和日常也能展示设定的影响。',
  尺度感与陌生化: '如果本场承担探索或奇观，让陌生尺度通过人物的感知、行动或生活后果变得可理解。熟悉物件在新环境里的用途也可以承载这种感受。',
  红鲱鱼与公平性: '承担公平推理承诺时，让读者凭已出现的线索回看关键推断。误导可来自线索的另一种合理解释或人物的知识盲区。',
  压迫感营造: '需要压迫感时，可用视角人物察觉到的环境变化、时间压力或可信误判积累危险感。平静调查也可以靠发现推进。',
  口语化对话: '选择人物在当下关系和处境中会用的说法。直说、行话、省略、打断和潜台词按交际目的取舍。',
}

const methods = genreMethods.map(([aliases, topic, content]) => ({
  aliases, cards: [{ topic, content, importance: 12 }],
})).concat(Object.entries(GENRE_WRITING_CARDS).map(([genre, cards]) => ({ aliases: genreAliases[genre] ?? [genre], cards })))

/** Small soft-card recall only; the unabridged request remains the model's authority. */
export function buildGenreWritingDigest(tagNames: string[], limit = 3, originalRequest = '', useCurrentGuidance = false): string | null {
  const { masked } = lexAuthorWritingRequest(originalRequest)
  const clauses = masked.split(/[。！？!?；;，,\n]+/u).map(clause => {
    const change = clause.search(/现在|这次|本次|改成|改为|改写成/u)
    return change >= 0 ? clause.slice(change) : /以前|原来|原先|之前|曾经/u.test(clause) ? '' : clause
  })
  const requested: WritingKnowledgeCard[] = []
  const saved: WritingKnowledgeCard[] = []
  const secondary: WritingKnowledgeCard[] = []
  const opportunity = clauses.some(clause => /捡漏|问价|报价/u.test(clause))
  const opening = opportunity || clauses.some(clause => /第[一1]章|首章|开篇/u.test(clause))
  const changeGenre = /(?:改成|改为|改写成|换成|转为|(?:原来|以前|之前)[\s\S]*?(?:这次|现在|本次))/u.test(masked)
  for (const { aliases, cards } of methods) {
    const mentions = clauses.filter(line => aliases.some(alias => line.includes(alias)))
    const explicit = mentions.length > 0
    if (explicit && aliases.some(alias => new RegExp(`(?:不要|不写|非|不是|不走|拒绝|禁止|不需要|别写|不用|别加|不加)[^。！？；，\\n]{0,12}${alias}`, 'u').test(mentions.at(-1)!))) continue
    if (!explicit && !tagNames.some(tag => aliases.some(alias => tag.includes(alias)))) continue
    // Prefer breadth across families before spending spare space on secondary cards.
    const [primary, ...extra] = cards
    const pool = explicit ? requested : saved
    pool.push(primary)
    for (const card of extra) {
      if (card.topic === '首章收益与情绪强度') {
        if (opening) pool.push(card)
      } else if (explicit || !changeGenre) secondary.push(card)
    }
  }
  // A local change of tone can coexist with the book's setting. A direct
  // genre change replaces it. Secondary techniques never outrank a setting.
  const rank = (cards: WritingKnowledgeCard[]) => cards.sort((a, b) => b.importance - a.importance)
  const top = [...rank(requested), ...(!changeGenre || !requested.length ? rank(saved) : []), ...rank(secondary)].slice(0, limit)
  if (!top.length) return null
  const guidance = (card: WritingKnowledgeCard) => {
    if (!useCurrentGuidance) return card.content
    const key = opportunity && card.topic === '首章收益与情绪强度' ? '捡漏与议价' : card.topic
    return CURRENT_GENRE_GUIDANCE[key] ?? card.content
  }
  return `题材阅读体验参考（${requested.length ? '本次作者请求优先' : '作品标签次级参考'}，不是硬性模板）：\n${top.map((card) => `[${card.topic}] ${guidance(card)}`).join('\n')}`
}

// Historical review request hashes depend on the original card selection and order.
export function legacyReviewGenreDigest(tagNames: string[], limit = 3, originalRequest = ''): string | null {
  const genreAliases: Record<string, string[]> = { 言情: ['言情', '爱情'], 慢热: ['慢热', '舒缓', '慢节奏'], 现实: ['现实', '写实'], 幽默: ['幽默', '喜剧', '搞笑'], 爽文: ['爽文', '爽感'] }
  const clauses = originalRequest.split(/[。！？!?；;，,\n]+/u).map(clause => {
    const change = clause.search(/现在|这次|本次|改成|改为|改写成/u)
    return change >= 0 ? clause.slice(change) : /以前|原来|原先|之前|曾经/u.test(clause) ? '' : clause
  })
  const denied = new Set<string>()
  const requested = new Set<string>()
  for (const genre of Object.keys(GENRE_WRITING_CARDS)) {
    for (const alias of genreAliases[genre] ?? [genre]) {
      for (const clause of clauses) {
        if (!clause.includes(alias)) continue
        if (new RegExp(`(?:不要|不写|非|不是|不走|拒绝|禁止|不需要|别写|不用)[^。！？；，\\n]{0,12}${alias}`, 'u').test(clause)) denied.add(genre)
        else requested.add(genre)
      }
    }
  }
  const matched: WritingKnowledgeCard[] = []
  for (const [genre, cards] of Object.entries(GENRE_WRITING_CARDS)) {
    if (!denied.has(genre) && (requested.size ? requested.has(genre) : tagNames.some((tag) => (genreAliases[genre] ?? [genre]).some(alias => tag.includes(alias))))) {
      matched.push(...cards)
    }
  }
  if (matched.length === 0) {
    return null
  }
  const top = matched.sort((a, b) => b.importance - a.importance).slice(0, limit)
  return `题材阅读体验参考（${requested.size ? '本次作者请求优先' : '作品标签次级参考'}，不是硬性模板）：\n${top.map((card) => `[${card.topic}] ${card.content}`).join('\n')}`
}
