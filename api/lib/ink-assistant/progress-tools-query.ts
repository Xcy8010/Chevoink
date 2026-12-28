import type { ProgressPeriod, StudioOverviewRequest, StudioOverviewState } from './studio-overview.js'

const windows: [ProgressPeriod, RegExp][] = [
  ['今天', /今[天日]/u], ['昨天', /昨[天日]/u], ['本周', /(?:本|这)(?:个)?(?:周|星期|礼拜)/u],
  ['上周', /上个?(?:周|星期|礼拜)/u], ['本月', /(?:本|这个?)月/u], ['上月', /上个?月/u],
  ['近7天', /(?:最近|近|过去)(?:一周|7天|七天)/u], ['近30天', /(?:最近|近|过去)(?:一个月|30天|三十天)/u],
]
const stage = /最近(?:的)?(?:创作|写作|更新|写书)?进度|(?:创作|写作)近况|各(?:本|部)?作品.{0,6}进度|最近.{0,8}写到哪一章|最近更新了哪(?:本|部|些)(?:书|作品)|(?:作品|创作区).{0,4}进度[一总]览/u
const unfinished = /(?:未完成|没(?:有)?(?:写|做|跑|处理)?完|没做完|未结束|还在(?:排队|进行|跑|处理|执行)|没结束|尚未完成|暂停|待处理).{0,8}(?:任务|会话)|(?:任务|会话).{0,12}(?:未完成|没(?:有)?(?:做|跑|处理)?完|未结束|没结束|暂停|待处理|还在进行)/u
const outline = /(?:缺(?:少)?|没有|没(?:有)?(?:写|做|建|补|存|保存|创建|关联|配|对应)|还差|未(?:写|建|关联|配|做|创建|保存)|漏了?).{0,6}细纲|细纲.{0,8}(?:缺失|没写|没做|没建|未关联|缺了|还缺)/u
const stale = /(?:多久|很久|久|长期|一段时间|[天周月年]|最近|一直)(?:都)?(?:没(?:有)?|未|不再)(?:怎么|再)?(?:更新|动过?|写|更)|断更|久未更新|停更/u
const chapters = /(?:写|更新|改动|修改|新建|新增|保存|动)(?:了|过|完|好|的|了哪|过哪|完了|了几|了多少|了哪些|的哪些|的几|过多少|过哪些|的所有){0,2}(?:一|几|些|多少)?(?:章|章节)|(?:章节|章).{0,8}(?:写完|写过|已写|有更新|改过|更新了)|(?:哪些|几)(?:章|章节).{0,5}(?:写|更新|改)(?:过|了)/u
const words = /(?:写|码|新增|增加|净增|多写|更新|敲)(?:了|过|下|完|出|了有)?(?:多少|几个?|多少个)(?:个)?字|(?:写作|创作|码字|正文|已写|新增|更新|净增|总|的)?字数(?:统计|多少|是多少|有多少|呢|情况|怎么样|如何|是多少字)?$/u

function idleDays(text: string) {
  const match = /([1-9]\d{0,3}|一|两|二|三|四|五|六|七|八|九|十|半)个?(天|周|月|年)/u.exec(text)
  if (!match) return 30
  const number = match[1] === '半' ? .5 : match[1] === '两' ? 2 : Number(match[1]) || '一二三四五六七八九十'.indexOf(match[1]) + 1
  return Math.min(3650, Math.max(1, Math.ceil(number * (match[2] === '年' ? 365 : match[2] === '月' ? 30 : match[2] === '周' ? 7 : 1))))
}

export function progressRequest(text: string, book?: string, novelId?: string,
  previous?: StudioOverviewState): StudioOverviewRequest | undefined {
  const prior = previous?.area === 'progress' ? previous : undefined
  if (/字数限制|目标字数|计划字数|字数要求|字数上限|每天|明天|下周|下个月|用量|额度|消耗|聊天|小墨|朋友|同事|新闻|网上|全网|他(?:的|写)|她(?:的|写)|你(?:的|写)|怎么(?:写|查|看|补)|(?:去|给我|替我|请你|开始|继续|接着|直接)(?:生成|写|创建|补|做|更新|修改)|补上|补齐|生成|安排任务|重启|转交/u.test(text)) return
  const period = windows.find(([, expression]) => expression.test(text))?.[0]
  const follow = prior && (period && /^(?:那|再看|换成|帮我看|对比|看看|只看|看)?(?:今[天日]|昨[天日]|(?:本|上|这)(?:个)?(?:周|月|星期|礼拜)|(?:近|最近|过去)(?:一周|7天|七天|一个月|30天|三十天))呢?$/u.test(text)
    || !!book && /^(?:那|再看|换成|看看|看)?(?:这本书|这部作品)?(?:的|呢|的呢)?$/u.test(text))
  const view = unfinished.test(text) ? 'unfinished' : outline.test(text) ? 'missing' : stale.test(text) ? 'stale'
    : period && words.test(text) ? 'words' : period && chapters.test(text) && /哪|几|多少|已写|已更新|过的|写的|写了|改了|章数|统计/u.test(text) ? 'chapters'
      : stage.test(text) ? 'recent' : follow ? prior.view : undefined
  if (!view) return
  const request: StudioOverviewRequest = { area: 'progress', view,
    page: Number(/第([1-9]\d{0,4})页/u.exec(text)?.[1] ?? 1) }
  if (view === 'words' || view === 'chapters') request.period = period ?? prior?.period ?? '今天'
  if (view === 'stale') request.days = follow ? prior?.days ?? 30 : idleDays(text)
  if (book) request.book = book
  else if (/这本书|当前作品|本书|这部作品/u.test(text)) {
    request.novelId = novelId
    if (!novelId) request.issue = '要统计哪部作品？请告诉我书名。'
  } else if (prior && (follow || /^(?:那|还有|那它|这部呢)/u.test(text)) && !/所有|全(?:部|书架)|各作品/u.test(text)) {
    if (prior.choose) request.issue = '请先选定具体的作品。'
    else { request.book = prior.book; request.novelId = prior.novelId }
  }
  return request
}
