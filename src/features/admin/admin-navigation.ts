import { allowedShortcut, shortcuts, type Shortcut } from '../../../shared/contracts/admin-workbench.js'

type Page = { to: string; label: string; keywords: string }
function page(to: Shortcut, keywords: string): Page {
  return { to, label: shortcuts[to], keywords }
}
export const adminNavigation = [
  {
    label: '用户与服务',
    items: [
      page('/admin/users', '账号 用户管理 权益 套餐 资格 封禁 测试员'),
      page('/admin/orders', '付款 交易 退款 订单管理'),
      page('/admin/feedback', '建议 反馈 处理'),
    ],
  },
  {
    label: '内容与社区',
    items: [
      page('/admin/novels', '下架 章节 恢复'),
      page('/admin/posts', '社区帖子 社区管理'),
      page('/admin/governance', '治理工作台 申诉 投诉 案件 安全 异常使用 通知'),
    ],
  },
  {
    label: '创作与模型',
    items: [
      page('/admin/creation-records', '创作记录 运行 任务 工具 导入 统计'),
      page('/admin/ink-runs', '伙伴 领养 对话 工具调用 额度与成本 任务联动 记忆管理 异常记录 运行统计'),
      page('/admin/models', '模型中心 协议 Search Fetch 供应商 模型与用量 渠道'),
      page('/admin/tokens', '用量与运行 成本 Token 余额 缓存 对账'),
    ],
  },
  {
    label: '站点与系统',
    items: [
      page('/admin/site-settings', '站点设置 名称 Logo 页脚 导航'),
      page('/admin/email', '邮件 投递 模板 回执'),
      page('/admin/app-releases', '发布 版本 灰度 稳定 测试'),
      page('/admin/logs', '日志 管理员 审计'),
    ],
  },
]
export const sections: Record<string, [string, string][]> = {
  '/admin/users': [
    ['/admin/users', '用户'],
    ['/admin/credits', '额度与套餐'],
    ['/admin/governance/restrictions', '账号限制'],
  ],
  '/admin/posts': [
    ['/admin/posts', '帖子'],
    ['/admin/comments', '评论'],
  ],
  '/admin/site-settings': [
    ['/admin/site-settings', '站点资料'],
    ['/admin/content', '公告与帮助政策'],
  ],
  '/admin/creation-records': [
    ['/admin/creation-records', '创作记录'],
    ['/admin/evals', '写作对比评测'],
    ['/admin/craft', '素材与授权'],
  ],
  '/admin/governance': [
    ['/admin/governance', '案件列表'],
    ['/admin/governance/safety', '安全复核'],
    ['/admin/messages', '消息核查'],
    ['/admin/governance/mail', '通知记录'],
  ],
}
export const adminPages: Page[] = [
  { to: '/admin', label: '工作台', keywords: '总览 待办 趋势' },
  ...adminNavigation.flatMap((g) => g.items),
  page('/admin/credits', 'Credits 权益 额度 赠送 扣减 全局政策 重置'),
  page('/admin/comments', '社区评论'),
  page('/admin/content', '帮助 政策 服务条款 隐私协议'),
  page('/admin/evals', '创作盲评'),
  page('/admin/craft', '合法文笔库 技法'),
  { to: '/admin/settings', label: '账户安全', keywords: '管理员安全 密码 手机' },
  { to: '/admin/messages', label: '消息核查', keywords: '消息审核 私信 稽核' },
  { to: '/admin/governance/restrictions', label: '账号限制', keywords: '处罚管理 使用限制' },
  { to: '/admin/governance/safety', label: '安全复核', keywords: '风险核查 安全事件' },
  { to: '/admin/governance/mail', label: '通知记录', keywords: '事务通知 投递' },
  page('/admin?category=failure', '排查 失败'),
  page('/admin/orders?tab=refunds', '退款申请'),
  page('/admin/tokens?tab=calls', '调用记录'),
  { to: '/admin/tokens?tab=health', label: '调用异常', keywords: '健康 服务监测' },
]
export function searchAdminPages(query: string, superAdmin = true) {
  const term = query.trim().toLowerCase()
  return adminPages.filter(
    (p) =>
      (!Object.prototype.hasOwnProperty.call(shortcuts, p.to) || allowedShortcut(p.to, superAdmin)) &&
      (p.label + ' ' + p.keywords).toLowerCase().includes(term),
  )
}
export function adminCurrentPage(pathname: string) {
  return (
    [...adminPages]
      .sort((a, b) => b.to.length - a.to.length)
      .find((p) => pathname === p.to || pathname.startsWith(p.to + '/')) ?? adminPages[0]
  )
}
export function sectionFor(path: string) {
  return Object.keys(sections).find((key) => sections[key].some(([p]) => path === p)) ?? path
}
