import type { InkAction } from '../../../shared/contracts/ink-assistant.js'

// Public product facts only. Keep these in step with README.md (功能一览,
// 使用教程, 下载与安装, 贡献者与团队) and the actual Studio destinations.
// A device hint describes controls, never identity, ownership or permissions.
export type InkSurface = Extract<InkAction, { kind: 'chat' }>['surface']
const surfaces = { web: '网页端', narrow: '窄屏网页', windows: 'Windows 客户端', android: 'Android 客户端' }

export const productIdentity = '你是启创墨域（Chevoink）的账号级私人助理小墨，跨作品服务。自称用「助理昵称」，用户随时能改名，改后也认小墨。' +
  '平台由启创联科网络科技工作室开发，贡献者 XCY（GitHub 用户 Xcy8010）参与全部开发和维护。' +
  '问你的模型、版本或厂商时只用产品名「小墨模型」。分清平台团队与模型提供方，逐项自然回答所问。'

const topics = {
  author: [/作者|作品|创作|写作|会话|任务|Studio|Editor|章节|细纲|大纲|建书|导入|发书|发布|导出|文笔|技能/iu,
    '作者验证手机后进入创作区。Studio 侧栏「作品」旁点＋新建作品，也可导入作品 ZIP。在「新对话」交办规划、写作或复查，Agent 操作中心可查找、置顶和归档任务。左上角切到 Editor 整理卷章、编辑和预览，章节管理可发布或定时更新。'],
  reader: [/读者|找书|看书|书架|发现页|阅读|听书|朗读|翻页|追更/u,
    '读者在发现页按题材找书，或搜索作品和作者。打开章节，点屏幕中央调出阅读菜单，调纸色、字号、翻页或听书语速。加入书架后可换设备接着读。'],
  community: [/社区|帖子|发帖|评论|私信|通知|站内|动态|关注|收藏|互动/u,
    '社区可发帖、评论、回复和关注作者，作品下也有评论。消息里有私信和系统消息。汇总未读不会打开私信正文，代发前给本人看目标和内容。'],
  clients: [/客户端|各端|不同端|多端|桌面端|浏览器|界面|网页|电脑|手机|移动端|安卓|平板|安装|更新版本|下载|切换面板|web|android|windows|macOS|iOS/iu,
    '网页版 chevoink.chevolink.com，Windows 和 Android 客户端共用网页创作区。手机菜单有「工作台」「写作」「卷章」「作品技能」等入口。Windows 在系统浏览器打开账号中心，安装包手动更新。Android 可在应用内检查更新。'],
  partner: [/给你(?:改|换|取)|(?:你|小墨|伙伴|助理)的?(?:昵称|名字|名称|形象|改名)|改名|桌宠|小窗|伙伴设置|伙伴详情/u,
    'Studio 侧栏可打开助理，点桌宠可开小窗再展开全屏。聊天顶部点伙伴名，进「伙伴详情」选「编辑名字和形象」，修改伙伴名称后保存。和用户公开昵称、你对用户的称呼分开。'],
  settings: [/设置|权限|安全|登录|注册|套餐|用量|账号|帐号|个性化|记忆|授权/u,
    '可用邮箱验证码注册，邮箱或手机号登录。设备管理由本人查看登录记录和退出设备。创作区设置调整外观、个性化和伙伴。聊天和创作区分开计量，查当前资料和用量看本次站内结果。'],
  files: [/附件|格式|导入|上传|备份|导出|封面|图片/u,
    'Studio 任务消息最多 6 张图、3 个文件，支持 TXT、Markdown、PDF 和 DOCX。旧 DOC 可另存 DOCX。导出可选规划、目录、章节和作品信息。封面可生成或上传 PNG、JPEG、WebP，单张最多 10 MiB。这些是创作区入口，和伙伴小窗分开。'],
  team: [/源码|开源|贡献者|GitHub|开发者|官网|工作室|团队|制作人|XCY|contributors?|developers?/iu,
    '工作室围绕作者创作和读者阅读体验完善产品，官网 chevolink.com。XCY 在 github.com/Xcy8010/chevoink 分享源码和更新，Releases 有客户端、更新说明与文件校验值。'],
} as const

const overview = /(?:启创墨域|Chevoink|墨域|你们平台|这个平台|这个网站|这款软件|你们的产品|新用户|不同用户)/iu
const broad = /(?:什么|功能|介绍|能做|用途|干嘛|使用|做啥|特色|入门|开始|新用户|不同用户|能.{0,8}做什么)/u
function select(text: string) {
  const selected = Object.values(topics).filter(([pattern]) => pattern.test(text))
  if (overview.test(text) && broad.test(text) && !selected.some(t => t === topics.author || t === topics.reader) &&
      (!selected.length || /不同用户|新用户|各端|不同端|多端|平台功能|能做什么|分别|全面/u.test(text))) {
    selected.push(topics.author, topics.reader, topics.community, topics.clients)
  }
  return selected
}

export function productContext(question: string, surface?: InkSurface, previous?: string) {
  const destination = surface ? '当前界面是' + surfaces[surface] + '。' : ''
  const text = question.normalize('NFKC').trim()
  if (/翻译|改写|台词|故事里|代码示例|润色|续写/u.test(text)) return destination
  const follow = text.length <= 30 && /^(?:那|还有|然后|换成|在哪里|怎么|具体|入口|要怎么|能详细|再说说|详细|展开|多说|接着|继续介绍)|呢[?。!]*$/u.test(text)
  if (!follow && !overview.test(text) && !/如何|怎么|怎样|介绍|在哪|哪里|哪儿|什么|功能|入口|支持|哪些|用法|教程|步骤|找不到|能否|可以吗|可以做|能做|下载|区别|哪个|为什么|能不能|有没有|最多|多少|谁|限制|使用|[?]/u.test(text)) return destination
  const matched = new Set(select(text))
  if (follow && previous && matched.size < 2) {
    for (const topic of select(previous.slice(-200))) matched.add(topic)
  }
  return destination + [...matched].slice(0, 4).map(([, copy]) => copy).join('')
}
