import type { LocatedQualityFinding } from './humanity-quality.js'

type Paragraph = { text: string; start: number; end: number }
type Sentence = { text: string; start: number; end: number }

function splitParagraphs(content: string): Paragraph[] {
  const paragraphs: Paragraph[] = []
  const matcher = /[^\n]+/g
  let match: RegExpExecArray | null
  while ((match = matcher.exec(content))) {
    const raw = match[0]
    const leading = raw.length - raw.trimStart().length
    const text = raw.trim()
    if (!text) continue
    const start = match.index + leading
    paragraphs.push({ text, start, end: start + text.length })
  }
  return paragraphs
}

function splitSentences(content: string): Sentence[] {
  const sentences: Sentence[] = []
  const matcher = /[^。！？!?…\n]+(?:[。！？!?…]+|(?=\n|$))/g
  let match: RegExpExecArray | null
  while ((match = matcher.exec(content))) {
    const raw = match[0]
    const leading = raw.length - raw.trimStart().length
    const text = raw.trim()
    if (text.length < 2) continue
    const start = match.index + leading
    sentences.push({ text, start, end: start + text.length })
  }
  return sentences
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** World-internal display rows are data, not parallel narrative sentences. */
function isDisplayRow(text: string): boolean {
  return /^[「【[][^\n：:，,。！？（）()]{1,24}[：:][^\n]{1,160}[」】\]][。！!]?$/u.test(text.trim())
}

function chineseBigrams(value: string): Set<string> {
  const compact = value.replace(/[\s，。！？!?、：“”‘’（）()—…]/g, '')
  const result = new Set<string>()
  for (let index = 0; index < compact.length - 1; index += 1) result.add(compact.slice(index, index + 2))
  return result
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let intersection = 0
  for (const item of left) if (right.has(item)) intersection += 1
  return intersection / (left.size + right.size - intersection)
}

function evidenceFinding(input: Omit<LocatedQualityFinding, 'evidence'> & { content: string }): LocatedQualityFinding {
  const { content, ...finding } = input
  const end = Math.min(input.end, input.start + 360)
  return { ...finding, end, evidence: content.slice(input.start, end) }
}

// A private reading cue only. Repetition may be intentional, so it never
// becomes a scored finding, a mandatory check or an edit by itself.
export function repeatedNarrativeEnding(content: string) {
  const endings = new Map<string, number>()
  for (const match of content.matchAll(/“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|(\p{Script=Han}{6})(?=[，。！？；…\n]|$)/gu)) {
    const phrase = match[1]
    if (!phrase) continue
    const prior = endings.get(phrase)
    if (prior !== undefined) {
      return { start: match.index, end: match.index + phrase.length,
        explanation: `与前文[${prior},${prior + phrase.length})叙述收尾相同。核对动作是否重复发生、物件是否仍在手上，保留有意照应。` }
    }
    endings.set(phrase, match.index)
  }
}

// Give the editor a few exact places to compare even when the words and
// speakers differ. Quoted material may be a document or an intended pause.
// This observation cannot add a finding, trigger a review or select a repair.
export function quoteBreaks(content: string) {
  const spans: string[] = []
  for (const { text, start } of splitParagraphs(content)) {
    const pair = /^(“[^”]+”)([^“”]+)“[^”]+”/u.exec(text)
      ?? /^(「[^」]+」)([^「」]+)「[^」]+」/u.exec(text)
      ?? /^(『[^』]+』)([^『』]+)『[^』]+』/u.exec(text)
    if (!pair || !/\p{L}/u.test(pair[2])) continue
    const at = start + pair[1].length
    spans.push(`[${at},${at + pair[2].length})`)
    if (spans.length === 3) break
  }
  return spans.length > 1 ? [`两段引语之间的文字 ${spans.join('、')}。若是对白，试读连起来的一句。插入语改变了谁的理解、选择或下半句？保留辨人、改口与有意停顿。仅凭形式不判错。`] : undefined
}

export function analyzeDeterministicQuality(content: string, recentChapterTexts: string[] = []): {
  metrics: Record<string, number | string[]>
  findings: LocatedQualityFinding[]
} {
  const paragraphs = splitParagraphs(content)
  const sentences = splitSentences(content)
  const sentenceLengths = sentences.map((item) => item.text.replace(/\s/g, '').length)
  const findings: LocatedQualityFinding[] = []
  // A literal length claim and its complete, immediately quoted utterance.
  // Ignore fragments, approximate counts and mixed scripts. Never auto-fix.
  const quoteLengthChecks: string[] = []
  const numerals = '零一二三四五六七八九十'
  for (const match of content.matchAll(/(?<![零一二两三四五六七八九十百千万几多数\d])([一二两三四五六七八九十]|[1-9]\d?)个字[：:] *(?:“(\p{Script=Han}+)[。？！]*”|「(\p{Script=Han}+)[。？！]*」)/gu)) {
    const claimed = Number(match[1]) || numerals.indexOf(match[1].replace('两', '二'))
    const actual = Array.from(match[2] ?? match[3]).length
    if (claimed === actual) continue
    quoteLengthChecks.push('[' + match.index + ',' + (match.index + match[0].length) + ') 叙述标明' + claimed
      + '个字，紧接的引文有' + actual + '个汉字。核对是否有意。')
    if (quoteLengthChecks.length === 3) break
  }
  const medianSentenceChars = median(sentenceLengths)
  const dialogueChars = paragraphs
    .filter((item) => /^[“「『"]/.test(item.text) || /[”」』"]\s*$/.test(item.text))
    .reduce((sum, item) => sum + item.text.length, 0)

  for (let index = 1; index < paragraphs.length; index += 1) {
    const previous = splitSentences(paragraphs[index - 1].text).map((item) => item.text.length)
    const current = splitSentences(paragraphs[index].text).map((item) => item.text.length)
    const previousMedian = median(previous)
    const currentMedian = median(current)
    const ratio = Math.max(previousMedian, currentMedian) / Math.max(1, Math.min(previousMedian, currentMedian))
    if (ratio >= 2.8 && paragraphs[index].text.length >= 70 && paragraphs[index - 1].text.length >= 40) {
      findings.push(evidenceFinding({
        signal: 'style_drift', source: 'deterministic', severity: 'advisory', confidence: 0.72,
        start: paragraphs[index].start, end: paragraphs[index].end, content,
        explanation: `相邻段落句长中位数从 ${Math.round(previousMedian)} 变为 ${Math.round(currentMedian)}，变化达到 ${ratio.toFixed(1)} 倍；这里只提示漂移，不判定长句或短句本身错误。`,
        suggestion: '核对该变化是否来自视角、场景节奏或作者有意处理；若不是，只调整这一段的句群节奏。',
      }))
    }
  }

  for (let index = 1; index < sentences.length; index += 1) {
    if (isDisplayRow(sentences[index - 1].text) && isDisplayRow(sentences[index].text) && sentences[index - 1].text !== sentences[index].text) continue
    const similarity = jaccard(chineseBigrams(sentences[index - 1].text), chineseBigrams(sentences[index].text))
    if (similarity >= 0.58 && Math.min(sentences[index - 1].text.length, sentences[index].text.length) >= 12) {
      findings.push(evidenceFinding({
        signal: 'explanation_echo', source: 'deterministic', severity: 'warning', confidence: Math.min(0.95, similarity),
        start: sentences[index].start, end: sentences[index].end, content,
        explanation: `本句与前句词组重合度为 ${similarity.toFixed(2)}，可能在动作或对白后再次解释同一信息。`,
        suggestion: '优先删除重复解释；若承担新信息，只保留新增部分。',
      }))
    }
  }

  for (let index = 0; index <= sentences.length - 3; index += 1) {
    const group = sentences.slice(index, index + 3)
    if (group.every(item => isDisplayRow(item.text)) && new Set(group.map(item => item.text)).size === group.length) continue
    const openings = group.map((item) => item.text.replace(/^[“「『"'‘’\s]+/, '').slice(0, 3))
    const lengths = group.map((item) => item.text.length)
    const closeLengths = Math.max(...lengths) - Math.min(...lengths) <= Math.max(5, median(lengths) * 0.18)
    if (openings.every((item) => item && item === openings[0]) || closeLengths && group.every((item) => /[，,]/.test(item.text))) {
      findings.push(evidenceFinding({
        signal: 'sentence_homology', source: 'deterministic', severity: 'advisory', confidence: 0.68,
        start: group[0].start, end: group[2].end, content,
        explanation: '连续三句具有相同起句或近似长度与停顿结构，可能形成机械排比；有意排比则可保留。',
        suggestion: '仅在非刻意修辞时打散其中一句的观察角度或信息落点，不做同义词轮换。',
      }))
      index += 2
    }
  }

  const allReference = recentChapterTexts.join('\n')
  const imageMatcher = /(像|仿佛|如同|好似)[^，。！？!?\n]{2,28}/g
  const seen = new Map<string, number>()
  let image: RegExpExecArray | null
  while ((image = imageMatcher.exec(content))) {
    const normalized = image[0].replace(/\s/g, '')
    const priorCount = seen.get(normalized) ?? 0
    const repeatedRecently = allReference.includes(normalized)
    if (priorCount > 0 || repeatedRecently) {
      findings.push(evidenceFinding({
        signal: 'image_repetition', source: 'deterministic', severity: 'advisory', confidence: repeatedRecently ? 0.78 : 0.7,
        start: image.index, end: image.index + image[0].length, content,
        explanation: repeatedRecently ? '这个完整意象在近期章节已经出现。' : '这个完整意象在本章重复出现。',
        suggestion: '若不是主题回声，保留最有效的一处，其余改为人物动作、物件变化或直接叙述。',
      }))
    }
    seen.set(normalized, priorCount + 1)
  }

  // World-internal panels, written quotes and dialogue may contain motion or
  // parentheses. Narrative emphasis outside those contexts remains reviewable.
  const cornerQuoteMatcher = /「([^」\n]{18,360})」/g
  let cornerQuote: RegExpExecArray | null
  while ((cornerQuote = cornerQuoteMatcher.exec(content))) {
    const inner = cornerQuote[1]
    const prefix = content.slice(Math.max(0, cornerQuote.index - 40), cornerQuote.index)
    if (isDisplayRow(cornerQuote[0]) || /(?:说|问|喊|答|念|写着|写道|记着|记载|显示|提示|面板|屏幕|读到|引文)[^。！？\n]{0,16}$/u.test(prefix)) continue
    const narrationCue = /[（）()]|(?:镜头|画面|转场|那段|过程|一路|拐进|挤着|穿过|进入|走到|来到|门内|屋里)/.test(inner)
    if (!narrationCue) continue
    findings.push(evidenceFinding({
      signal: 'punctuation_misuse', source: 'deterministic', severity: 'warning', confidence: 0.9,
      start: cornerQuote.index, end: cornerQuote.index + cornerQuote[0].length, content,
      explanation: '这段包含转场、画面或动作过程，却被「」整体包裹；「」不能作为叙述段落的视觉强调符号。',
      suggestion: '保留原叙述内容，只移除误用的「」；人物直接说出或逐字引用的内容不改。',
    }))
  }

  const deduplicated = findings.filter((finding, index, all) =>
    all.findIndex((item) => item.signal === finding.signal && item.start === finding.start && item.end === finding.end) === index)
  return {
    metrics: {
      ...(quoteLengthChecks.length ? { quoteLengthChecks } : {}),
      paragraphCount: paragraphs.length,
      sentenceCount: sentences.length,
      medianSentenceChars: Math.round(medianSentenceChars * 10) / 10,
      maxSentenceChars: sentenceLengths.reduce((max, length) => Math.max(max, length), 0),
      dialogueRatio: content.length ? Math.round((dialogueChars / content.length) * 1_000) / 1_000 : 0,
      deterministicSignalCount: deduplicated.length,
      deterministicSignals: [...new Set(deduplicated.map((item) => item.signal))],
    },
    findings: deduplicated.slice(0, 20),
  }
}
