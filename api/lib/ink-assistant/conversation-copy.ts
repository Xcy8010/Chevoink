// Apply only to generated responses. Never edit the author's messages, a
// quoted passage, or the provider's usage receipt. Dropping the message does
// not cause another provider call.
const protocol = /<(?:think|tool_call|system|function_calls)\b|(?:^|\n)\s*(?:system|developer|tool_calls?)\s*[:：]|"(?:tool_calls|arguments|modelConfigId|runId)"\s*:|(?:\b(?:runId|requestId|taskRootId|callId|tool_call_id|modelConfigId|coverAssetId|web_search|cover_generate|image_generate|system_prompt)\b|工具(?:调用|状态)|内部编号)\s*["'”]?\s*(?:[:：=]|为|是|(?:running|pending|success|failed|completed|queued|done)\b|运行中|执行中|已完成)|(?:正在|已经|已)调用.{0,48}工具/iu
const quantities = /(?:额度|余额|剩余用量|剩余次数|可用次数|用量还剩|你还(?:能|可以)(?:再)?(?:聊|发))[^。\n！？]{0,22}?(?:[0-9０-９]|[零一二两三四五六七八九十百千万]+(?:次|条|点|轮|万|个|元))|(?:还(?:能|剩)|剩余|剩下|余下|用掉|已使用|可用)[^。\n！？]{0,12}?[0-9０-９,.，]+\s*(?:credits?|tokens?|额度|次对话|条消息|轮对话|点数|[%％])/iu

export function dialogueCopy(raw: string) {
  const text = raw.normalize('NFKC').replace(/[\u200b-\u200f\ufeff*_]/gu, '')
  if (protocol.test(raw) || protocol.test(text) || quantities.test(text)) return ''
  return raw
}

// Keep a complete piece of short writing when a model appends separate
// commentary beyond the author's explicit limit. Do not clip sentences.
export function requestedCopy(prompt: string | undefined, text: string) {
  if (!prompt || !/写(?:成|出)?(?:一[个句段行]|个|句)/u.test(prompt)) return text
  const bounded = /(?:^|[，,。；;！!？?\s])(?:(?:最多|不超过|限)\s*([1-9]\d{0,2})\s*个?字|([1-9]\d{0,2})\s*个?字以内)[。.!！\s]*$/u.exec(prompt)
  if (!bounded || /(?:分析|说明|解释|理由|表格|分别|每[句段行条]|[两二三四五六七八九十\d]+[项种段句条版])/u.test(prompt)) return text
  const limit = Number(bounded[1] ?? bounded[2])
  if (Array.from(text).length <= limit) return text
  const parts = text.trim().split(/\r?\n\s*\r?\n/u)
  const [first, after] = parts
  if (parts.length !== 2 || Array.from(first).length > limit || !/[。！？…!?][”’」』]?$/u.test(first)) return text
  const commentary = /^(?:这样写|这么写|这样的写法|这一句|这句(?:话|描写)|[^\n。！？]{0,24}这个动作)[^。！？\n]{0,28}(?:能让读者|可以让读者|暗示了|突出了|的好处是|是为了)/u
  return commentary.test(after) ? first : text
}
