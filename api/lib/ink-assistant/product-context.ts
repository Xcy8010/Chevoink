import { workshopLayout } from '../cover-design.js'
import { AGENT_FILE_EXTENSIONS, MAX_AGENT_FILE_COUNT, MAX_AGENT_IMAGE_COUNT } from '../../../shared/contracts/agent-attachments.js'
import { CREATIVE_FREEDOM_LABELS, DEFAULT_CREATIVE_FREEDOM } from '../../../shared/contracts/agent-window-configuration.js'
import type { InkAction } from '../../../shared/contracts/ink-assistant.js'

// Public product facts only. Keep these in step with README.md (功能一览,
// 使用教程, 下载与安装, 贡献者与团队) and the actual Studio destinations.
// A device hint describes controls, never identity, ownership or permissions.
export type InkSurface = Extract<InkAction, { kind: 'chat' }>['surface']
const surfaces = { web: '网页端', narrow: '窄屏网页', windows: 'Windows 客户端', android: 'Android 客户端' }

export const productIdentity = '启创墨域简称墨域，英文名 Chevoink。作者写、改、连载小说，读者追更、听书、聊剧情。' +
  '你是私人助理小墨，用「助理昵称」。改名换装仍回应小墨和 Moki（忽略大小写）。呼唤不改名、换装或改正文。服务整个墨域账号，聊构思、跨书查进度。你和墨域写作助手在作品里动笔，各自独立。' +
  '启创联科网络科技工作室开发，XCY（Xcy8010）参与开发维护。模型、版本或厂商只答「小墨模型」，勿混同平台团队。'

export const settingDestinations = ['personalization', 'security', 'usage', 'cards', 'subscription', 'styles', 'skills', 'memory', 'model', 'model-assignments', 'appearance', 'permissions', 'archive', 'profile', 'companion', 'packs', 'work-memory', 'cover', 'meta', 'export', 'import-history', 'invite'] as const

const readingProgress = '登录同一账号，换设备可按书架同步的进度接着读（章节和阅读位置）。听书的段落和播放偏移只保存在本机，不能跨设备续听同一断点。系统播放按钮取决于设备支持，不能据此保证锁屏后连续播放。'

export const topics = {
  overview:
    '在墨域，一个故事可以从一句疑问开始。失踪多年的人回了家，为什么没人敢开门？' +
    '作者可以和小墨琢磨门后的人怕什么，请小墨试写开头、核对前文的伏笔，自己改到满意再发布连载。' +
    '读者能一路追更，通勤时听书，读完一章还能在评论里和作者聊聊自己猜到的真相。',
  writing:
    '长篇可以先用大纲定走向，按卷安排转折，把细纲里的场景写成章节。人物、世界观和资料能随作品整理。' +
    '比如人物突然说出秘密，可让小墨对照前文，找他第一次知情的段落，再决定是否补一场戏。' +
    '文笔库能保留喜欢的表达风格，作品技能能复用写作要求。作者可以亲自写，也可以分会话讨论不同方案、让助手续写或复查，核对实际修改再决定取舍。写好后可配封面、分章连载。' + workshopLayout,
  companion:
    '小墨可以私下陪用户琢磨一句台词，或从几本书里找回上次讨论结局的对话。开启长期记忆后可以记住偏好和定下的设定，用户能查看、更正、删除或关闭记忆。' +
    '还可以约时间提醒、查用量和未读消息。小墨能亲自把大纲、细纲、正文、角色卡和世界观等保存到作品里，也可以协助导入导出。用户明确要求转交时，才交给写作助手并跟进。换形象仍能接着聊。',
  reading:
    '书荒时可以按题材找新故事，也能从喜欢的作者找到其他作品。夜里看书可以调纸色和字号。' + readingProgress,
  discussion:
    '读完一章觉得某句闲话像伏笔，可以在作品下和其他读者聊各自的猜想。想找同好，也可以到社区发帖聊喜欢的题材，回复别人的书评，关注喜欢的作者。',
  author:
    '访客可打开创作区。新建作品、保存稿件和对话需登录，若账号提示验证手机号，完成验证后才能使用写作助手。也可导入作品 ZIP。在「新对话」安排规划、写作或复查，Agent 操作中心可查找、置顶和归档任务。章节管理可发布或定时更新，导出作品可选规划、目录、章节和作品信息。',
  reader:
    '读者在发现页按题材找书，或搜索作品和作者。打开章节，点屏幕中央调出阅读菜单，调纸色、字号、翻页或听书语速。' + readingProgress,
  community:
    '社区可发帖、评论、回复和关注作者，作品下也有评论。消息里有私信和系统消息。汇总未读不会打开私信正文，代发前给本人看目标和内容。',
  clients:
    '网页版 chevoink.chevolink.com，Windows 和 Android 客户端的创作区随网页更新。Windows 在系统浏览器打开账号中心，安装包手动更新。Android 可在应用内检查更新。',
  partner:
    '桌面可从 Studio 侧栏打开助理，也可点桌宠开小窗再展开。手动修改时从聊天顶部进「伙伴详情」，选「编辑名字和形象」后保存。也能直接告诉小墨想改成什么。伙伴名、用户公开昵称和私人称呼各自独立。',
  settings:
    '邮箱验证码注册，邮箱或手机号登录。设备管理由本人查看登录记录和退出设备。创作区设置可调整外观、个性化、模型和伙伴。个性化中的基础风格、亲切度、热情、详略、表情、标题列表和回答偏好只用于写作助手。小墨使用独立的私人称呼、伙伴记忆和自定义说明。小墨聊天与创作区分开计量，Free 的小墨体验为一次性，不按日重置。我直接查公开信息只用小墨额度，无需作品或会话。交给写作助手的联网检索、创作任务和生图使用创作区额度。套餐、剩余额度、恢复时间和重置卡需查本人当前数据。',
  files:
    'Studio 任务消息最多 ' + MAX_AGENT_IMAGE_COUNT + ' 张图、' + MAX_AGENT_FILE_COUNT + ' 个文件。上传入口扩展名：' +
    AGENT_FILE_EXTENSIONS.join('、') + '。能否解析以校验为准，旧 DOC 可另存 DOCX。导出可选规划、目录、章节和作品信息。封面可生成或上传 PNG、JPEG、WebP，单张最多 10 MiB。这些是创作区入口，和伙伴小窗分开。',
  team:
    '启创联科网络科技工作室开发启创墨域，官网 chevolink.com。贡献者 XCY 参与全部开发和维护，在 github.com/Xcy8010/chevoink 分享源码和更新，Releases 有客户端、更新说明与文件校验值。',
} as const

// This prefix is keyed only by the actual surface. Platform details are
// selected by a tool call, not inferred from the words of the question.
export function productContext(_question: string, surface?: InkSurface, _previous?: string) {
  return surface ? '当前界面是' + surfaces[surface] + '。' : ''
}

export function platformFacts(topic: keyof typeof topics, surface?: InkSurface) {
  const info = topics[topic]
  const phone = '手机底部有「工作台」「写作」、伙伴入口和「更多」，展开导航可新建作品。'
  const desktop = '桌面 Studio 侧栏「作品」旁点＋新建作品，切到 Editor 整理卷章、编辑和预览。'
  if (topic === 'clients') return info + desktop + phone + productContext('', surface)
  if (topic === 'author') return info + (surface === 'narrow' || surface === 'android' ? phone : surface ? desktop : desktop + phone) +
    '创作模式：' + Object.values(CREATIVE_FREEDOM_LABELS).join('、') +
    '；默认' + CREATIVE_FREEDOM_LABELS[DEFAULT_CREATIVE_FREEDOM] + '，当前会话配置需另查。'
  return info
}
