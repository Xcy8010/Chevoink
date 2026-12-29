import type { InkShape } from './ink-markup.js'
import { refusesSpending, workOnHold } from './ink-work-intent.js'

export type ImageQuestion = { request: string; shape: InkShape }

const cancel = /^(?:算了|取消|不用了?|不必了?|不画了?|先不画了?|别画了?|先等等|停下|不要了?|先放着|暂时不用)[吧了，。！!~～\s]*$/u
// Veto spending even for the explicit shortcut. Keep visual constraints
// such as “别画人物” and “不要题字” separate from “不要马上画”.
const stopRequest = /(?:勿|莫|禁止|不要|不准|不能|不必|不许|不用|无需|别|先不|暂不|不需要)(?:(?:急着?|急于|立刻|现在|直接|马上|立即|提前|再|继续|真的|开始|实际|帮我|动手|给我)\s*)*(?:执行|操作|出图|生成|画|绘制|开画|制作|开始|动手|下单|提交)(?:了|吧|啦|啊|哦|呀|[，,！!？?。；;\s]|$)|请勿执行|暂停|取消|暂缓|等一等|先别|还不要|等一下|先停|别急|不要急/u

// Being in the image viewer does not turn a question or an explicit
// deferral into permission to edit. Negative visual constraints stay valid.
export function cancelImageEdit(text: string) {
  const value = text.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '')
  // Match a whole image or omitted object. "别改人物" constrains an edit.
  return cancel.test(value)
    || /(?:不(?:要|用|许|能|准|必|想|允许|需要)?|别|勿|无需|禁止|取消|停止|暂停)(?:马上|现在|直接|再|真的|帮我|给我|继续|急着){0,3}(?:修改|编辑|改动?|重绘|修|动|处理|调整)(?:这|那|该|本|原|上|这张|那张|这幅|这张原|一下|我的|这份|任何)?(?:图片|图像|图|照片|幅画|画作|插画|封面|原图)?(?:了|吧|啦|啊|呀|哦|呢)?(?:[，,。.!！;；、~]|$)/u.test(value)
}
export function deferImageEdit(text: string) {
  return cancelImageEdit(text) || workOnHold(text) || refusesSpending(text) || stopRequest.test(text)
    || /[?？]|先(?:说|告诉我|描述|问我|确认)|只(?:问|说说|讨论)|怎么改|怎么画|(?:收费|价格|多少[钱元]|要多久)|(?:建议|合适|可以|能改|好看)吗/u.test(text)
}
