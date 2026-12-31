import { AGENT_CONTEXT_WINDOW_TOKENS } from '../../shared/agent-context-window.js'
import dotenv from 'dotenv'

// DOTENV_PATH：测试等场景指向独立 env 文件，
// 避免测试进程以 override:true 误读开发 .env（覆盖注入变量/误连开发库）
// Vitest setup has already loaded and validated the isolated environment.
// Reloading with override:true could replace the validated CI database URL.
if (process.env.VITEST !== 'true') {
  dotenv.config({ path: process.env.DOTENV_PATH ?? '.env', override: true })
}

function parsePositiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback
  }

  return parsed
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback
  }

  return value === 'true'
}

function parseCsv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function isConfigured(value: string | undefined): boolean {
  return Boolean(value && value !== 'replace_me')
}

function parseReasoningEffort(value: string | undefined): 'low' | 'high' | 'max' {
  return value === 'low' || value === 'max' ? value : 'high'
}

const appEnv = process.env.APP_ENV ?? 'development'
const ttsProvider = process.env.TTS_PROVIDER?.trim() || (appEnv === 'production' ? 'local' : 'edge')

export const env = {
  yunshuAdminAccessTokenFile: process.env.YUNSHU_ADMIN_ACCESS_TOKEN_FILE ?? '',
  yunshuAdminAccessToken: process.env.YUNSHU_ADMIN_ACCESS_TOKEN ?? '',
  agentGoalEnabled: parseBoolean(process.env.AGENT_GOAL_ENABLED, false),
  inkBackgroundReviewEnabled: parseBoolean(process.env.INK_BACKGROUND_REVIEW_ENABLED, true),
  appName: process.env.APP_NAME ?? '启创墨域',
  appEnv,
  port: parsePositiveNumber(process.env.APP_PORT, 3001),
  inkPushPublicKey: process.env.INK_PUSH_PUBLIC_KEY?.trim() ?? '',
  inkPushPrivateKey: process.env.INK_PUSH_PRIVATE_KEY?.trim() ?? '',
  inkPushSubject: process.env.INK_PUSH_SUBJECT?.trim() ?? '',
  webUrl: process.env.APP_WEB_URL ?? 'http://localhost:5173',
  serverUrl: process.env.APP_SERVER_URL ?? 'http://localhost:3001',
  databaseUrl: process.env.DATABASE_URL ?? '',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  authAccessTokenExpiresIn: process.env.AUTH_ACCESS_TOKEN_EXPIRES_IN ?? '15m',
  authRefreshTokenExpiresIn: process.env.AUTH_REFRESH_TOKEN_EXPIRES_IN ?? '30d',
  authForegroundActivityOrigin: process.env.AUTH_FOREGROUND_ACTIVITY_ORIGIN?.trim() ?? '',
  authSessionSecret: process.env.AUTH_SESSION_SECRET ?? '',
  modelConfigEncryptionKey: process.env.MODEL_CONFIG_ENCRYPTION_KEY ?? '',
  authCookieDomain: process.env.AUTH_COOKIE_DOMAIN ?? '',
  authCookieSecure: parseBoolean(process.env.AUTH_COOKIE_SECURE, false),
  accountEmailAuthEnabled: parseBoolean(process.env.ACCOUNT_EMAIL_AUTH_ENABLED, false),
  adminEmailMockEnabled: appEnv === 'development' && process.env.NODE_ENV !== 'production' && process.env.ADMIN_EMAIL_MODE === 'mock',
  adminEmailTencentEnabled: (appEnv === 'production' || (appEnv === 'development' && process.env.NODE_ENV !== 'production')) && process.env.ADMIN_EMAIL_MODE === 'tencent',
  adminEmailTencentSecretId: process.env.ADMIN_EMAIL_TENCENT_SECRET_ID ?? '',
  adminEmailTencentSecretKey: process.env.ADMIN_EMAIL_TENCENT_SECRET_KEY ?? '',
  adminEmailTencentCredentialSource: process.env.ADMIN_EMAIL_TENCENT_CREDENTIAL_SOURCE?.trim() || 'dedicated',
  adminEmailTencentFrom: process.env.ADMIN_EMAIL_TENCENT_FROM_ADDRESS?.trim().toLowerCase() ?? '',
  adminEmailTencentReplyTo: process.env.ADMIN_EMAIL_TENCENT_REPLY_TO?.trim().toLowerCase() ?? '',
  adminEmailTencentTemplateId: Number(process.env.ADMIN_EMAIL_TENCENT_TEMPLATE_ID ?? ''),
  adminEmailTencentReturnTemplateId: Number(process.env.ADMIN_EMAIL_TENCENT_RETURN_TEMPLATE_ID ?? ''),
  adminEmailTencentRecipientScope: process.env.ADMIN_EMAIL_TENCENT_RECIPIENT_SCOPE?.trim() || 'allowlist',
  adminEmailTencentRecipients: parseCsv(process.env.ADMIN_EMAIL_TENCENT_ALLOWED_RECIPIENTS).map(email => email.toLowerCase()),
  accountEmailAuthTestRecipient: process.env.ACCOUNT_EMAIL_AUTH_TEST_RECIPIENT?.trim().toLowerCase() ?? '',
  emailTencentSecretId: process.env.EMAIL_TENCENT_SECRET_ID ?? '',
  emailTencentSecretKey: process.env.EMAIL_TENCENT_SECRET_KEY ?? '',
  emailTencentRegion: process.env.EMAIL_TENCENT_REGION?.trim() ?? '',
  emailTencentFromAddress: process.env.EMAIL_TENCENT_FROM_ADDRESS?.trim() ?? '',
  emailTencentTemplateId: Number(process.env.EMAIL_TENCENT_TEMPLATE_ID ?? ''),
  emailCodeExpireMinutes: Number(process.env.EMAIL_CODE_EXPIRE_MINUTES ?? ''),
  smsTencentSecretIdConfigured: isConfigured(process.env.SMS_TENCENT_SECRET_ID),
  smsTencentSecretId: process.env.SMS_TENCENT_SECRET_ID ?? '',
  smsTencentSecretKeyConfigured: isConfigured(process.env.SMS_TENCENT_SECRET_KEY),
  smsTencentSecretKey: process.env.SMS_TENCENT_SECRET_KEY ?? '',
  smsTencentRegion: process.env.SMS_TENCENT_REGION ?? 'ap-guangzhou',
  smsTencentSdkAppIdConfigured: isConfigured(process.env.SMS_TENCENT_SDK_APP_ID),
  smsTencentSdkAppId: process.env.SMS_TENCENT_SDK_APP_ID ?? '',
  smsTencentSignNameConfigured: isConfigured(process.env.SMS_TENCENT_SIGN_NAME),
  smsTencentSignName: process.env.SMS_TENCENT_SIGN_NAME ?? '',
  smsTencentTemplateIdAuthConfigured: isConfigured(process.env.SMS_TENCENT_TEMPLATE_ID_AUTH),
  smsTencentTemplateIdAuth: process.env.SMS_TENCENT_TEMPLATE_ID_AUTH ?? '',
  smsCodeLength: parsePositiveNumber(process.env.SMS_CODE_LENGTH, 6),
  smsCodeExpiresInSeconds: parsePositiveNumber(process.env.SMS_CODE_EXPIRES_IN_SECONDS, 300),
  smsCodeCooldownSeconds: parsePositiveNumber(process.env.SMS_CODE_COOLDOWN_SECONDS, 60),
  smsCodeHourlyLimit: parsePositiveNumber(process.env.SMS_CODE_HOURLY_LIMIT, 5),
  aiTextProvider: process.env.AI_TEXT_PROVIDER ?? 'deepseek',
  aiTextBaseUrl: process.env.AI_TEXT_BASE_URL ?? 'https://api.deepseek.com',
  aiTextApiKeyConfigured: isConfigured(process.env.AI_TEXT_API_KEY),
  aiTextApiKey: process.env.AI_TEXT_API_KEY ?? '',
  aiTextModel: process.env.AI_TEXT_MODEL ?? 'deepseek-v4-flash',
  // 思考强度（DeepSeek 思考模式 reasoning_effort：low/high/max）：默认 high 兼顾周到与成本，
  // low 考虑不周、max 过度思考浪费 token，均可经环境变量调整
  aiReasoningEffort: parseReasoningEffort(process.env.AI_REASONING_EFFORT),
  aiTextContextMaxTokens: parsePositiveNumber(process.env.AI_TEXT_CONTEXT_MAX_TOKENS, 1000000),
  aiTextContextSoftLimit: parsePositiveNumber(process.env.AI_TEXT_CONTEXT_SOFT_LIMIT, 700000),
  aiTextContextCompressLevel1: parsePositiveNumber(
    process.env.AI_TEXT_CONTEXT_COMPRESS_LEVEL1,
    850000,
  ),
  aiTextContextCompressLevel2: parsePositiveNumber(
    process.env.AI_TEXT_CONTEXT_COMPRESS_LEVEL2,
    950000,
  ),
  // 单次文本调用等待上限：连续性/质量评审需要思考型模型足够余量；
  // 挂死连接由 aiTextStreamIdleMs 兜底，不再依赖缩短总时限
  aiTextTimeoutMs: parsePositiveNumber(process.env.AI_TEXT_TIMEOUT_MS, 240000),
  // 流式响应 chunk 间最大静默：超过视为网关挂死，主动中止并释放并发（区别于整次调用的总时限）
  aiTextStreamIdleMs: parsePositiveNumber(process.env.AI_TEXT_STREAM_IDLE_MS, 90000),
  // 单次调用的默认输出预算，并非模型容量或作者设置的任务限制。
  // 思考与正文共享预算；主循环可在确认截断后按同一预算更新请求、上下文和费用预留。
  aiTextMaxOutputTokens: parsePositiveNumber(process.env.AI_TEXT_MAX_OUTPUT_TOKENS, 8192),
  aiTextOutputLimitExplicit: Boolean(process.env.AI_TEXT_MAX_OUTPUT_TOKENS?.trim()),
  // 视觉推理旁路（Agent view_image 工具）：DeepSeek 本体无视觉，图片统一发给 GLM 视觉模型换回文字描述（ds-vision-skill 模式）
  aiVisionBaseUrl: process.env.AI_VISION_BASE_URL ?? 'https://open.bigmodel.cn/api/paas/v4',
  aiVisionApiKeyConfigured: isConfigured(process.env.AI_VISION_API_KEY),
  aiVisionApiKey: process.env.AI_VISION_API_KEY ?? '',
  aiVisionModel: process.env.AI_VISION_MODEL ?? 'glm-4.1v-thinking-flash',
  aiVisionTimeoutMs: parsePositiveNumber(process.env.AI_VISION_TIMEOUT_MS, 60000),
  // 免费档并发 5，进程内信号量留 1 缓冲
  aiVisionMaxConcurrent: parsePositiveNumber(process.env.AI_VISION_MAX_CONCURRENT, 4),
  // 全权限开关：'ask' 类工具动作自动批准；置 false 一键回退审批流
  agentAutoApprove: (process.env.AGENT_AUTO_APPROVE ?? 'true') !== 'false',
  agentModel: process.env.AI_AGENT_MODEL ?? process.env.AI_TEXT_MODEL ?? 'deepseek-chat',
  // 长任务（如连写六章）需要更多轮次与 token 预算，配合待办机制保证连续执行不早停；
  // 对齐主流 Agent 单任务消耗量级（百轮/百万 token），配合循环内的上下文瘦身机制防爆窗
  agentMaxTurns: parsePositiveNumber(process.env.AGENT_MAX_TURNS, 100),
  agentRunTokenBudget: parsePositiveNumber(process.env.AGENT_RUN_TOKEN_BUDGET, 2000000),
  // plan/18：tokenBudget 硬顶（作者可显式上调预算，服务端 clamp 到此上限防失控）
  agentRunTokenBudgetCeiling: parsePositiveNumber(process.env.AGENT_RUN_TOKEN_BUDGET_CEILING, 5000000),
  // 手动续跑（作者显式点击「继续」）：自动续跑在总硬顶上严格停止；手动入口可在硬顶之上
  // 再授予有限预算片，防止接近完成的任务被硬顶永久死锁；次数由服务端再钳制内部硬上限。
  agentRunManualResumeMax: parsePositiveNumber(process.env.AGENT_RUN_MANUAL_RESUME_MAX, 2),
  // plan/18 P2 墙钟：总帽防无限烧 credits；发生过自动续跑后切长任务帽；空转帽防低速空转
  agentRunWallClockMinutes: parsePositiveNumber(process.env.AGENT_RUN_WALL_CLOCK_MINUTES, 60),
  agentRunWallClockLongMinutes: parsePositiveNumber(process.env.AGENT_RUN_WALL_CLOCK_LONG_MINUTES, 180),
  agentRunIdleMinutes: parsePositiveNumber(process.env.AGENT_RUN_IDLE_MINUTES, 10),
  // plan/18 P1 信道重复检测两阶段：observe=只记日志零干预，enforce=提醒→再命中终止
  agentRepeatGuardMode: process.env.AGENT_REPEAT_GUARD_MODE === 'enforce' ? 'enforce' : 'observe',
  // Agent 2.0 上下文检查点：65% 提醒、78% 自动压缩；按实际模型窗口可覆盖。
  agentContextWindowTokens: AGENT_CONTEXT_WINDOW_TOKENS,
  // Agent 增量能力可独立回退；灰度名单非空时，仅名单用户启用这些能力。
  featureVolumeEnabled: parseBoolean(process.env.FEATURE_VOLUME_ENABLED, true),
  featureChangeSetEnabled: parseBoolean(process.env.FEATURE_CHANGESET_ENABLED, true),
  featureMemory2Enabled: parseBoolean(process.env.FEATURE_MEMORY2_ENABLED, true),
  featureSkill2Enabled: parseBoolean(process.env.FEATURE_SKILL2_ENABLED, true),
  featureStoryCompilerEnabled: parseBoolean(process.env.FEATURE_STORY_COMPILER_ENABLED, true),
  featureHumanityQualityEnabled: parseBoolean(process.env.FEATURE_HUMANITY_QUALITY_ENABLED, true),
  featureCraftLibraryEnabled: parseBoolean(process.env.FEATURE_CRAFT_LIBRARY_ENABLED, true),
  featureResearchDossierEnabled: parseBoolean(process.env.FEATURE_RESEARCH_DOSSIER_ENABLED, true),
  featureFeedbackFlywheelEnabled: parseBoolean(process.env.FEATURE_FEEDBACK_FLYWHEEL_ENABLED, true),
  featureSkillSharingEnabled: parseBoolean(process.env.FEATURE_SKILL_SHARING_ENABLED, true),
  featureDualWorkspaceEnabled: parseBoolean(process.env.FEATURE_DUAL_WORKSPACE_ENABLED, true),
  agent2RolloutUserIds: parseCsv(process.env.AGENT2_ROLLOUT_USER_IDS),
  // Empty is deliberately off for new native admissions. Existing native
  // tasks keep their frozen path when this rollout is narrowed or disabled.
  agentDurableRolloutUserIds: parseCsv(process.env.AGENT_DURABLE_ROLLOUT_USER_IDS),
  agentApprovalTimeoutMs: parsePositiveNumber(process.env.AGENT_APPROVAL_TIMEOUT_MS, 600000),
  agentUserMaxConcurrent: parsePositiveNumber(process.env.AGENT_USER_MAX_CONCURRENT, 2),
  // 单次 task_spawn 最多派生的并行任务窗口数（作者拍板：5）
  agentSpawnMaxParallel: parsePositiveNumber(process.env.AGENT_SPAWN_MAX_PARALLEL, 5),
  // 跨任务编排期间的用户总并发上限：主控窗口 1 + 派生窗口 5；
  // 普通交互 run 仍受 agentUserMaxConcurrent 约束，避免手工连点把额度打满
  agentOrchestrationMaxConcurrent: parsePositiveNumber(process.env.AGENT_ORCHESTRATION_MAX_CONCURRENT, 6),
  // task_wait 单次等待的最长时长上限：超过即返回「仍在执行」，由模型决定是否续等
  agentTaskWaitMaxSeconds: parsePositiveNumber(process.env.AGENT_TASK_WAIT_MAX_SECONDS, 900),
  aiImageProvider: process.env.AI_IMAGE_PROVIDER ?? 'openai-compatible',
  aiImageBaseUrl:
    process.env.AI_IMAGE_BASE_URL ?? 'https://your-image-provider.example.com/v1/images/generations',
  aiImageApiKeyConfigured: isConfigured(process.env.AI_IMAGE_API_KEY),
  aiImageApiKey: process.env.AI_IMAGE_API_KEY ?? '',
  aiImageModel: process.env.AI_IMAGE_MODEL ?? 'gpt-image-2',
  aiImageDefaultSize: process.env.AI_IMAGE_DEFAULT_SIZE ?? '1024x1536',
  aiImageDefaultCount: parsePositiveNumber(process.env.AI_IMAGE_DEFAULT_COUNT, 1),
  // 联网搜索（Agent web_search 工具）：auto = 有博查 key 用博查、失败依次降搜狗/Bing 免 key 抓取；
  // disabled = 工具回填不可用
  webSearchProvider: process.env.WEB_SEARCH_PROVIDER ?? 'auto',
  webSearchBochaApiKeyConfigured: isConfigured(process.env.WEB_SEARCH_BOCHA_API_KEY),
  webSearchBochaApiKey: process.env.WEB_SEARCH_BOCHA_API_KEY ?? '',
  webSearchTimeoutMs: parsePositiveNumber(process.env.WEB_SEARCH_TIMEOUT_MS, 15000),
  // web_read 深读增强：readability 主线提取（false 一键回退正则提取）
  webReadUseReadability: (process.env.WEB_READ_USE_READABILITY ?? 'true') !== 'false',
  // 托管 Reader 爬虫兜底层：仅本地提取正文不足时触发；off | jina | firecrawl。
  // r.jina.ai 境内可达性有争议（jina-ai/reader issue #1237），启用前在 VPS 实测：curl https://r.jina.ai/https://example.com
  webReaderFallback: process.env.WEB_READER_FALLBACK ?? 'off',
  webReaderJinaApiKey: process.env.JINA_READER_API_KEY ?? '',
  webReaderFirecrawlApiKey: process.env.FIRECRAWL_API_KEY ?? '',
  // 听书 TTS：生产默认离线合成，开发默认 Edge。其他值关闭听书。
  ttsProvider: ttsProvider === 'local' || ttsProvider === 'edge' ? ttsProvider : 'disabled',
  ttsLocalModelDir: process.env.TTS_LOCAL_MODEL_DIR ?? '',
  ttsDefaultVoice: process.env.TTS_DEFAULT_VOICE ?? 'zh-CN-YunjianNeural',
  ttsCacheDir: process.env.TTS_CACHE_DIR ?? '',
  ttsCacheMaxMb: parsePositiveNumber(process.env.TTS_CACHE_MAX_MB, 2048),
  ttsTimeoutMs: parsePositiveNumber(process.env.TTS_TIMEOUT_MS, 30000),
  // 第三方生图服务响应很慢，默认放宽到 15 分钟（Node fetch 默认 5 分钟头超时不够用）
  aiImageTimeoutMs: parsePositiveNumber(process.env.AI_IMAGE_TIMEOUT_MS, 900000),
  aiProviderMode:
    isConfigured(process.env.AI_TEXT_API_KEY) && isConfigured(process.env.AI_IMAGE_API_KEY)
      ? 'provider'
      : 'fallback',
  smsProviderMode:
    isConfigured(process.env.SMS_TENCENT_SECRET_ID) &&
    isConfigured(process.env.SMS_TENCENT_SECRET_KEY) &&
    isConfigured(process.env.SMS_TENCENT_SDK_APP_ID) &&
    isConfigured(process.env.SMS_TENCENT_SIGN_NAME) &&
    isConfigured(process.env.SMS_TENCENT_TEMPLATE_ID_AUTH)
      ? 'provider'
      : 'disabled',
}
