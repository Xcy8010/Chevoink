import { policyProtectedHelpSections, type HelpDocument } from '../../../shared/contracts/site-content'
export type DocSection = {
  id: string
  heading: string
  paragraphs?: string[]
  bullets?: string[]
}

export type DocEntry = {
  key: string
  group: string
  title: string
  summary: string
  sections: DocSection[]
}

/** 账户中心文档：只写产品能力与使用方式，不涉及模型标识、密钥与内部实现 */
export const DOCS: DocEntry[] = [
  {
    key: 'what-is',
    group: '产品概述',
    title: '什么是启创墨域',
    summary: '从创作、阅读或社区开始，找到自己的工作区。',
    sections: [
      {
        id: 'positioning',
        heading: '创作者能做什么',
        paragraphs: [
          '进入创作中心，打开或新建作品。在同一部作品里管理大纲、人物和章节，打开任务窗口请小墨协助写作。',
        ],
      },
      {
        id: 'philosophy',
        heading: '给小墨一个具体任务',
        paragraphs: [
          '先说清要处理哪部作品、哪一章，再描述希望交付的结果。例如「读第二章，指出两处叙述视角变化，并给出修改建议」。',
        ],
      },
      {
        id: 'workspaces',
        heading: '阅读与个人账户',
        paragraphs: [
          '想找书时打开「发现」或「榜单」，从作品目录进入阅读器。「社区」用于发帖和交流；账户中心可查看个人资料、我的发布和 Credits 用量。',
        ],
      },
    ],
  },
  {
    key: 'quick-start',
    group: '产品概述',
    title: '快速入门',
    summary: '从创建作品到检查第一章，按顺序完成第一次创作。',
    sections: [
      {
        id: 'register',
        heading: '注册与登录',
        paragraphs: [
          '支持手机号验证码与邮箱两种注册登录方式。注册成功后自动开通公测版套餐，立即获得每日公测额度，无需付费与绑卡。',
        ],
      },
      {
        id: 'first-novel',
        heading: '创建第一部作品',
        paragraphs: [
          '打开「创作中心」，选择新建作品，填写书名和简介。已有作品可从作品列表进入，继续维护原来的卷章和任务。',
        ],
      },
      {
        id: 'first-chapter',
        heading: '写下第一章',
        paragraphs: [
          '在支持模式切换的工作台中，打开左上角的模式菜单，选择 Editor。从作品目录选中章节，即可编辑正文、查看预览。',
          '在作品中打开章节编辑器自行起稿，也可以在任务窗口输入「写第一章，写到主角第一次见到来信人为止」。',
          '完成后打开对应章节校对正文。在章节设置里核对发布状态、可见范围及定时时间，再确认发布。',
        ],
      },
    ],
  },
  {
    key: 'writing-agent',
    group: '创作中心',
    title: '写作 Agent',
    summary: '在作品里发起任务、查看工具结果，或在暂停后继续。',
    sections: [
      {
        id: 'conversation',
        heading: '开始对话',
        paragraphs: [
          '在创作工作台打开作品，选择 Studio，按对话组织写作任务。打开作品的任务窗口，说明要写、改或检查的具体章节。任务运行中可以补充要求或提问；小墨在当前对话中接收消息。',
        ],
      },
      {
        id: 'tools',
        heading: '读懂工具状态',
        paragraphs: [
          '点开工具记录可查看它处理的对象和结果。写作结束后打开对应章节核对正文；遇到待确认操作时，先阅读变更内容再决定。',
        ],
      },
      {
        id: 'resume',
        heading: '中断与续跑',
        paragraphs: [
          '暂停后，在原任务里点击「继续」或发送「继续」。如果页面提示连接、额度或输入有问题，先按该提示处理，再回到原任务。',
        ],
      },
    ],
  },
  {
    key: 'multi-window',
    group: '创作中心',
    title: '多窗口协作',
    summary: '让多个任务分别处理不同目标，再回到主任务检查结果。',
    sections: [
      {
        id: 'why',
        heading: '什么时候分开处理',
        paragraphs: [
          '同一部作品可以同时有多个任务。比如一个任务整理前情，另一个任务拟下一章大纲，切换任务时留意当前作品名和任务标题。',
        ],
      },
      {
        id: 'how',
        heading: '分配任务',
        paragraphs: [
          '为了让每个任务有明确范围，请写清章节、参考资料、是否要改正文，以及完成后交付什么。可在任务列表切回先前的对话。',
        ],
      },
      {
        id: 'review',
        heading: '核对交付',
        paragraphs: [
          '先阅读完成说明，再打开目标章节或资料核对。如果只需改一章，在负责这一章的任务里说明修改范围。',
        ],
      },
    ],
  },
  {
    key: 'novel-structure',
    group: '创作中心',
    title: '作品与卷章结构',
    summary: '整理卷和章节，管理草稿、定时发布与可见范围。',
    sections: [
      {
        id: 'hierarchy',
        heading: '卷与章节',
        paragraphs: [
          '在作品目录中选择卷和章节。整理长篇时可以按故事阶段分卷，给章节起容易辨认的标题。',
        ],
      },
      {
        id: 'chapter-states',
        heading: '章节状态与发布',
        paragraphs: [
          '在章节设置中核对状态。写作中可保留为草稿，准备连载时选择发布，或选择定时并填写上架时间。',
        ],
      },
      {
        id: 'visibility',
        heading: '可见范围',
        paragraphs: [
          '发布状态和可见范围分别设置。如果读者找不到章节，先核对是否已上架，再核对作品和章节的可见范围。',
        ],
      },
    ],
  },
  {
    key: 'approval',
    group: '创作中心',
    title: '审批与变更审查',
    summary: '查看小墨准备执行的操作和已经写入的内容。',
    sections: [
      {
        id: 'why-approval',
        heading: '遇到确认提示',
        paragraphs: [
          '查看操作影响的作品、章节和内容。如果只想要建议，可以在消息里写明「只给修改建议」。',
        ],
      },
      {
        id: 'changeset',
        heading: '检查实际改动',
        paragraphs: [
          '工具记录显示操作结果。打开对应章节对照原要求；界面提供变更审查时，可查看差异后决定是否接受。',
        ],
      },
      {
        id: 'auto',
        heading: '回答任务中的提问',
        paragraphs: [
          '在当前任务里回答小墨的提问，例如人物动机或下一场戏的选择。需要先查看正文时，可以打开章节再回到任务。',
        ],
      },
    ],
  },
  {
    key: 'skills',
    group: '创作中心',
    title: '知识集与技能',
    summary: '用技能把你的写作方法论沉淀下来，让 Agent 按你的方式写。',
    sections: [
      {
        id: 'what-is-skill',
        heading: '什么是技能',
        paragraphs: [
          '技能是可复用的写作方法论：触发条件 + 阶段指令（规划 / 写作 / 修改 / 审查等）。启用后 Agent 会按任务自动召回匹配的技能，不需要每次重复叮嘱。',
          '除了平台内置技能，每部作品可以挂载自己的自定义技能，互不干扰。',
        ],
      },
      {
        id: 'create',
        heading: '创建与导入',
        bullets: [
          '在创作区技能面板点「新建」，填写名称、描述、触发短语与各阶段指令。',
          '也可以直接对 Agent 说「为我创建一个……技能」，由它整理草稿，核对后再决定是否启用。',
          '支持导入第三方开源技能，需声明许可证（MIT、Apache-2.0、CC0 等）。',
        ],
      },
      {
        id: 'lifecycle',
        heading: '状态与版本',
        paragraphs: [
          '技能有草稿、测试中、已启用、已弃用、已隔离五种状态：草稿与测试中的技能只在测试任务里生效，启用后才参与正式召回；审核不通过的技能会被隔离并告知原因。',
          '每次修改产生新版本，可以锁定某个版本使用，再根据需要选择版本。',
        ],
      },
      {
        id: 'manage',
        heading: '在哪里管理',
        paragraphs: [
          '创作区技能面板负责日常开关与编辑；账户中心「我的发布 → 技能」汇总展示你在全部作品上传与生成的技能。',
        ],
      },
    ],
  },
  {
    key: 'tasks',
    group: '创作中心',
    title: '任务与对话管理',
    summary: '查找旧任务，在当前对话继续修改，或为新的写法开分支。',
    sections: [
      {
        id: 'task-list',
        heading: '回到上次对话',
        paragraphs: [
          '在作品的任务列表中找到原任务，打开对话查看已完成的操作。如果仍有未完成的工作，可在同一任务里继续。',
        ],
      },
      {
        id: 'branch',
        heading: '尝试另一种写法',
        paragraphs: [
          '从任务菜单新建分支，给分支一个容易区分的目标。例如原任务修订正文，新分支只讨论另一种结局。',
        ],
      },
      {
        id: 'delete',
        heading: '整理任务',
        paragraphs: [
          '在操作菜单中核对目标任务，再按提示归档或删除。任务中的对话和作品里的正式章节可以分别打开检查。',
        ],
      },
    ],
  },
  {
    key: 'memory',
    group: '创作中心',
    title: '作品记忆与设定',
    summary: '用人物、设定与剧情记录帮助后续章节保持连贯。',
    sections: [
      {
        id: 'what',
        heading: '记录哪些信息',
        paragraphs: [
          '人物关系、世界规则、时间线和未回收的伏笔，都可以作为后续写作的参考。新任务开始前，明确指出与本章有关的设定。',
        ],
      },
      {
        id: 'maintain',
        heading: '设定变了怎么办',
        paragraphs: [
          '先更新对应资料，再说明从哪一章起采用新设定。可以请小墨查找与新设定冲突的段落，逐处核对。',
        ],
      },
    ],
  },
  {
    key: 'cover',
    group: '创作中心',
    title: 'AI 封面',
    summary: '在创作区查看封面候选，并选择作品要使用的图片。',
    sections: [
      {
        id: 'generate',
        heading: '生成候选',
        paragraphs: [
          '在作品中说明书名、题材、画面元素和需要避开的内容，生成后逐张查看候选图。',
        ],
      },
      {
        id: 'apply',
        heading: '使用封面',
        paragraphs: [
          '确认选中的候选图，再执行应用封面。预览候选时可返回比较；应用后到作品详情检查实际显示效果。',
        ],
      },
    ],
  },
  {
    key: 'reader',
    group: '阅读与社区',
    title: '阅读器',
    summary: '从作品目录进入正文，调整阅读样式、添加笔记或听书。',
    sections: [
      {
        id: 'immersive',
        heading: '打开阅读器',
        paragraphs: [
          '打开作品详情，从目录选择章节。在阅读器里调整字号、行距和主题；在手机上可按自己的习惯选择翻页方式。',
        ],
      },
      {
        id: 'notes',
        heading: '划线与讨论',
        paragraphs: [
          '选中一段正文可以划线、记笔记。想公开讨论某个情节时，可在段评或章末评论中回复，发出前核对所在章节。',
        ],
      },
      {
        id: 'tts',
        heading: '听书',
        paragraphs: [
          '在阅读器打开听书控件，选择音色并播放。可在控件中暂停、调整播放设置，或用目录跳至其他章节。',
        ],
      },
    ],
  },
  {
    key: 'community',
    group: '阅读与社区',
    title: '社区互动',
    summary: '发布讨论、进入话题，查看回复与消息。',
    sections: [
      {
        id: 'posts',
        heading: '发帖与话题',
        paragraphs: [
          '在社区创建讨论，填写正文并选择相关话题。已发内容可在账户中心的「我的发布」中查看。',
        ],
      },
      {
        id: 'interact',
        heading: '找到回复',
        paragraphs: [
          '在帖子详情查看评论并回复。想查看收到的互动或私信，可打开「消息」并进入对应对话。',
        ],
      },
    ],
  },
  {
    key: 'discover',
    group: '阅读与社区',
    title: '发现、搜索与榜单',
    summary: '通过分类、榜单和关键词寻找作品。',
    sections: [
      {
        id: 'discover',
        heading: '从分类找书',
        paragraphs: [
          '在「发现」浏览作品并使用筛选条件。打开作品卡片，可查看简介和章节目录。',
        ],
      },
      {
        id: 'rankings',
        heading: '在榜单浏览',
        paragraphs: [
          '打开「榜单」切换榜单类型，再进入感兴趣的作品。',
        ],
      },
      {
        id: 'search',
        heading: '按关键词搜索',
        paragraphs: [
          '在搜索页输入书名、作者或相关关键词。结果较少时，试用较短的书名或人名。',
        ],
      },
    ],
  },
  {
    key: 'credits',
    group: '账户与额度',
    title: 'Credits 额度',
    summary: '查看可用 Credits、奖励额度和每笔用量记录。',
    sections: [
      {
        id: 'what',
        heading: '什么是 Credits',
        paragraphs: [
          'Credits 用于记录平台功能的额度消耗。打开账户中心的用量明细，可以查看余额与具体调用记录。',
        ],
      },
      {
        id: 'reset',
        heading: '每日额度',
        paragraphs: [
          '公测额度的下一次重置时间显示在用量页；奖励额度单独列出。',
        ],
      },
      {
        id: 'records',
        heading: '记录查询',
        paragraphs: [
          '在「用量明细」按已使用或已获得筛选记录，对照发生时间、用途与额度变化。模型用量和其他操作在列表中分别标注。',
        ],
      },
      {
        id: 'billing',
        heading: '月度账单',
        paragraphs: [
          '打开「我的账单」，按月份核对已使用和已获得的额度。需要核对单笔记录时，返回用量明细按发生时间查找。',
        ],
      },
    ],
  },
  {
    key: 'invite',
    group: '账户与额度',
    title: '邀请奖励',
    summary: '找到个人邀请链接，核对奖励到账记录。',
    sections: [
      {
        id: 'how',
        heading: '如何邀请',
        paragraphs: [
          '在账户中心打开邀请入口，复制自己的邀请链接发给好友。邀请条件与奖励以弹窗当时展示的说明为准。',
        ],
      },
      {
        id: 'reward',
        heading: '核对奖励',
        paragraphs: [
          '在「用量明细」选择「已获得」，按好友注册时间查找邀请奖励。',
        ],
      },
    ],
  },
  {
    key: 'plan',
    group: '账户与额度',
    title: '套餐说明',
    summary: '查看当前套餐和账户可用的额度。',
    sections: [
      {
        id: 'beta',
        heading: '公测版套餐',
        paragraphs: [
          '打开套餐页面核对当前权益。用量页列出本账户的可用额度、奖励额度和使用记录。',
        ],
      },
      {
        id: 'future',
        heading: '在哪里看调整',
        paragraphs: [
          '套餐页显示当前权益。如需了解产品更新，可在「应用版本」查看当前版本的新增功能、改进和修复。',
        ],
      },
    ],
  },
  {
    key: 'custom-models',
    group: '账户与额度',
    title: '自定义模型（BYOK）',
    summary: '管理服务商模型或本地连接器，在作品任务中选择模型。',
    sections: [
      {
        id: 'what',
        heading: '什么时候使用自定义模型',
        paragraphs: [
          '如果已配置兼容的模型服务，可将它添加至自定义模型列表。打开作品的模型菜单，选择本次任务要使用的模型。',
        ],
      },
      {
        id: 'config',
        heading: '填写连接信息',
        paragraphs: [
          '在自定义模型设置中选择服务商，填写服务地址、模型名称及页面要求的凭据。使用本地连接器时，下载连接配置并在对应电脑上完成连接。',
        ],
      },
      {
        id: 'security',
        heading: '保护密钥',
        paragraphs: [
          '服务商密钥只应填写在模型配置指定的位置。使用本地连接器时，在电脑上的连接配置中填写所需密钥；分享截图或反馈问题时请遮住凭据。',
        ],
      },
    ],
  },
  {
    key: 'settings',
    group: '账户与额度',
    title: '设置与主题',
    summary: '调整个人偏好，管理账号验证，并找到 Windows 和 Android 客户端。',
    sections: [
      {
        id: 'appearance',
        heading: '显示与阅读',
        paragraphs: [
          '在设置中调整外观；阅读正文时，可在阅读器内调整字号、行距和主题。调整后打开一章看看效果。',
        ],
      },
      {
        id: 'preferences',
        heading: '账号设置与客户端下载',
        paragraphs: [
          '在「设置」里打开账号安全、隐私或设备管理。邮件偏好可在账户中心的个人资料中查看。',
          '在支持下载的网页端打开设置里的客户端下载入口。Windows 页面提供可用的 x64 安装包，手机端可选择 Android 下载。已安装客户端可在设置中查看版本或更新入口。',
        ],
      },
    ],
  },
  {
    key: 'privacy',
    group: '账户与额度',
    title: '隐私与数据',
    summary: '管理个人资料的可见范围与作品发布状态。',
    sections: [
      {
        id: 'dimensions',
        heading: '谁能看到我的资料',
        paragraphs: [
          '在设置的「隐私」中分别调整关注、粉丝、喜欢和回复等项目的可见范围。修改一项时，其余项目保留各自的选择。',
        ],
      },
      {
        id: 'content-visibility',
        heading: '作品与社区内容',
        paragraphs: [
          '资料隐私和章节发布各有入口。要调整章节的可见范围，请打开作品的章节设置；要管理自己发布的讨论，请打开「我的发布」。',
        ],
      },
      {
        id: 'data',
        heading: '删除前检查',
        paragraphs: [
          '先核对作品、章节或帖子名称。需要保留的正文请先另存，再阅读删除提示里的影响范围。',
        ],
      },
    ],
  },
  {
    key: 'faq',
    group: '帮助',
    title: '常见问题',
    summary: '查找账户验证、任务恢复、模型选择与发布问题的处理办法。',
    sections: [
      {
        id: 'credits-out',
        heading: '额度用完了怎么办',
        paragraphs: [
          '打开用量明细查看剩余额度、奖励和下一次重置时间。额度可用后，回到原任务继续。',
        ],
      },
      {
        id: 'agent-stop',
        heading: 'Agent 中断了怎么恢复',
        paragraphs: [
          '先读任务窗口的状态提示。网络恢复或额度可用后，在原任务里点击「继续」；要补充要求也可以直接发消息。',
        ],
      },
      {
        id: 'security',
        heading: '如何验证邮箱、手机号或修改密码',
        paragraphs: [
          '登录后，在「设置 → 账号安全 → 邮箱」填写地址，输入收到的验证码即可验证。账号已有邮箱时，可以验证原地址。已验证的邮箱可用于登录和找回密码。',
          '收不到验证码时，请确认邮箱地址正确，并查看垃圾邮件。发送倒计时结束后可重新获取验证码。',
          '你也可以在「账号安全」验证手机号或修改密码。修改密码时输入当前密码。如果忘记了密码，可用已验证的邮箱或手机号接收验证码。',
        ],
      },
      {
        id: 'delete',
        heading: '如何删除作品或帖子',
        paragraphs: [
          '作品在创作中心的作品管理里删除；帖子在详情页删除。删除后不可恢复，请谨慎操作。',
        ],
      },
      {
        id: 'model-choose',
        heading: '如何选择模型',
        paragraphs: [
          '在任务的模型菜单查看可用模型和当前选择。更换前可在用量页面查看最近同类任务的消耗，比较实际写作效果。',
        ],
      },
      {
        id: 'publish-review',
        heading: '发布后在哪里核对',
        paragraphs: [
          '在「我的发布」查看作品和讨论的状态。章节需在创作区单独核对发布状态、定时时间与可见范围。',
        ],
      },
    ],
  },
  {
    key: 'changelog',
    group: '帮助',
    title: '更新日志',
    summary: '了解最新功能发布与改进。',
    sections: [
      {
        id: 'v3',
        heading: 'Agent 3.5 与多窗口协作',
        bullets: [
          '写作 Agent 升级任务窗口内核，支持派生子窗口并行写章。',
          '新增中断续跑协作：异常终止后一键继续，自动驱动子窗口续跑。',
          '正文与思考信道全流式清洗，运行过程不再泄漏内部协议词汇。',
        ],
      },
      {
        id: 'v2',
        heading: '阅读器听书与账户中心',
        bullets: [
          '阅读器新增听书能力，支持连续章节播放。',
          '账户中心改版：个人信息、用量明细、我的发布（讨论 / 作品 / 技能）、我的账单、价格与文档同屏可达，侧栏支持折叠。',
          'Credits 记录按模型档位展示名称，账单按自然月汇总。',
          '社区新增话题页与互动消息汇总。',
        ],
      },
      {
        id: 'v1',
        heading: '公测上线',
        bullets: [
          '创作中心、阅读器、社区与账户中心上线。',
          '公测版套餐开放，注册即享每日额度。',
        ],
      },
    ],
  },
]

export const DOC_GROUPS = DOCS.reduce<string[]>((groups, doc) => {
  if (!groups.includes(doc.group)) groups.push(doc.group)
  return groups
}, [])

/** Current policy claims are conditional; historical release notes stay intact. */
export function getAccountDocs(publicBetaEnabled: boolean | undefined, overrides: Record<string, HelpDocument> = {}): DocEntry[] {
  const protectedSections = policyProtectedHelpSections
  const docs = DOCS.map(doc => {
    const override = overrides[doc.key]
    if (!override) return doc
    // Live policy facts continue to come from the product policy below.
    const protectedIds = protectedSections[doc.key] ?? []
    return {...doc, ...override, sections: doc.sections.map(section => protectedIds.includes(section.id) ? section : override.sections.find(item => item.id === section.id) ?? section)}
  })
  if (publicBetaEnabled === undefined) {
    return docs.map(doc => ({
      ...doc,
      sections: doc.sections.filter(section => !protectedSections[doc.key]?.includes(section.id)),
    }))
  }
  if (publicBetaEnabled) return docs
  return docs.map(doc => ({
    ...doc,
    sections: doc.sections.filter(section => !(doc.key === 'credits' && section.id === 'reset')).map(section => {
      if (doc.key === 'quick-start' && section.id === 'register') return {
        ...section, paragraphs: ['在登录或注册页面选择可用的验证方式。注册成功后自动开通免费版套餐，可在账户中心核对权益。'],
      }
      if (doc.key === 'plan' && section.id === 'beta') return { ...section, heading: '免费版套餐' }
      if (doc.key === 'faq' && section.id === 'credits-out') return {
        ...section, paragraphs: ['打开用量明细查看可用额度和奖励记录，额度可用后回到原任务继续。'],
      }
      return section
    }),
  }))
}
