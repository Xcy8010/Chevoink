import { describe, expect, it } from 'vitest'

import {
  CHECKPOINT_BUDGET_SLICE,
  CHECKPOINT_MAX_COMPACTIONS,
  CHECKPOINT_MAX_RESUMES,
  CHECKPOINT_TURN_SLICE,
  evaluateCheckpoint,
  resolveManualResumeGrant,
  resolveRunTokenBudget,
} from '../../api/lib/agent/checkpoint.js'
import { createRepeatDetector } from '../../api/lib/agent/repeat-detect.js'
import { toolSignature, ToolAdmissionGuard } from '../../api/lib/agent/tool-signature.js'
import { createProtocolRecoveryGuard, emptyResponseRecoveryOutputTokens, isContinuationRequest, promisesFurtherAction, requiresNextChapterDelivery, unfinishedPlanAfterRead } from '../../api/lib/agent/completion-guard.js'

it('distinguishes a plan after verified lookups from an optional suggestion, a receipt or a corrective answer', () => {
  const search = { role: 'assistant' as const, content: '衔接没有问题。现在把新信息补进档案，另核对货栈的名字。',
    toolCalls: [{ id: 'a', name: 'memory_search', arguments: '{}' }, { id: 'b', name: 'chapter_read', arguments: '{}' }] }
  const read = { role: 'tool' as const, toolCallId: 'a', content: '结果', verifiedRead: true as const }
  const second = { ...read, toolCallId: 'b' }
  const plan = '船主的档案里加一句他欠了租金，学徒的档案里更新他对账目的误会；卷一进展也补一句。'
  const history = [search, read, second]
  expect(unfinishedPlanAfterRead(history, plan)).toBe(true)
  expect(unfinishedPlanAfterRead(history, '给船主的档案补入欠款期限。')).toBe(true)
  expect(unfinishedPlanAfterRead([{ ...search, content: '我先看看旧记录。' }, read, second], plan)).toBe(false)
  expect(unfinishedPlanAfterRead([search, read], plan)).toBe(false)
  expect(unfinishedPlanAfterRead([search, read, read], plan)).toBe(false)
  expect(unfinishedPlanAfterRead([search, read, { ...second, verifiedRead: undefined }], plan)).toBe(false)
  expect(unfinishedPlanAfterRead([{ ...search, content: '建议更新内容。' }, read, second], plan)).toBe(false)
  expect(unfinishedPlanAfterRead([{ ...search, content: '对照前文。' }, read, { ...second, content: search.content }], plan)).toBe(false)
  expect(unfinishedPlanAfterRead([...history, { role: 'system', content: '请核实原目标' }], plan)).toBe(false)
  for (const answer of ['档案已经更新。', '更新了租金。', '暂时无法更新档案。', '建议补一句。', '需要我更新吗？', '“档案里补一句。”', '本章已交付。']) {
    expect(unfinishedPlanAfterRead(history, answer), answer).toBe(false)
  }
})

it('strictly increases truncated output within declared capacity and actual remaining context', () => {
  expect(emptyResponseRecoveryOutputTokens(8192, undefined, 128000)).toBe(16384)
  expect(emptyResponseRecoveryOutputTokens(16384, undefined, 128000)).toBe(32768)
  expect(emptyResponseRecoveryOutputTokens(32768, undefined, 128000)).toBe(65536)
  expect(emptyResponseRecoveryOutputTokens(65536, undefined, 128000)).toBe(121600)
  expect(emptyResponseRecoveryOutputTokens(8192, 393216, 128000)).toBe(16384)
  expect(emptyResponseRecoveryOutputTokens(8192, 16000, 128000)).toBe(16000)
  expect(emptyResponseRecoveryOutputTokens(8192, 8192, 128000)).toBeNull()
  expect(emptyResponseRecoveryOutputTokens(16384, undefined, 128000, 100000)).toBe(21600)
  expect(emptyResponseRecoveryOutputTokens(8192, undefined, 128000, 113408)).toBeNull()
  expect(emptyResponseRecoveryOutputTokens(65536, 393216, 128000, 70000)).toBeNull()
})

it('invalidates stale report reads independently of write admission and progress', () => {
  const guard = new ToolAdmissionGuard(), signature = toolSignature('chapter_bridge_get', '{"compilationId":"c"}')
  const read = guard.key(signature, true), write = guard.key('write:same-input', false)
  guard.record(read, 'old candidate', false)
  guard.record(write, 'already written', false)
  guard.invalidateStateReads()
  expect(guard.previous(guard.key(signature, true))).toBeUndefined()
  expect(guard.previous(guard.key('write:same-input', false))).toBe('already written')
  guard.record(guard.key(signature, true), 'new candidate after a failed check', false)
  expect(guard.previous(guard.key(signature, true))).toBe('new candidate after a failed check')
})

it('requires actual chapter delivery only for explicit next-chapter instructions, not default write intent', () => {
  for (const goal of ['写下一章', '帮我写下一章', '请继续写下一章。', '续写下一章']) expect(requiresNextChapterDelivery([goal])).toBe(true)
  for (const goal of ['告诉我原因', '不要写下一章', '写下一章之前先告诉我计划', '为什么没有写下一章', '分析这本小说']) expect(requiresNextChapterDelivery([goal])).toBe(false)
})

it('仅明确执行当前未完成待办时继承原任务，询问或假勾选不授予续跑', () => {
  for (const prompt of ['把待办没完成的都完成', '请把当前待办清单里未完成的任务全部做完。', '待办未完成项继续完成']) expect(isContinuationRequest(prompt), prompt).toBe(true)
  for (const prompt of ['为啥里面还有31章的任务', '为什么待办没标完成', '把所有待办标记完成', '取消未完成待办', '把其他任务待办完成', '写下一章', '待办未完成项都完成，然后删除旧章节']) expect(isContinuationRequest(prompt), prompt).toBe(false)
})

describe('protocol recovery budgets', () => {
  it('replays the incident: invalid / native / invalid / native / invalid is not a consecutive failure', () => {
    const guard = createProtocolRecoveryGuard()
    expect(guard.observe(false, true)).toBe('retry')
    expect(guard.observe(true, false)).toBe('continue')
    expect(guard.observe(false, true)).toBe('retry')
    expect(guard.observe(true, false)).toBe('continue')
    expect(guard.observe(false, true)).toBe('retry')
  })
  it('still stops three consecutive invalid responses; prose does not reset the streak', () => {
    const guard = createProtocolRecoveryGuard()
    expect(guard.observe(false, true)).toBe('retry')
    expect(guard.observe(false, false)).toBe('continue')
    expect(guard.observe(false, true)).toBe('retry')
    expect(guard.observe(false, true)).toBe('stop')
  })
  it('successful calls never refill the total correction budget', () => {
    const guard = createProtocolRecoveryGuard()
    for (let i = 0; i < 6; i++) {
      expect(guard.observe(false, true)).toBe('retry')
      guard.observe(true, false)
    }
    expect(guard.observe(false, true)).toBe('stop')
    expect(createProtocolRecoveryGuard().observe(false, true)).toBe('retry')
  })
})

describe('plan/18 P0：工具调用签名', () => {
  it('同工具同参数：键顺序不同仍同签名', () => {
    expect(toolSignature('chapter_write', '{"chapterId":"c1","content":"正文"}'))
      .toBe(toolSignature('chapter_write', '{"content":"正文","chapterId":"c1"}'))
  })

  it('不同工具或不同参数：签名不同', () => {
    expect(toolSignature('chapter_write', '{"chapterId":"c1"}'))
      .not.toBe(toolSignature('chapter_append', '{"chapterId":"c1"}'))
    expect(toolSignature('chapter_write', '{"chapterId":"c1"}'))
      .not.toBe(toolSignature('chapter_write', '{"chapterId":"c2"}'))
  })

  it('长正文结尾不同就是不同参数，不能误杀真实修订', () => {
    const base = '他抬起头，看见远处的灯塔在雾里明灭。'.repeat(20)
    expect(toolSignature('chapter_write', JSON.stringify({ chapterId: 'c1', content: base })))
      .not.toBe(toolSignature('chapter_write', JSON.stringify({ chapterId: 'c1', content: `${base}结尾多了一句。` })))
  })

  it('前 200 字符不同：签名不同（正常连续写作不误判）', () => {
    expect(toolSignature('chapter_append', JSON.stringify({ content: `第一段${'甲'.repeat(300)}` })))
      .not.toBe(toolSignature('chapter_append', JSON.stringify({ content: `第二段${'甲'.repeat(300)}` })))
  })

  it('参数不是合法 JSON：按截断原文参与哈希，不抛错', () => {
    expect(toolSignature('chapter_write', '{broken json')).toMatch(/^chapter_write:/)
    expect(toolSignature('chapter_write', null)).toMatch(/^chapter_write:/)
  })
})

describe('plan/18 P1：信道重复检测器', () => {
  const sentence = '这是一段被复读机反复输出的固定文本内容用来触发重复检测器命中。'

  it('同一段 50 字块在窗口内出现 3 次即命中', () => {
    const gram = sentence.padEnd(50, '字').slice(0, 50)
    // 间隔填充非重复内容（恰好 50 字保持 gram 对齐），模拟流式真实形态
    const fillerA = '下一段完全不同的正常叙述内容用来填充窗口'.padEnd(50, '甲').slice(0, 50)
    const fillerB = '又一段全新的正常内容继续推进剧情不重复'.padEnd(50, '乙').slice(0, 50)
    const detector = createRepeatDetector()
    detector.push(gram)
    detector.push(fillerA)
    expect(detector.push(gram)).toBeNull() // 第二次出现还不够
    detector.push(fillerB)
    expect(detector.push(gram)).toBe(gram) // 第三次命中
  })

  it('正常不重复文本不命中', () => {
    const detector = createRepeatDetector()
    let hit: string | null = null
    for (let index = 0; index < 40; index++) {
      hit = detector.push(`第${index}段完全不同的正文内容，讲述剧情推进${'细节'.repeat(20)}`.slice(0, 50))
      if (hit) break
    }
    expect(hit).toBeNull()
  })

  it('空白占比过高的块不参与计数（换行列表不误报）', () => {
    const detector = createRepeatDetector()
    const whitespaceGram = '\n\n\n\n\n\n\n\n\n\n标题\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n'
    let hit: string | null = null
    for (let index = 0; index < 6; index++) hit = detector.push(whitespaceGram)
    expect(hit).toBeNull()
  })

  it('同一 gram 只报一次；窗口滑出后计数衰减', () => {
    const detector = createRepeatDetector(200, 50, 3) // 窗口只留 4 个 gram，便于验证滑出
    const gram = sentence.padEnd(50, '字').slice(0, 50)
    detector.push(gram)
    detector.push(gram)
    expect(detector.push(gram)).toBe(gram)
    expect(detector.push(gram)).toBeNull() // 同一 gram 去重，不重复上报
    // 用不重复内容（50 字对齐）把窗口冲干净，再喂 2 次不应命中（旧计数已滑出）
    for (let index = 0; index < 10; index++) detector.push(`全新内容${index}号段落`.padEnd(50, `填${index}`).slice(0, 50))
    detector.push(gram)
    expect(detector.push(gram)).toBeNull()
  })
})

describe('historical checkpoint progress without effective default caps', () => {
  const baseInput = {
    todoLeft: 3,
    writeProgress: 5,
    writeBaseline: 2,
    resumeCount: 0,
    compactionCount: 0,
    elapsedMs: 30 * 60_000,
    longWallClockLimitMs: 180 * 60_000,
  }

  it('四条件全满足：允许续跑', () => {
    expect(evaluateCheckpoint(baseInput).ok).toBe(true)
  })

  it('条件 a：待办全部完成不续跑', () => {
    expect(evaluateCheckpoint({ ...baseInput, todoLeft: 0 }).ok).toBe(false)
  })

  it('29 R08: pending execution can continue without todos, but a completed task cannot', () => {
    expect(evaluateCheckpoint({ ...baseInput, todoLeft: 0, taskPending: true }).ok).toBe(true)
    expect(evaluateCheckpoint({ ...baseInput, taskPending: false }).ok).toBe(false)
  })

  it('29 R08: new read evidence counts, repeated observations do not', () => {
    const readOnly = { ...baseInput, taskPending: true, todoLeft: 0, writeProgress: 0, writeBaseline: 0, readProgress: 2, readBaseline: 1 }
    expect(evaluateCheckpoint(readOnly).ok).toBe(true)
    expect(evaluateCheckpoint({ ...readOnly, readBaseline: 2 }).ok).toBe(false)
    expect(evaluateCheckpoint({ ...readOnly, usedTokens: 500, tokenCeiling: 500 }).ok).toBe(true)
    expect(evaluateCheckpoint({ ...readOnly, resumeCount: CHECKPOINT_MAX_RESUMES }).ok).toBe(true)
  })

  it('条件 b（compaction 防 loop）：区间无新写类进展不续跑', () => {
    expect(evaluateCheckpoint({ ...baseInput, writeProgress: 2, writeBaseline: 2 }).ok).toBe(false)
  })

  it('stored resume and compaction ceilings do not stop meaningful work', () => {
    expect(evaluateCheckpoint({ ...baseInput, resumeCount: CHECKPOINT_MAX_RESUMES }).ok).toBe(true)
    expect(evaluateCheckpoint({ ...baseInput, compactionCount: CHECKPOINT_MAX_COMPACTIONS }).ok).toBe(true)
  })

  it('stored elapsed ceiling does not stop meaningful work', () => {
    expect(evaluateCheckpoint({ ...baseInput, elapsedMs: 181 * 60_000 }).ok).toBe(true)
  })

  it('切片常量：预算片 200 万、轮次片 50', () => {
    expect(CHECKPOINT_BUDGET_SLICE).toBe(2_000_000)
    expect(CHECKPOINT_TURN_SLICE).toBe(50)
  })

  it('stored cumulative ceiling does not stop meaningful work', () => {
    expect(evaluateCheckpoint({ ...baseInput, usedTokens: 5_000_000, tokenCeiling: 5_000_000 }).ok).toBe(true)
  })

  it('手动续跑：未命中预算/轮次边界不消耗名额', () => {
    expect(resolveManualResumeGrant({ taskTokens: 100, runTokenBudget: 500, turnsUsed: 3, maxTurns: 100,
      manualResumeCount: 0, maxManualResumes: 2 })).toBeNull()
  })

  it('resume preserves usage without allocating another slice', () => {
    expect(resolveManualResumeGrant({ taskTokens: 5_006_003, runTokenBudget: 5_000_000, turnsUsed: 75, maxTurns: 300,
      manualResumeCount: 0, maxManualResumes: 2 }))
      .toBeNull()
  })

  it('resume does not enforce old default renewal counters', () => {
    expect(resolveManualResumeGrant({ taskTokens: 100, runTokenBudget: 500, turnsUsed: 300, maxTurns: 300,
      manualResumeCount: 2, maxManualResumes: 2 }))
      .toBeNull()
  })
})

describe('same-state admission and continuation', () => {
  it('hashes array tails and deep fields without truncation', () => {
    const array = Array.from({ length: 20 }, () => '相同')
    expect(toolSignature('write', JSON.stringify([...array, '甲']))).not.toBe(toolSignature('write', JSON.stringify([...array, '乙'])))
    expect(toolSignature('write', '{"a":{"b":{"c":{"d":{"e":"甲"}}}}}')).not.toBe(toolSignature('write', '{"a":{"b":{"c":{"d":{"e":"乙"}}}}}'))
  })
  it('blocks nonconsecutive duplicates but invalidates reads after a real write', () => {
    const guard = new ToolAdmissionGuard()
    const read = guard.key('read', true)
    guard.record(read, 'r1', false)
    guard.record('other', 'other result', false)
    expect(guard.previous(guard.key('read', true))).toBe('r1')
    guard.record('write', 'r2', true)
    expect(guard.previous(guard.key('read', true))).toBeUndefined()
    expect(guard.previous(guard.key('write', false))).toBe('r2')
  })
  it('recognizes a pure continue instruction, not a fresh request or a question about continuing', () => {
    for (const text of ['继续', '继续任务', '继续执行当前任务', '请接着处理这个工作。', '请继续完成之前的任务。', '继续执行', '接着完成剩余工作']) expect(isContinuationRequest(text), text).toBe(true)
    for (const text of ['继续写一个新故事', '继续任务并修改第四章', '继续其他任务', '为什么不能继续？', '不要继续', '解释继续按钮']) expect(isContinuationRequest(text), text).toBe(false)
    expect(promisesFurtherAction('第七章仍为空，先写入正文。')).toBe(true)
    expect(promisesFurtherAction('我先翻一下第十五章《朱衣查房》的细纲，再回读第十四章结尾，确认章末接续的位置。')).toBe(true)
    expect(promisesFurtherAction('我先翻开那本旧书。')).toBe(false)
    expect(promisesFurtherAction('第七章已完成落库与校验。')).toBe(false)
  })
  it('ends on optional advice but retains actual execution promises in mixed replies', () => {
    for (const text of ['下一步建议补齐大纲。', '下一步可以考虑修订人物档案。', '建议先检查人物关系，再补齐大纲。', '如果继续创作，可以先写正文。', '第一章已完成。下一步建议完善封面和标签。',
      '需要我先检查下一章的衔接吗？', '- **下一步** 要不要我先写正文？']) {
      expect(promisesFurtherAction(text), text).toBe(false)
    }
    for (const text of ['下一步建议完善封面，我现在先修订正文。', '第一章已完成，接下来我会检查第二章。', '建议稍后再看，我马上写入正文。',
      '我现在先检查第二章，需要我再写第三章吗？', '我会先检查第一卷，要先写正文，还是先补齐细纲？']) {
      expect(promisesFurtherAction(text), text).toBe(true)
    }
  })
  it('does not turn a literal activity line into a promise to execute another round', () => {
    const literal = '<activity-title>接下来我会检查正文</activity-title>'
    expect(promisesFurtherAction(literal)).toBe(false)
    expect(promisesFurtherAction(`${literal}\n接下来我会检查正文。`)).toBe(true)
    expect(promisesFurtherAction('如示例 `' + literal + '`')).toBe(false)
    expect(promisesFurtherAction('    ' + literal)).toBe(false)
    expect(promisesFurtherAction('> ' + literal.replaceAll('<', '&lt;').replaceAll('>', '&gt;'))).toBe(false)
    expect(promisesFurtherAction('接下来我会检查这条标记 `' + literal + '`')).toBe(true)
  })
})

describe('internal token budget compatibility is storage-only', () => {
  const DEFAULT_BUDGET = 2_000_000
  const CEILING = 5_000_000

  it('missing internal input uses positive storage compatibility', () => {
    expect(resolveRunTokenBudget(undefined, DEFAULT_BUDGET, CEILING)).toBe(500)
    expect(resolveRunTokenBudget(null, DEFAULT_BUDGET, CEILING)).toBe(500)
  })

  it('internal values cannot create human opt-in limits', () => {
    expect(resolveRunTokenBudget(3_500_000, DEFAULT_BUDGET, CEILING)).toBe(500)
    expect(resolveRunTokenBudget(99_999_999, DEFAULT_BUDGET, CEILING)).toBe(500)
  })

  it('small internal values are not effective limits', () => {
    expect(resolveRunTokenBudget(800_000, DEFAULT_BUDGET, CEILING)).toBe(500)
    expect(resolveRunTokenBudget(1, DEFAULT_BUDGET, CEILING)).toBe(500)
  })
})
