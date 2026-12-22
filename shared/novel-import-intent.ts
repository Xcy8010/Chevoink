import { maskAuthorQuotations } from './author-quotation.js'
import { requestsStyleStudy, requestsWritingSkill } from './style-study-intent.js'

/** Only explicit requests to import into the open work allow automatic handoff. */
export function requestsCurrentWorkImport(text: string): boolean {
  if (requestsStyleStudy(text) || requestsWritingSkill(text)) return false
  if (/导入前|先征得|等我同意|征求.{0,6}同意|先.{0,8}确认|确认后|不要动|导入(?:到|至|进)\s*(?:《|另|其他|别的)|那本书|ask me first|before importing/i.test(text)) return false
  if (!/导入|匯入|導入|\bimport\b/i.test(maskAuthorQuotations(text).masked) || /(?:不|别|勿|评估|确认|演示|暂缓|禁止|取消|如何|怎么|是否|能否|只读|预览|请问|don't|do not|how to)[^。！？]*?(?:导入|匯入|導入|\bimport\b)|[?？]|导入(?:方法|教程|流程|功能|步骤|报错|失败)|先.{0,18}(?:问我|核对|看看|分析|告诉我)|等我确认/i.test(text)) return false
  return !/(?:新建|创建新|另建|新的?作品|另一本|新书|new (?:book|novel|work))/i.test(text)
}

/** Bind the complete selection only when the author explicitly refers to the batch. */
export function currentImportFiles(text: string, attachments?: readonly { kind: string; url: string }[]) {
  if (!attachments?.length || attachments.some(item => item.kind !== 'file') || !requestsCurrentWorkImport(text)) return []
  if (attachments.length > 1) {
    const count = attachments.length === 2 ? /(?:这|这次的)?[两二2][个份]/ : /(?:这|这次的)?[三3][个份]/
    const batch = maskAuthorQuotations(text).masked.split(/[，。！？,;；\n]/).some(part =>
      /导入|匯入|導入|\bimport\b/i.test(part) && (count.test(part)
        || /(?:全部|所有|一并|一起|都|同时)(?:的|这些|这次的|附件|文件|一键|直接|帮我|都|一起|到当前作品)*导入|导入(?:全部|所有|这几)|import all/i.test(part)))
    if (!batch || /只导入|仅导入|只要|只把|排除|除外|参考|不要.*(?:附件|文件|zip|md)|(?:前|后|第)[两二三一123]/i.test(text)) return []
  }
  return [...new Set(attachments.map(item => item.url))]
}
