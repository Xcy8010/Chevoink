// For local models with structured output. State stays outside tool arguments.
// Bound paragraph count rather than forcing the model to pad the last sentence.
const state = '上章末人物的位置与手中物件'
export const scenes = ['承接上章的新行动','遇到的新阻碍','做出选择与后果']
export const sceneSchema = {
  type:'object', additionalProperties:false, required:[state,'title',...scenes],
  properties:{
    [state]:{type:'string',minLength:1,maxLength:140},
    title:{type:'string',minLength:1,maxLength:32},
    ...Object.fromEntries(scenes.map(key=>[key,{type:'array',minItems:2,maxItems:5,items:{type:'string',
      pattern: '^[一-鿿“「『…][^"\\\\\\n\\r\\t{}`]{1,112}[。！？…”」]$'}}])),
  },
}

export function sceneDraft(value:Record<string,unknown>) {
  if (!value || typeof value[state] !== 'string' || !value[state].trim()) return
  const groups=scenes.map(key=>value[key])
  if(!groups.every((group):group is unknown[]=>Array.isArray(group) && group.length>=2 && group.length<=5)) return
  const parts=groups.flat()
  if(!parts.every((part):part is string=>typeof part==='string')) return
  if(!parts.every(part=>part.trim() && /[。！？…”」]$/u.test(part.trim()) && !part.includes('\x60\x60\x60'))) return
  // Local models sometimes echo array delimiters and a comment after the
  // last sentence. Only strip a clear transport suffix, never cut a sentence.
  const distinct = new Set(parts.map(part => {
    const text = part.trim().replace(/([。！？…][”」’]?)\s*["'”’]?\]\s*,?\s*\/\/[\s\S]*$/u, '$1')
    // A small model may copy a scene heading and list numbers into a
    // paragraph. Remove numbering only in an explicitly labelled group.
    const heading = /^第[一二三四五1-5]组(?:行动|动作)与对话（[一二三四五两1-5]段）[：:]\s*/u
    if (!heading.test(text)) return text
    return text.replace(heading, '').replace(/(^|[。！？」”])\d{1,2}[.、]\s*/gu, '$1')
  }).filter(Boolean))
  if (distinct.size < 6) return
  const content = [...distinct].join('\n\n')
  // A complete short scene is valid. Never pass assistant hand-offs, echoed
  // tool arguments or stray control text to chapter_create.
  if ((content.match(/[\u4e00-\u9fff]/g)?.length ?? 0) < content.length * .42 || content.length < 160 || /(?:请作者确认|停止创作|是否(?:需要)?继续(?:创作|写作|生成)|请(?:您)?回复[“「：]|使用此工具|逐段发生新事件|按要求写完整小说|每段约[一二三四五六七八九十百0-9]+字|\/\/|chapter_create|<\/?tool_call>|[’']\s*,\s*['“])/.test(content)) return
  return {title:value.title,content}
}