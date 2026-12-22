/** This is a routing hint only. The author approves the exact source list before learning. */
export function requestsStyleStudy(text: string) {
  if (!/(?:蒸馏|提炼|学习|学一下|学会|建(?:立|一个|个)?文笔库|加入文笔库|导入文笔库)/u.test(text)
    || !/(?:文笔|文风|风格|写法|笔法|对白|对话|描写|叙事|句式|写作手法)/u.test(text)) return false
  return !/(?:先别|不(?:要|用|想|必|需要)?|禁止|别|如何|怎么|能否|是否|暂缓|只是|不要再|取消)[^，。！？\n]{0,18}(?:学|蒸馏|提炼|建|导入)|[?？]|举例|示例|教程|报错|原理|等我确认/u.test(text)
}

export function studyFiles(text: string, attachments?: readonly { kind:string; name:string; url:string }[]) {
  return requestsStyleStudy(text) ? eligibleStyleFiles(attachments) : []
}

/** Source eligibility is independent of the routing hint. Learning still needs approval. */
export function eligibleStyleFiles(attachments?: readonly { kind: string; name: string; url: string }[]) {
  return (attachments ?? []).filter(a => a.kind === 'file' && /\.(?:md|txt|pdf|docx)$/iu.test(a.name))
    .map(({ name, url }) => ({ name, url }))
}

export function requestsWritingSkill(text: string) {
  if (/[?？]|(?:不要|仅需|只要|暂不|禁止|不必|如何|能否|怎么|是否|先别|不想|取消).{0,16}(?:安装|创建|添加|导入|保存|启用|技能)|草稿|示例|教程/u.test(text)) return false
  return /(?:安装|新建|创建|导入|下载|添加|设计|生成|帮我做|保存为|制作|建个|做个|写个|找个|找一个)[^，。！？\n]{0,32}(?:技能|\bskill\b)|(?:技能|\bskill\b)[^，。！？\n]{0,18}(?:安装|导入|保存为)/iu.test(text)
}

/** Narrow only self-contained authoring requests. Keep lookup, shared installs and edits on the full route. */
export function directSkillInstall(text: string) {
  return requestsWritingSkill(text) && onlyLibraryWork(text)
    && /创建|设计|新建|生成|做个|制作/u.test(text) && /安装|启用/u.test(text)
    && !/联网|参考|根据|附件|文件|查找|导入|分享|邀请|已有|修改|替换|多个|分别|然后|接着|再帮|先读|第.{1,5}章|https?:/iu.test(text)
}

/** Describing an author's use of dialogue or scene is not permission to write a chapter. */
export function onlyLibraryWork(text: string) {
  if (!requestsStyleStudy(text) && !requestsWritingSkill(text)) return false
  return !/(?:续写|仿写|改写|再写|撰写|润色|写一|写第|改第|写出|写正文|写[个篇段章]|接着写|写.{0,6}[章节]|(?:生成|创作|修改|保存).{0,8}(?:正文|段落|文稿|章节|大纲)|\d+\s*字)/u.test(text)
}
