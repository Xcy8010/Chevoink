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
          '进入创作中心，打开或新建作品。在同一部作品里管理大纲、人物和章节，打开任务窗口请墨域写作助手协助写作。',
        ],
      },
      {
        id: 'philosophy',
        heading: '给墨域写作助手一个具体任务',
        paragraphs: [
          '先说清要处理哪部作品、哪一章，再描述希望交付的结果。例如「读第二章，指出两处叙述视角变化，并给出修改建议」。',
        ],
      },
      {
        id: 'workspaces',
        heading: '阅读与个人账户',
        paragraphs: [
          '想找书时打开「发现」或「榜单」，从作品目录进入阅读器。「社区」用于发帖和交流；账户中心可查看个人资料、我的发布和创作活动。',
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
    summary: '从讨论到交稿，学会指定修改范围、核对保存版本、查看人类感检查和恢复任务。',
    sections: [
      {
        id: 'conversation',
        heading: '开始对话',
        paragraphs: [
          '在创作区打开作品，告诉墨域写作助手要参考什么、希望读者有什么感受，以及结果放在哪里。执行中也可以在原对话里补充要求。',
        ],
        bullets: [
          '只讨论思路　“想两个能让掌柜改口的理由，比较哪一个更可信。只在聊天里回答，先别动正文。”',
          '写入章节　“接着第二章结尾，把争执写进第三章，约 900 字。让学徒凭手艺扳回一局。”',
          '只改选区　先在正文里选中文字，再说“只改选中的这段争执。保留事实和结局，让两个人说话各有自己的打算。”',
        ],
      },
      {
        id: 'tools',
        heading: '查看写入结果与人类感检查',
        paragraphs: [
          '正文逐字出现时看到的是预览。点开写入记录，核对章节和保存结果，再打开该章读一遍。看到“预览中断，未保存”时，以编辑器里的已保存内容为准。',
          '可以说“先读全书大纲和上一章，写下一章细纲，保存到计划，先不写正文”。如果只想讨论，补一句“只在聊天里回答”。',
          '墨域写作助手整理材料时，最近一项操作可能仍有动效，文字汇报后也可能显示“正在思考”。等待期间可以切到别的章节。回到作品树的「计划」核对标题、关联章节和最后一场，确认细纲是否写全。',
          'High 创作会为推理和写入留出更多空间。简单查阅可能使用较低推理强度。一次任务可能分几次请求，用量请查看实际记录。若任务暂停，先检查已经保存的部分，再从原对话继续。',
          '同一项工作可能分段完成。进度行显示工具状态，聊天里的说明来自墨域写作助手。要确认修改了哪里，请查看对应的操作记录。遇到待确认的变更，先读差异再决定。',
        ],
        bullets: [
          '想先拿到意见，可以说“对第三章当前保存稿做人类感检查。找出人物说话像同一个人的地方，引用原句并说明原因，先不改稿。”要查人物何时得知秘密，可以再请墨域写作助手对照前两章检查衔接。',
          '展开检查记录，核对报告针对哪一章、哪一版。技能已启用或正文已保存，都不能说明检查已经完成。改稿后，旧报告只能说明旧稿的情况。',
          '即便报告没有发现问题，也值得读一遍关键转折。比如对方为什么让步，现场的证据能否排除其他解释？',
        ],
      },
      {
        id: 'resume',
        heading: '中断与续跑',
        paragraphs: [
          '连接中断时，任务可能仍在运行。先恢复网络，回到原对话查看状态和最后一次保存结果。若仍在执行，请等待同步，避免重复发送整条写作要求。',
          '任务明确显示暂停时，按提示处理额度或缺失信息，再在原任务里点击「继续」。如果任务已完成但需要修改，指出章节和具体段落即可。',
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
          '先核对本地草稿和服务器版本的时间、字数和差异。想两份都留时，点「保留为独立副本 (.md)」，打开下载的文件确认内容完整，再清除本地草稿。',
          '「恢复所选草稿」会替换标题、简介和正文，保留当前发布状态和可见范围。「丢弃旧草稿」只清除所选本地版本，确认后无法撤销。',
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
    summary: '查看墨域写作助手准备执行的操作和已经写入的内容。',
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
          '在当前任务里回答墨域写作助手的提问，例如人物动机或下一场戏的选择。需要先查看正文时，可以打开章节再回到任务。',
        ],
      },
    ],
  },
  {
    key: 'skills',
    group: '创作中心',
    title: '知识集与技能',
    summary: '选择作品技能，从自己的样章学习文笔，核对本次任务实际采用的写法。',
    sections: [
      {
        id: 'what-is-skill',
        heading: '什么是技能',
        paragraphs: [
          '技能告诉墨域写作助手在构思、写作、修订或审查时关注什么。启用后，适合当前任务的技能才会被选用。要核对效果，可以比较改稿前后的同一段对白，看看遮住名字后还能否认出说话人。',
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
        heading: '管理技能与学习文笔',
        paragraphs: [
          '创作区技能面板负责日常开关与编辑；账户中心「我的发布 → 技能」汇总展示你在全部作品上传与生成的技能。',
          '打开作品的技能面板，切换到「文笔库」。若文笔库已关闭，在更多设置中开启「在本作品使用文笔库」。选择「学习文笔」，添加自己的原文，确认输入框里选中的模型后再开始。',
          '学习时原文会分段发送给所选模型。内置模型按实际用量消耗创作额度，自定义模型的费用由服务商决定。学习会提炼写法，不会重写已有章节或重新训练模型。',
          '作品还没选过文笔时，新学的文笔会自动应用。已有文笔时会保留原选择，请核对正在使用的文笔。可以先让墨域写作助手在聊天里试写一段，再决定是否写进作品。',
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
          '先找到已有的人物或设定记录，说明变化发生在哪一章、谁已经知道。比如“第五章结束时只有师父知道货被调包。更新师父的记录，别让徒弟提前知道。”再核对下一章里两个人各自做了什么。',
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
    title: '创作额度与计费',
    summary: '了解套餐周期、创作活动和付款记录。',
    sections: [
      {
        id: 'what',
        heading: '创作额度',
        paragraphs: [
          '墨域写作助手使用平台模型时会消耗创作额度。账户中心和创作区设置中的「使用情况」会显示套餐剩余比例，以及奖励与已购额度的合计余额。',
        ],
      },
      {
        id: 'reset',
        heading: '每日额度',
        paragraphs: [
          '公测额度的下一次重置时间显示在用量页；奖励与已购额度合并列出。',
        ],
      },
      {
        id: 'records',
        heading: '记录查询',
        paragraphs: [
          '打开「分析」查看近期创作活动。Token 反映模型处理的文本量，不能直接换算成套餐剩余比例。',
        ],
      },
      {
        id: 'billing',
        heading: '计费规则',
        paragraphs: [
          '平台根据模型、输入、缓存命中和输出的实际用量结算，任务开始时可能暂时预留额度。自定义模型费用由服务商收取。打开「我的账单」可核对付款时间、方式和金额。',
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
          '在「使用情况」查看奖励与已购额度的合计余额。在邀请页面核对邀请进度。',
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
          '打开套餐页面核对当前权益。用量页列出本账户的套餐剩余比例、额度和使用记录。',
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
          '先回到原对话，确认任务状态和已保存的章节。连接中断时后台可能仍在处理，先不要重复提交。只有任务显示暂停，才按提示解决问题并点击「继续」。',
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
          '在任务的模型菜单查看可用模型和当前选择。更换前可在用量页面查看近期创作活动，比较实际写作效果。',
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
          '在使用情况中查看创作活动，在账单中查看付款记录。',
          '社区新增话题页与互动消息汇总。',
        ],
      },
      {
        id: 'v1',
        heading: '开放注册',
        bullets: [
          '创作中心、阅读器、社区与账户中心上线。',
          '提供免费创作套餐。',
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
export function getAccountDocs(publicBetaEnabled: boolean | undefined, overrides: Record<string, HelpDocument> = {}, formal = false): DocEntry[] {
  const protectedSections = policyProtectedHelpSections
  const docs = DOCS.map(doc => {
    const override = overrides[doc.key]
    if (formal && (['credits','plan','invite'].includes(doc.key) || /公测|每日额度|[0-9][,0-9.]*\s*credits/i.test(JSON.stringify(override) ?? ''))) return doc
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
  if (publicBetaEnabled && !formal) return docs
  const membershipTerms = {
    paragraphs: [
      '新账户默认使用 Free。Plus、Pro 和 Ultra 均按月订阅。付费套餐到期时，如果没有已安排的下一期，账户会回到 Free。',
      '每期按北京时间计算，取起算时间的下月同日与满 30 天中较晚的时间。如果下个月没有同一天，先按当月最后一天计算。比如从 2027 年 1 月 31 日 10:00 起算一期，会在 3 月 2 日 10:00 到期。',
    ],
    bullets: [
      '新购与到期后重购。付款确认后立即启用所选套餐，到期时间从本次付款时刻起算。新套餐提供完整周额度，首次实际扣用套餐额度的请求确认后开启周周期。',
      '升级。按新套餐全价收费。付款确认后立即切换到更高档，原套餐在升级时结束，剩余时间不叠加，已付订阅费不自动抵扣或退回。新套餐从本次付款时刻起算，周额度恢复至新套餐的 100%。如果重新计算会缩短已预付的有效期，需先核对原期限。奖励与已购额度可以继续使用。',
      '同档续费。可随时多次续费，包括到期前的最后 15 分钟。到期前付清，从当前到期时间顺延一期，保留本周剩余用量和原重置时间。到期时或之后付清，按重新购买计算。以微信确认的付款时间为准。',
      '降档。当前套餐可用到原到期时刻，较低档位从该时刻生效，并按同一规则计算到期时间。若先续费当前套餐，已安排的降档会随到期时间顺延。已有待生效的套餐变更时，先核对原订单。',
    ],
  }
  return docs.map(doc => ({
    ...doc,
    sections: doc.sections.filter(section => !( !formal && doc.key === 'credits' && section.id === 'reset')).map(section => {
      if (formal && doc.key === 'credits' && section.id === 'billing') return {
        ...section, paragraphs: [...membershipTerms.paragraphs, ...(section.paragraphs ?? [])], bullets: membershipTerms.bullets,
      }
      if (formal && doc.key === 'credits' && section.id === 'reset') return {
        ...section,
        heading: '额度周期',
        paragraphs: [
          'Free 额度按自然月更新。付费套餐的周额度在首次实际扣用套餐额度后确认开启，从该次请求发起时刻起算七天。打开页面、使用自定义模型，或请求失败且未扣用套餐额度，都不启动周周期。未用完的套餐额度不结转，重置时间以「使用情况」为准。',
          '管理员常规重置会恢复本期套餐额度，保留原重置时间。Limited reset 适用于付费套餐，恢复周额度后，下一次实际扣用套餐额度时重新开始七天周期。订阅到期时间仍按已付期限计算。',
          '套餐限额用完后，自动先使用奖励，再使用已购额度。只要还有可用额度，平台模型就可以继续使用。「额度」显示奖励与已购额度的合计余额，两者均独立于套餐周期。',
        ],
      }
      if (formal && doc.key === 'plan' && section.id === 'beta') return {
        ...section,
        heading: '套餐与订阅规则',
        paragraphs: [...membershipTerms.paragraphs,
          '付款详情可查看预计生效和到期时间。查看付款详情不会扣款，以页面显示的可用付款方式为准。',
          '使用微信支付时，电脑网页和桌面客户端可用手机微信扫码。微信内打开网页可调用微信收银台。手机浏览器或 App 可复制账单链接，在微信打开并登录同一账号。支付宝暂未开放。',
          '点击「购买」后，请在 15 分钟内付款。可在「我的账单」继续付款或确认取消。再次购买同一商品并确认前往付款，原订单重新计时 15 分钟。更换商品需先确认取消原订单。',
          '已取消或超时未付款的订单会从账单移除。如提示正在核对，请勿重复付款。需要帮助时，可在付款详情点击「联系客服」并提供墨域订单号。',
          '申请退款。打开「我的账单」，选择已付款记录，点击「申请退款」。勾选一个或多个原因，或选「其他」填写说明。核对订单后提交。我们会在 24 小时内处理申请。打开原账单，点击「查看退款申请进度」。显示「已退款」或「退款失败」后，点击「查看退款申请结果」查看退款金额或失败原因。审核通过后原路退款，到账时间以支付渠道为准。',
          '退款金额。管理员可审核全额退款，或按本笔套餐实付金额乘以申请时本期剩余时间占比计算，四舍五入到分。退款成功后撤销本笔对应权益。额度包、期限不明或涉及其他已购权益的订单需人工核对。',
        ],
        bullets: membershipTerms.bullets,
      }
      if (doc.key === 'quick-start' && section.id === 'register') return {
        ...section, paragraphs: ['在登录或注册页面选择可用的验证方式。注册成功后自动开通免费版套餐，可在账户中心核对权益。'],
      }
      if (doc.key === 'plan' && section.id === 'beta') return { ...section, heading: '免费版套餐' }
      if (doc.key === 'faq' && section.id === 'credits-out') return {
        ...section, paragraphs: ['打开用量明细查看套餐剩余比例和奖励与已购额度的合计余额，额度可用后回到原任务继续。'],
      }
      return section
    }),
  }))
}
