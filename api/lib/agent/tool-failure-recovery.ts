import { chapterReviewWorkflowEnabled } from './chapter-review-rollout.js'
/** Retry identity follows the failed operation and target, not a reformulated
 * manuscript or a different writer tool. Actual saved progress resets it. */
export function toolRecoveryKey(action: string, code: string, args: unknown, fallbackChapterId?: string | null): string {
  const value = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
  const manuscript = ['chapter_write', 'chapter_edit_range', 'chapter_append'].includes(action)
  const target = ['chapterId', 'compilationId', 'memoryId', 'volumeId', 'taskId']
    .map(key => value[key]).find(item => typeof item === 'string' && item.trim())
    ?? (manuscript ? fallbackChapterId : null) ?? null
  return JSON.stringify([manuscript ? 'chapter-manuscript' : action, code, typeof target === 'string' ? target.trim() : target])
}

/** Domain failures remain failures. Recovery must never relax ownership,
 * source revisions, author deletion, or quality gates. */
/** Display the exact failed patch when the local resolver supplied an ordinal. */
export function chapterAnchorFailureSummary(message: string): string {
  const patch = message.match(/^第 (\d+) 处原文锚点(未匹配|匹配)/u)
  if (patch) return `这批修改未保存，第 ${patch[1]} 处${patch[2] === '未匹配' ? '未找到对应原文' : '对应多处原文'}`
  const overlap = message.match(/^第 (\d+) 与第 (\d+) 处替换区间重叠/u)
  if (overlap) return `这批修改未保存，第 ${overlap[1]} 与第 ${overlap[2]} 处重叠`
  return '这批修改未保存，需要重新定位原文'
}

export function toolFailureRecovery(code: string, reviewWorkflow = chapterReviewWorkflowEnabled()): { label: string; guidance: string } | undefined {
  const entries: Record<string, { label: string; guidance: string }> = {
    TASK_SCOPE_REQUIRED: { label: '先确定正文任务', guidance: '根据完整作者请求与现有上下文自行理解本轮写作、修改或检查目标，核对目录后调用task_scope_bind；不要求作者重复同一目标，不重建任务。绑定后实际工具仍校验归属、选区、保护章与当前版本。' },
    TASK_SCOPE_BIND_CONFLICT: { label: '复用已确定目标', guidance: '该任务已有不可变的正文解释记录，请读取原绑定并完成其中目标；不能通过更换绑定重写已完成章节或扩大本轮范围。' },
    SKILL_NOT_FOUND: { label: '未找到指定的作品技能', guidance: '本次未测试或发布。用创建或查询回执中的真实 skillId 与 version，分别填入对应字段；没有可核实的私有技能时，说明当前缺少哪个技能，不猜编号、不重复调用。发布仍需作者确认。' },
    SKILL_VERSION_NOT_FOUND: { label: '未找到该技能版本', guidance: '本次未测试或发布。回读当前技能的真实版本，只核对作者要求的版本，不替作者换版本。' },
    INVALID_ARGUMENTS: { label: '工具参数需要纠正', guidance: '本次输入未执行。按具体字段含义纠正参数；同一调用中的章节编号、全书位置和卷内位置必须一致，不能只修改说明文字或重复发送同一冲突输入。原授权、已保存结果和预算保留。' },
    TASK_RESPONSE_WORK_PENDING: { label: '实际工作尚需原流程交付', guidance: '按本次回执列出的原待办、编译和已保存产物完成缺失步骤；计划落盘用plan_save，章节用chapter_bridge_get核对当前正文、必要检查与提交。保留已完成结果，未知请求先核对；不要重复task_respond、重新建任务或仅把待办标完来冒充完成。' },
    QUALITY_TASK_TARGET_REQUIRED: { label: '质量检查尚未定位本任务新章', guidance: '按回执中的本任务真实编译和章节绑定核对目标；已有新章不重建，尚未保存正文时继续原写作步骤。不能回到历史旧章、自动改检查另一章或借其他任务的编译。' },
    QUALITY_TARGET_AMBIGUOUS: { label: '质量检查的章节与编译不对应', guidance: '本次未调用检查模型。不能自动改检查另一章或借其他任务的编译。写作任务按同任务真实绑定核对后提交准确配对。独立检查已核对的既有章，只传原 chapterId，省略 compilationId，保留只读约束。' },
    TASK_WAIT_TARGET_NOT_FOUND: { label: '等待窗口不存在或不属于当前作者', guidance: '本次未获得该窗口交付。任务身份和章节编译编号不是派生窗口编号；仅使用本任务实际派生工具返回的窗口编号。没有派生窗口就直接执行当前原任务，不能等待虚构窗口或把失败当作完成。' },
    TASK_WAIT_TARGET_INVALID: { label: '等待窗口身份无效', guidance: '不能等待当前窗口自身或把任务身份当作窗口身份。仅等待本任务实际派生且获授权的窗口；没有窗口时继续当前原任务的必要步骤。' },
    COMPILATION_NOT_FOUND: { label: '未找到本任务章节编译', guidance: '章节编号不是编译编号。使用本任务真实编译编号；本任务尚未准备时按冻结目标准备，再构建场景并保存正文。不要恢复历史旧章、猜编号或重复创建已存在编译。' },
    COMPILATION_IDENTITY_MISMATCH: { label: '章节编译身份不匹配', guidance: '本次操作未执行。显式编号不会被自动替换；核对本任务已保存的真实编译状态，使用返回的编译编号继续该目标的缺失步骤，不能借旧章或其他任务完成当前任务。' },
    COMPILATION_NOT_WRITTEN: { label: '本任务章节正文尚未保存', guidance: '准备和场景计划不等于正文。保留当前编译与场景，按冻结目标创建或复用已绑定章节，然后写入非空正文，再完成当前版本的必要检查和终态提交。' },
    REVIEW_MERGED_REVISION_REQUIRED: { label: '修订依据需要核对', guidance: '本次修改被拒绝，未写入。按返回原因核对当前报告与意见真实编号；原授权范围内可分步调用 chapter_edit_range 或 chapter_write。实际改稿后复核新版。' },
    REVIEW_DECISION_REQUIRED: reviewWorkflow ? { label: '检查意见需要明确处理', guidance: '当前报告已完成，意见尚待处理。按返回引用修改；决定保留时，在 chapter_bridge_commit.retainedFindings 填 source、reportId、真实 findingId 与具体理由。chapter_bridge_get 可读当前引用。正文与报告仍匹配时复用，无需再次检查。改稿后回读相关原文，作者要求终稿独立复核时调用对应检查。' }
      : { label: '检查意见需要明确处理', guidance: '当前报告已完成，意见尚待处理。按返回引用修改；决定保留时，在 chapter_bridge_commit.retainedFindings 填 source、reportId、真实 findingId 与具体理由。chapter_bridge_get 可读当前引用。正文与报告仍匹配时无需再次检查；实际改稿后复核新版。' },
    REVIEW_REPAIR_RECHECK_REQUIRED: reviewWorkflow ? { label: '需要复核当前版本', guidance: '核对当前保存稿与原文。原授权内可继续编辑；若作者明确要求终稿独立复核，使用相应的检查工具。' }
      : { label: '需要复核当前版本', guidance: '修订已保存，最终正文尚需复核。原授权内可继续编辑，提交前检查当前版本。' },
    CHAPTER_ANCHOR_CONFLICT: { label: '正文片段需要重新定位', guidance: '本批片段未写入。用 chapter_read 读取原目标，按失败片段序号取当前版本的唯一连续原文，再用 chapter_edit_range 修改原修订范围。不能改用整章重写绕过定位失败；仍无法定位时说明哪些修改受阻及需核对的原文。' },
    TODO_CHANGE_REASON_REQUIRED: { label: '待办需要保留原项目身份', guidance: '读取当前清单，更新时保留原 id。确有新增的原授权工作请给出 changeReason，不重建整张清单或扩大章节范围。' },
    CONTINUITY_CHECK_REQUIRED: { label: '当前版本尚未完成连续性检查', guidance: '先完成当前正文的 continuity_validate，保留现有编译及真实用量，不能把缺报告视为通过。' },
    CONTINUITY_EVIDENCE_UNLOCATED: reviewWorkflow ? { label: '检查引用需要核对', guidance: '报告引用无法定位，尚不能作为改稿或通过依据。核对当前原文与报告，原授权内处理有依据的问题并回读改动。作者要求完整报告时补核对应检查，未知费用先对账。' }
      : { label: '检查引用需要核对', guidance: '报告引用无法定位，尚不能作为改稿或通过依据。核对当前原文与报告，原授权内处理有依据的问题，再复核最终版；未知费用先对账。' },
    CONTINUITY_REPAIR_FAILED: reviewWorkflow ? { label: '连续性报告已保存，自动修订未应用', guidance: '当前报告与意见仍真实有效；本报告的自动修订不会重复请求。按报告中的真实 findingId、原文和建议，在原作者授权范围内用 chapter_edit_range 处理可定位的问题；决定保留时提交具体理由。继续使用获准的正文工具，保存后回读修改处，不能把自动修订失败当作检查通过。' }
      : { label: '连续性报告已保存，自动修订未应用', guidance: '当前报告与意见仍真实有效；本报告的自动修订不会重复请求。按报告中的真实 findingId、原文和建议，在原作者授权范围内用 chapter_edit_range 处理可定位的问题；决定保留时提交具体理由。普通改稿权限未因本次失败撤销，实际修改后复核最终版本，不能把自动修订失败当作检查通过或重建编译。' },
    CONTINUITY_REPORT_INCOMPLETE: reviewWorkflow ? { label: '连续性报告未完成', guidance: '保留已经定位的意见、正文和原费用。若原请求需要完整报告，只处理未定位证据或明确的格式问题，不重新评审已定位意见；普通写作可以在回读有实际影响的段落后交付。辅助检查状态留在工具卡。供应商结果或费用未知时先核对原请求。' }
      : { label: '连续性报告未完成', guidance: '保留已经定位的意见、正文和原费用。若原请求需要完整报告，只处理未定位证据或明确的格式问题，不重新评审已定位意见；若仅为普通写作的辅助检查，先核对实际影响，正文已完成时可说明剩余未核对事项后交付。供应商结果或费用未知时先核对原请求。' },
    QUALITY_CHECK_REQUIRED: { label: '当前版本尚未完成人类感检查', guidance: '先完成当前正文的 quality_analyze，不能省略检查、引用旧版报告或宣称修订本身就是检查通过。' },
    AUTHOR_CHAPTER_SCOPE: { label: '章节目标或位置与原请求不符', guidance: '本次未执行，目标不符不表示任务已结束。核对原始请求和当前作品目录，仅在现有授权范围内纠正参数；全书位置与卷内位置不得混用。任务已暂停、结束或授权不匹配时不得继续。' },
    SCOPE_NEEDS_INPUT: { label: '原任务缺少可证明的章节目标', guidance: '原请求的目标章节无法证明，本次未写入任何章节。用ask_user只问一次要处理的具体章节并等待作者明确答复；原任务的缺失目标经受理后继续。不能按当前界面位置、历史记录或模型猜测写入，不能反复提问、重发准备参数或另建任务绕过。' },
    MEMORY_SOURCE_REQUIRED: { label: '记忆来源需要重新核对', guidance: '先用 chapter_read 读取来源章节，使用返回的真实 chapterId 和 revision，再提交逐字原文。不得猜测版本、删除来源字段或改成无来源候选来绕过校验。' },
    MEMORY_EVIDENCE_MISMATCH: { label: '记忆引用与原文不符', guidance: '重新读取来源正文，只引用实际存在的连续原文；摘要、改写和省略号拼接不是原文。找不到依据就保留未完成并向作者说明，不要修改正文来迁就记忆。' },
    MEMORY_DELETED: { label: '作者已删除此记忆', guidance: '不要重试、改名重建或恢复被删除卡片。保留删除状态，其他已授权工作可以继续；确需此记忆时请作者决定。' },
    MEMORY_TARGET_MISSING: { label: '需要核对设定卡', guidance: '用 memory_search 在当前作品核对标题、类型和卡片 ID。唯一匹配时直接更新原小节；找不到或有歧义时继续其他工作，确需这项设定才能继续时才请作者确认。不得删掉 ID 后另建替代卡。' },
    CHAPTER_NOT_FOUND: { label: '章节目标不存在或不匹配', guidance: '先读取当前作品目录，使用返回的真实章节 ID；不得沿用其他作品或历史任务的 ID，也不要创建重复章节来绕过。' },
    VOLUME_NOT_FOUND: { label: '分卷目标不存在或不匹配', guidance: '先用 volume_list 核对当前作品的卷 ID 与卷序号；仅在原授权明确需要新卷时创建，不猜测卷编号。' },
    COMPILATION_STAGE_CONFLICT: { label: '章节编译阶段已变化', guidance: '先用 chapter_bridge_get 核对本任务编译和阶段，继续尚未完成的步骤；不得重建编译绕过已有校验。' },
    QUALITY_SOURCE_STALE: { label: '质量检查期间正文已变化', guidance: '保留当前正文，重新读取最新版后检查；旧报告不能提交，也不要覆盖作者刚修改的内容。' },
    CONTINUITY_INPUT_STALE: { label: '连续性检查期间正文已变化', guidance: '重新核对当前正文和编译版本后复核；不能使用旧版结论提交。' },
    STORY_CHARTER_REQUIRED: { label: '尚未建立创作宪章', guidance: '先核对并按原需求建立创作宪章，再执行依赖该宪章的规划步骤。不要反复提交相同参数。' },
  }
  return entries[code]
}
