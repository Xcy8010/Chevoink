// Match only the author's direct instruction, never a quote, a generation
// prompt, a request about a character's portrait, or a request for advice.
export function profileAvatarRequest(text: string) {
  if (!text || text.length > 140 || /[\r\n]/u.test(text)) return false
  const phrase = text.trim().normalize('NFKC').replace(/[\s\p{Cf}]/gu, '')
    .replace(/^(?:小墨[,、]?)?(?:请你?|麻烦你?|帮我|替我|给我|我想要?|我要){0,4}/u, '')
    .replace(/[吧啊呀!。~]+$/u, '')
    .replace(/(?:我的?)?(?:(?:启创)?墨域的?)?(?:账号|账户|个人主页|个人资料)?的?(?:个人|公开|用户)?头像/u, '头像')
  if (!phrase.includes('头像')) return false
  const subject = /^(?:就)?(?:把|将|用|拿|选)?(?:我|你)?(?:刚才|刚刚|刚|之前|上次|刚才我|刚才你)?(?:上传|生成|发来|发送|发给你|发给我|发|画|画好|做|选中)?(?:了|过)?的?(?:上面)?(?:上一|这|那)?(?:一?张|幅|个)?(?:图像|图片|照片|相片|画像|图)?$/u
  const assign = /^(.*?)(?:就)?(?:设置成|设置为|设为|设成|设作|改为|改成|换成|换为|用作|作为|做为|当作|当成|做|当)头像$/u.exec(phrase)
  if (assign) return subject.test(assign[1])
  const change = /^(?:把|将)?头像(?:设置成|设置为|设为|设成|改为|改成|换成|换为|就用|用)(.+)$/u.exec(phrase)
  if (change) return subject.test(change[1])
  return /^(?:更换|换|修改|更新|设置)(?:一下|下|个)?头像$/u.test(phrase)
}
