import { describe, expect, it } from 'vitest'
import { creativeRequest } from '../../api/lib/agent/creative-reply.js'

describe('adjacent creative questions', () => {
  it.each([
    ['好的', '作品已保存。要不要先建立全书大纲？', '建立全书大纲'],
    ['可以', '需要我续写第十二章第二节吗？', '续写第十二章第二节'],
    ['行', '是否保存这个人物设定？', '保存这个人物设定'],
    ['好呀', '要整理世界观吗？', '整理世界观'],
    ['好的', '先做封面还是写大纲？', ''],
    ['好的', '写第一章？写第二章？', ''],
    ['好的', '是否删除章节？', ''],
    ['好的', '要发布作品吗？', ''],
    ['好的', '上一章写完了。', ''],
    ['先别写', '要续写第二章吗？', '先别写'],
  ])('%s after %s', (reply, question, expected) => {
    expect(creativeRequest(reply, question)).toBe(expected)
  })
})
