import app, { ink } from './app.js'
import { prisma } from './lib/prisma.js'
import { onChapterSaved } from './lib/chapter-revision-stream.js'
import { assertGovernanceAllowed } from './lib/governance-access.js'
import { createInkDispatch } from './lib/ink-assistant/dispatch.js'
import { governanceDelivery, processGovernanceMail } from './lib/governance-mail.js'
import { purgeDueCaseEvidence } from './lib/governance-cases.js'
import { enableAppReleaseRetention, scheduleAppReleaseRetention } from './lib/app-release-retention.js'
import { dispatchStyleLearning } from './lib/agent/style-learning.js'
import { purgeExpiredChapterPreviews } from './lib/agent/runtime-chapter-preview.js'
import { env } from './config/env.js'
import { recoverOrphanLoopRuns, recoverDurableLoopRuns, recoverStaleLoopRuns } from './lib/agent/run-service.js'
import { runDueAgentSchedules } from './lib/agent/productivity.js'
import { reconcileRestrictedAgentWork } from './lib/governance-restrictions.js'
import { dispatchQueuedRequests } from './lib/agent/request-queue.js'
import { dispatchAgentGoals } from './lib/agent/goal-supervisor.js'
import { reconcileGoalUsage } from './lib/agent/goal-budget.js'
import { reconcileCreditRefunds, reconcileTokenSettlements } from './lib/credits.js'
import { settleReadyReferralRewards } from './lib/credit-referral-settlement.js'
import { recoverNovelImportJobs } from './lib/novel-import-service.js'
import { isNovelImportMaintenanceEnabled, maintainNovelImports } from './lib/novel-import-maintenance.js'
import { drainNovelImportEffects } from './lib/novel-import-effects.js'
import { closeConfigurationStreams } from './lib/live-configuration.js'
import { configuredAdminEmailDelivery } from './lib/admin-email-config.js'
import { processAdminEmailQueue } from './lib/admin-email-queue.js'
import { creditEmailStart, queueCompletedCreditCycles } from './lib/credit-email.js'
import { parseMembershipEmailStart } from './lib/membership-email-events.js'
import { queueMembershipEmails } from './lib/membership-email.js'

// Do not accept new runs or dispatch schedules while startup recovery is scanning
// old queued/running rows: otherwise a fresh request can be mistaken for an orphan.
await recoverOrphanLoopRuns()

// Recover only existing protocol-one tasks. Discovery rechecks the original
// lease; live owners and stopped roots are never treated as startup orphans.
let refundSweepRunning = false
let imageRecoverySweepRunning = false
let previewSweepRunning = false
let importRecoveryRunning = false
const noticeDelivery = governanceDelivery()
let noticeSweep = false
function recoverSavedTasks() {
  // A failed poll must not take down unrelated runs. Leave persisted claims
  // to the scheduler's normal reconciliation on its next tick.
  void runDueAgentSchedules().catch(() => console.error('[agent-schedule] 定时任务扫描失败，等待下一轮核对'))
  if (!previewSweepRunning) {
    previewSweepRunning = true
    void purgeExpiredChapterPreviews().catch(() => console.warn('[agent-loop] 临时章节预览等待下轮清理'))
      .finally(() => { previewSweepRunning = false })
  }
  if (noticeDelivery && !noticeSweep) {
    noticeSweep = true
    void processGovernanceMail(noticeDelivery).catch(() => console.error('[governance] 事务邮件待核对')).finally(() => { noticeSweep = false })
  }
  scheduleAppReleaseRetention()
  void purgeDueCaseEvidence().catch(() => console.error('[governance] 案件证据清理稍后重试'))
  // Durable completion/restoration notifications survive the upload kill switch.
  if (!importRecoveryRunning) {
    importRecoveryRunning = true
    void drainNovelImportEffects().then(result => {
      if (result.failed > 0) console.warn('[novel-import] 完成事件投影待重试', { failedEvents: result.failed })
      return recoverNovelImportJobs()
    }).then(() => isNovelImportMaintenanceEnabled() ? maintainNovelImports() : { failedBlobs: 0 }).then(result => {
      if (result.failedBlobs > 0) console.warn('[novel-import] 私有临时文件清理待重试', { failedBlobs: result.failedBlobs })
    }).catch(() => {
      console.error('[novel-import] 导入恢复暂时不可用，持久记录保留')
    }).finally(() => { importRecoveryRunning = false })
  }
  void recoverDurableLoopRuns().catch(() => {
    console.error('[agent-loop] 持久任务恢复扫描失败，原状态保留，等待下一次扫描')
  })
  // 运行期僵尸收敛：终态落库失败/执行器异常退出的旧协议 run 不会等到下次重启才收尾
  void recoverStaleLoopRuns()
  if (!imageRecoverySweepRunning) {
    imageRecoverySweepRunning = true
    void import('./lib/yunshu-image-maintenance.js').then(module => module.reconcileYunshuImageResults()).catch(() => {
      console.warn('[yunshu] 原图片费用维护待下轮核对')
    }).finally(() => { imageRecoverySweepRunning = false })
  }
  if (!refundSweepRunning) {
    refundSweepRunning = true
    void Promise.allSettled([reconcileCreditRefunds(), reconcileTokenSettlements(), reconcileGoalUsage(), settleReadyReferralRewards()]).then(results => {
      if (results.some(result => result.status === 'rejected')) console.error('[credits] 费用对账扫描暂时失败，持久记录保留')
    }).finally(() => { refundSweepRunning = false })
  }
}

// 只绑回环地址：Node 只服务 nginx 反代（127.0.0.1:3001），不直接暴露公网，
// 避免绕过 nginx 的限流/体积限制/安全头；本地开发 vite proxy 同样走 localhost
const server = app.listen(env.port, '127.0.0.1', () => {
  enableAppReleaseRetention()
  console.log(`[chevoink] server ready on ${env.serverUrl}`)
  recoverSavedTasks()
})

let publicationRunning = false
function publishDue() {
  if (publicationRunning) return
  publicationRunning = true
  void import('./lib/ink-assistant/publication-sweep.js')
    .then(({ sweepPublications }) => sweepPublications(prisma, input => ink.service.reviewPublication(input)))
    .catch(() => console.error('[publication] 待发布计划核对失败'))
    .finally(() => { publicationRunning = false })
}
const publicationTimer = setInterval(publishDue, 15000).unref()
publishDue()

const assistant = createInkDispatch(prisma, ink.service, owner => assertGovernanceAllowed(owner, 'agent'), Date.now, ink.notices.tick)
const unsubscribeAssistant = onChapterSaved(assistant.saved)
const assistantTimer = setInterval(() => { void assistant.tick() }, 15_000).unref()
function stopAssistant() {
  clearInterval(assistantTimer)
  clearInterval(publicationTimer)
  unsubscribeAssistant()
  assistant.stop()
}

const scheduleTimer = setInterval(() => {
  void reconcileRestrictedAgentWork().catch(() => console.error('[governance] 等待核对受限任务'))
  recoverSavedTasks()
}, 60_000)
scheduleTimer.unref()
const queueTimer = setInterval(() => {
  // Author messages get first admission; both schedulers also enforce priority inside the DB lock.
  void dispatchQueuedRequests().then(() => dispatchAgentGoals()).catch(() => console.error('[agent-goal] 调度暂时不可用'))
}, 2000)
queueTimer.unref()
const styleTimer = setInterval(() => {
  void dispatchStyleLearning().catch(() => console.error('[style-learning] 学习队列暂时不可用，未重发模型请求'))
}, 2000)
styleTimer.unref()

let emailQueueRunning = false
const membershipEmailStart = parseMembershipEmailStart(process.env.MEMBERSHIP_EMAIL_START_AT)
let nextMembershipScan = 0
let nextCreditCycleScan = 0
const adminEmailTimer = (env.adminEmailMockEnabled || env.adminEmailTencentEnabled) ? setInterval(() => {
  if (emailQueueRunning) return
  emailQueueRunning = true
  void Promise.resolve().then(async () => {
    const delivery = configuredAdminEmailDelivery()
    await processAdminEmailQueue(delivery, undefined, membershipEmailStart)
    const now = new Date()
    if (membershipEmailStart && now.getTime() >= nextMembershipScan) {
      nextMembershipScan = now.getTime() + 60_000
      await queueMembershipEmails(delivery, membershipEmailStart, now)
    }
    const creditStart = creditEmailStart()
    if (creditStart && now.getTime() >= nextCreditCycleScan) {
      nextCreditCycleScan = now.getTime() + 60_000
      await queueCompletedCreditCycles(creditStart, now)
    }
  }).catch(() => {
    console.error('[admin-email] 邮件队列暂时不可用，投递记录已保留')
  }).finally(() => { emailQueueRunning = false })
}, 2_000) : undefined
adminEmailTimer?.unref()

process.on('SIGTERM', () => {
  stopAssistant()
  clearInterval(adminEmailTimer)
  clearInterval(styleTimer)
  clearInterval(queueTimer)
  clearInterval(scheduleTimer)
  console.log('SIGTERM signal received')
  closeConfigurationStreams()
  server.close(() => {
    console.log('Server closed')
    process.exit(0)
  })
})

process.on('SIGINT', () => {
  stopAssistant()
  clearInterval(adminEmailTimer)
  clearInterval(styleTimer)
  clearInterval(queueTimer)
  clearInterval(scheduleTimer)
  console.log('SIGINT signal received')
  closeConfigurationStreams()
  server.close(() => {
    console.log('Server closed')
    process.exit(0)
  })
})

export default app
