const coverTarget = /(?:当前|该|这[部本]|本|我的)?\s*(?:作品|小说|书)?的?\s*(?:正式|新的?)?\s*(?:封面|书封)/
const setCover = new RegExp(/(?:设(?:置)?[为成]|换[为成]|改[为成]|当[作成]?|用作|作为|用.{0,18}(?:做|当|作))\s*/.source + coverTarget.source, 'u')
const useThisCover = /(?:封面|书封)\s*(?:就|请|直接|只)?\s*(?:用|换成|改成)(?:这|它|此|刚|附件)|(?:应用|使用)\s*(?:这|此|该)(?:张|幅)?\s*(?:图片|封面)|(?:设为|设置为|应用)(?:当前|正式)?(?:作品)?封面/u
const applyEnglish = /\b(?:set|use|apply)\b.{0,50}\bas\s+(?:the\s+|my\s+)?(?:book |novel )?cover\b|\bmake this (?:the|my) cover\b/iu
const denied = /(?:不要|不必|不用|别|暂不|先不|不想|无需)\s*(?:直接\s*)?(?:(?:把|将|用).{0,18})?(?:设|应用|换|用|改)|(?:怎么|如何|是否已经)|(?:don't|do not|not yet|how to)\s+(?:set|apply|use|make)/iu

const referenceOnly = /(?:参考|借鉴|仿照|沿用)\s*(?:这|此|该|图片|附件)|(?:这[张幅]|这图|此图|该图|参考图|图片|附件).{0,10}的(?:风格|配色|构图|色调|颜色|光线|感觉|氛围|布局)|(?:style|palette|colors|composition)\s+of (?:this|the) (?:image|photo)/iu

/** An explicit cover command applies an attached file without an image generation request. */
export function isCoverApplicationRequest(text: string) {
  const referenceGeneration = /(?:(?:参考|借鉴|仿照)\s*(?:这|此|该|图片|附件)|作为参考|(?:(?:这|此|该)(?:张|幅)?(?:图[片像]?|照片)|附件).{0,24}(?:生成|绘制|画出|制作|重画|做一张)|(?:use|using)\b.{0,60}\b(?:as a reference|to (?:generate|create|draw)))/iu
  if (referenceGeneration.test(text)) return false
  return text.split(/[。！？!?；;\n，,]/u).some(clause =>
    !denied.test(clause) && !referenceOnly.test(clause) && (setCover.test(clause) || useThisCover.test(clause) || applyEnglish.test(clause)),
  )
}
