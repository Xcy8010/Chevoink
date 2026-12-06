export const yes = /^(好的?|好呀|可以|行|嗯|同意|就这样|没问题|是的|yes|ok)[。！!.\s]*$/iu

// A short reply only takes its object from a single, adjacent question.
export function creativeRequest(prompt: string, previous = '') {
  if (!yes.test(prompt.trim())) return prompt.trim()
  if (/[?？][\s\S]*[?？]|(?:^|\n)\s*(?:[12][.、]|选项)|还是|或者/u.test(previous)) return ''
  const question = previous.trim().split(/[。\n！]/u).at(-1) ?? ''
  if (!/[?？]$/u.test(question) || /还是|或者|或是|哪|以及|同时|并且|[?？].+|删除|发布|替换|覆盖/u.test(question)) return ''
  return question.replace(/^(?:请问)?(?:你|您)?(?:想|希望|需要|要不要|是否|要)(?:我)?(?:先|现在)?/u, '').replace(/吗?[?？]$/u,'')
}
