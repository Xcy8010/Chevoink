const coverTarget = /(?:当前|该|这[部本]|本|我的)?\s*(?:作品|小说|书)?的?\s*(?:正式|新的?)?\s*(?:封面|书封)/
const setCover = new RegExp(/(?:设(?:置)?[为成]|换[为成]|改[为成]|当[作成]?|用作|作为|用.{0,18}(?:做|当|作))\s*/.source + coverTarget.source, 'u')
const useThisCover = /(?:封面|书封)\s*(?:就|请|直接|只)?\s*(?:用|换成|改成)(?:这|它|此|刚|附件)|(?:应用|使用)\s*(?:这|此|该)(?:张|幅)?\s*(?:图片|封面)|(?:设为|设置为|应用)(?:当前|正式)?(?:作品)?封面/u
const applyEnglish = /\b(?:set|use|apply)\b.{0,50}\bas\s+(?:the\s+|my\s+)?(?:book |novel )?cover\b|\bmake this (?:the|my) cover\b/iu
const denied = /(?:不要|不必|不用|别|暂不|先不|不想|无需)\s*(?:直接\s*)?(?:(?:把|将|用).{0,18})?(?:设|应用|换|用|改)|(?:怎么|如何|是否已经)|(?:don't|do not|not yet|how to)\s+(?:set|apply|use|make)/iu

const referenceOnly = /(?:参考|借鉴|仿照|沿用)\s*(?:这|此|该|图片|附件)|(?:这[张幅]|这图|此图|该图|参考图|图片|附件).{0,10}的(?:风格|配色|构图|色调|颜色|光线|感觉|氛围|布局)|(?:style|palette|colors|composition)\s+of (?:this|the) (?:image|photo)/iu

/** An explicit cover command applies an attached file without an image generation request. */
export function isCoverApplicationRequest(text: string) {
  const referenceGeneration = /(?:(?:参考|借鉴|仿照)\s*(?:这|此|该|图片|附件)|作为参考|(?:(?:这|此|该)(?:张|幅)?(?:图[片像]?|照片)|附件).{0,24}(?:生成|绘制|画出|制作|重画|做一张)|(?:use|using)\b.{0,60}\b(?:as a reference|to (?:generate|create|draw)))/iu
  if (referenceGeneration.test(text) || suggestsCoverEdit(text)) return false
  return text.split(/[。！？!?；;\n，,]/u).some(clause =>
    !denied.test(clause) && !referenceOnly.test(clause) && (setCover.test(clause) || useThisCover.test(clause) || applyEnglish.test(clause)),
  )
}

/** Suggest a visible, overridable source in the workshop only. */
export function suggestsCoverEdit(text: string) {
  const change = text.replace(/(?:换成|改成)\s*(?:当前|正式|这本书的|作品的?)?(?:小说|作品)?(?:封面|书封)/gu, '').replace(/(?:封面|书封)(?:就|请|直接)?(?:换成|改成)(?:这张图|这张|此图|附件|它)/gu, '')
  if (/(?:重新设计|重新生成|重新画|重画|另画|全新|仅参考|只参考|只借鉴)/u.test(text)) return false
  return /(?:修改|微调|改动|修一下|调整|替换|去掉|移除|擦除|改成|改为|改一下|换成|换掉|放大|缩小|加上|调亮|调暗|其他不变|其余不变|保持原图|只改|改[下掉]|改小|改大|换字|其他别动|改一改|改字|改色|\bedit\b)/iu.test(change)
}

export function isCoverFollowUp(text: string) {
  return /^(?:请|帮我|给我|麻烦)?(?:再|继续|重新|重|接着|换|来)(?:生成|设计|制作|绘制|画|来|出|做|换)?(?:一下|一版|几张|[一二两三四1-4]张|一组|一批|一个)?(?:新的?)?(?:封面|书封|图)?(?:吧|看看)?[！!。]*$/u.test(text.trim())
}

/** Candidate numbers are the visible thumbnail order in this workshop, not conversation history. */
export function workshopTarget(text: string, assets: ReadonlyArray<{ imageUrl: string }>, current?: string | null) {
  const ordinal = /(?:第\s*([一二三四五六七八九十]|\d+)\s*张|候选(?:图|封面)?\s*([一二三四五六七八九十]|\d+))/u.exec(text)
  const number = ordinal?.[1] ?? ordinal?.[2]
  if (number) {
    const position = Number(number) || '一二三四五六七八九十'.indexOf(number) + 1
    return assets[position - 1]?.imageUrl ?? null
  }
  if (/(?:当前(?:正在使用|应用)?|已应用|正式|正在使用)(?:的)?(?:作品)?(?:封面|书封)/u.test(text)) return current ?? null
  return undefined
}
