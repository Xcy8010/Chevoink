# 小墨与写作 Agent 工具核对表 / Writing tool inventory

小墨交办的写作任务沿用写作 Agent 的工具、审批和执行记录。下表记录 [注册表](../api/lib/agent/tools/registry.ts) 的 136 项声明。它给出每种模式的权限上限。某一次实际请求还要核对作品归属、会话设置、账号功能、目标、原始授权、执行租约与版本。

Writing tasks use the Agent's tool definitions, approvals and execution receipts. This table lists all 136 registered tools. Each invocation is further limited by ownership, session policy, feature availability, the original request, target, lease and revision.

小墨通过 [原生目录](../api/lib/ink-assistant/tool-loop.ts) 发现自己的工具，通过 [写作目录](../api/lib/ink-assistant/studio-tools.ts) 分页查询写作能力。目录展示范围取决于模式和目标会话。可交办的条目允许准备确认卡，作者确认后由写作 Agent 选择具体工具。查询目录、生成卡片、排队、工具执行和结果回传各有独立证据。

Xiaomo discovers its own functions through the native catalog and pages through writing capabilities by mode and target session. Eligible tools can be proposed on a handoff card. After the author confirms, the writing Agent selects the actual tools. Catalog discovery, proposal, queue admission, execution and result delivery each require separate evidence.

- `style_create` 仅保存作者确认的私有规则。只有作者在原提问卡中选用相应版本，系统才会执行 `style_apply`。模型自行调用无效。
- `style_create` saves confirmed private rules without enabling them. Only the author’s bound selection can trigger `style_apply`. A model call alone is insufficient.
- `allow` 表示模式允许，`ask` 需要审批，`deny` 在该模式隐藏。会话列对应 [会话策略键](../api/lib/agent/agents.ts)。默认网络、批量、发布和破坏性操作需询问。只读会话、个性化规则及父任务仍能收窄授权。
- `R` 表示注册为只读，`C` 表示每次确认，`D` 表示危险操作。只读工具仍可能产生审查费用或保存检索记录。恢复需核对原操作回执。
- Mode permissions are shown as `allow`, `ask` or `deny`. Session policy can narrow them. `R` marks a declared read, `C` mandatory confirmation and `D` a dangerous operation. Reads can still incur a charge or store a trace. Recovery checks the original receipt.

| 工具 / Tool | 名称 / Title | plan | build | review | 会话 / Policy | 标志 / Flags |
| --- | --- | --- | --- | --- | --- | --- |
| `model_list` | 查看可用模型 | allow | allow | allow | — | R |
| `agent_configure` | 切换执行配置 | allow | allow | allow | — | — |
| `model_assign` | 分配任务模型 | allow | allow | allow | — | — |
| `novel_get_context` | 读取作品上下文 | allow | allow | allow | — | R |
| `chapter_read` | 读取章节正文 | allow | allow | allow | — | R |
| `chapter_list_summaries` | 读取章节摘要 | allow | allow | allow | — | R |
| `memory_search` | 检索创作记忆 | allow | allow | allow | — | R |
| `plan_read` | 读取计划 | allow | allow | allow | — | R |
| `web_search` | 联网搜索 | allow | allow | allow | network | R |
| `web_read` | 网页深读 | allow | allow | allow | network | R |
| `research_report_save` | 保存研究报告区块 | allow | allow | allow | contentWrite | — |
| `research_report_read` | 读取已保存研究报告 | allow | allow | allow | — | R |
| `platform_novel_search` | 搜索站内作品 | allow | allow | allow | — | R |
| `platform_novel_read` | 查看站内作品 | allow | allow | allow | — | R |
| `view_image` | 查看图片 | allow | allow | allow | — | R |
| `read_file` | 读取文件 | allow | allow | allow | — | R |
| `novel_export` | 一键导出 | allow | allow | allow | — | R |
| `novel_import` | 一键导入 | deny | allow | deny | destructive | D |
| `account_credits` | 查看 Credits 余额 | allow | allow | allow | — | R |
| `account_credit_history` | 查看 Credits 使用记录 | allow | allow | allow | — | R |
| `account_novels` | 查看我的作品 | allow | allow | allow | — | R |
| `session_rename` | 重命名任务窗口 | allow | allow | allow | contentWrite | — |
| `account_profile` | 查看我的资料 | allow | allow | allow | — | R |
| `creation_settings_get` | 查看创作设置 | allow | allow | allow | — | R |
| `account_preferences_get` | 查看个性化设置 | allow | allow | allow | — | R |
| `account_preferences_update` | 修改个性化设置 | allow | allow | deny | contentWrite | — |
| `account_memory_list` | 查看全局记忆 | allow | allow | allow | — | R |
| `account_memory_save` | 保存全局记忆 | allow | allow | deny | contentWrite | — |
| `account_memory_update` | 修改全局记忆 | allow | allow | deny | contentWrite | — |
| `account_memory_delete` | 删除一条全局记忆 | allow | allow | deny | destructive | — |
| `account_memory_restore` | 恢复一条全局记忆 | allow | allow | deny | contentWrite | — |
| `account_memory_clear` | 彻底清空全局记忆 | allow | allow | deny | destructive | — |
| `account_rule_operations` | 查看可设置权限的操作 | allow | allow | allow | — | R |
| `account_rule_set` | 新增或修改自定义权限规则 | allow | allow | deny | destructive | — |
| `account_rule_remove` | 移除自定义权限规则 | allow | allow | deny | destructive | — |
| `volume_list` | 查看卷结构 | allow | allow | allow | — | R |
| `structure_outline` | 校验作品结构 | allow | allow | allow | — | R |
| `project_search` | 全书检索 | allow | allow | allow | — | R |
| `entity_resolve` | 解析实体影响 | allow | allow | allow | — | R |
| `impact_analyze` | 分析全书影响 | allow | allow | allow | — | R |
| `structure_validate` | 验证卷章结构 | allow | allow | allow | — | R |
| `directive_list` | 查看作者指令 | allow | allow | allow | — | R |
| `memory_review_list` | 查看旧记忆记录 | allow | allow | allow | — | R |
| `skill_catalog` | 查看创作能力 | allow | allow | allow | — | R |
| `skill_load` | 加载创作能力 | allow | allow | allow | — | R |
| `skill_run_explain` | 解释技能路由 | allow | allow | allow | — | R |
| `skill_shared_invites` | 查看共享技能邀请 | allow | allow | allow | — | R |
| `session_history_search` | 检索会话原文 | allow | allow | allow | — | R |
| `session_message_read` | 读取会话原文 | allow | allow | allow | — | R |
| `task_context_list` | 列出历史任务 | allow | allow | allow | — | R |
| `task_context_read` | 读取任务上下文 | allow | allow | allow | — | R |
| `task_spawn` | 派生并行任务窗口 | ask | ask | ask | — | — |
| `task_wait` | 等待任务窗口 | allow | allow | allow | — | R |
| `task_send` | 向任务窗口发送提示词 | ask | ask | ask | — | — |
| `goal_enable` | 启用目标模式 | allow | allow | allow | — | — |
| `story_charter_get` | 读取创作宪章 | allow | allow | allow | — | R |
| `chapter_bridge_get` | 读取章节桥 | allow | allow | allow | — | R |
| `quality_report_get` | 读取质量报告 | allow | allow | allow | — | R |
| `character_voice_get` | 读取人物声口 | allow | allow | allow | — | R |
| `experience_anchor_get` | 读取经历锚点 | allow | allow | allow | — | R |
| `craft_search` | 检索写作技法 | allow | allow | allow | — | R |
| `style_profile_get` | 查看本作品文笔 | allow | allow | allow | — | R |
| `retrieval_trace_read` | 读取技法检索记录 | allow | allow | allow | — | R |
| `style_leakage_check` | 检查文本复写风险 | allow | allow | allow | — | R |
| `research_dossier_get` | 读取创作研究档案 | allow | allow | allow | — | R |
| `first_three_prototype_get` | 读取前三章试制 | allow | allow | allow | — | R |
| `goal_read` | 读取目标进度 | allow | allow | allow | — | R |
| `goal_report` | 报告目标进度 | allow | allow | allow | — | — |
| `chapter_create` | 新建章节 | deny | allow | deny | contentWrite | — |
| `chapter_write` | 写入章节正文 | deny | allow | deny | contentWrite | — |
| `chapter_append` | 追加章节正文 | deny | allow | deny | contentWrite | — |
| `chapter_edit_range` | 改写章节片段 | deny | allow | deny | contentWrite | — |
| `chapter_rename` | 重命名章节 | deny | allow | deny | contentWrite | — |
| `volume_create` | 新建卷 | allow | allow | deny | contentWrite | — |
| `volume_update` | 修改卷信息 | deny | allow | deny | contentWrite | — |
| `volume_move` | 移动卷 | deny | allow | deny | contentWrite | — |
| `volume_delete` | 删除空卷 | deny | allow | deny | destructive | — |
| `chapter_move` | 移动章节 | deny | allow | deny | contentWrite | — |
| `chapter_move_to_volume` | 章节移入卷 | deny | allow | deny | contentWrite | — |
| `chapter_split` | 拆分章节 | deny | allow | deny | bulkWrite | — |
| `chapter_merge` | 合并章节 | deny | allow | deny | bulkWrite | — |
| `bulk_replace_preview` | 生成全书替换预览 | allow | allow | allow | — | R |
| `entity_rename_preview` | 生成实体改名预览 | allow | allow | allow | — | R |
| `changeset_apply` | 应用全书变更集 | deny | ask | deny | bulkWrite | CD |
| `changeset_rollback` | 整体回滚变更集 | deny | ask | deny | bulkWrite | CD |
| `novel_create` | 创建作品 | allow | allow | deny | contentWrite | — |
| `novel_rename` | 重命名作品 | deny | allow | deny | contentWrite | — |
| `novel_update_meta` | 更新作品设置 | allow | allow | deny | contentWrite | — |
| `plan_save` | 写入计划 | allow | allow | deny | contentWrite | — |
| `plan_rename` | 重命名计划 | allow | allow | deny | contentWrite | — |
| `plan_delete` | 删除计划 | allow | ask | deny | destructive | — |
| `cover_prompt_set` | 设置封面提示词 | deny | allow | deny | contentWrite | — |
| `cover_generate` | 生成封面 | deny | allow | deny | contentWrite | — |
| `cover_apply` | 应用封面 | deny | allow | deny | publish | — |
| `novel_publish` | 发布作品 | deny | ask | deny | publish | D |
| `novel_archive` | 下架作品 | deny | ask | deny | destructive | D |
| `novel_delete` | 删除作品 | deny | ask | deny | destructive | D |
| `memory_save` | 沉淀创作记忆 | allow | allow | allow | contentWrite | — |
| `plan_exit` | 提交计划 | allow | deny | deny | — | R |
| `todo_write` | 更新待办清单 | allow | allow | allow | — | R |
| `directive_save` | 保存作者指令 | ask | allow | ask | — | — |
| `directive_supersede` | 更新作者指令 | ask | allow | ask | — | — |
| `memory_relation_save` | 保存人物关系 | allow | allow | allow | contentWrite | — |
| `memory_event_save` | 保存故事事件 | allow | allow | allow | contentWrite | — |
| `chapter_review_batch` | 批量章节复查 | deny | allow | allow | — | R |
| `creative_critique` | 技能审查 | deny | allow | allow | — | — |
| `creative_revision_draft` | 生成选择性修订稿 | deny | allow | deny | — | — |
| `skill_create_draft` | 草拟作品技能 | allow | allow | allow | — | — |
| `skill_install_writing` | 安装写作技能 | deny | ask | deny | — | C |
| `skill_test` | 测试作品技能 | allow | allow | allow | — | — |
| `skill_enable` | 启停作品技能 | allow | allow | allow | — | — |
| `skill_install_shared` | 安装共享作品技能 | ask | ask | ask | — | C |
| `skill_rollback` | 回滚作品技能 | allow | allow | allow | destructive | — |
| `skill_publish` | 发布作品技能 | ask | ask | ask | — | C |
| `story_charter_save` | 保存创作宪章 | allow | allow | deny | — | — |
| `reader_promise_save` | 记录读者承诺 | allow | allow | deny | — | — |
| `reader_promise_update` | 更新读者承诺 | allow | allow | deny | — | — |
| `story_compiler_prepare` | 准备章节写作 | deny | allow | deny | — | — |
| `scene_task_build` | 构建场景任务 | deny | allow | deny | — | — |
| `continuity_validate` | 检查章节连续性 | allow | allow | allow | — | R |
| `chapter_bridge_commit` | 提交章节 | deny | allow | deny | — | — |
| `quality_analyze` | 人类感质量检查 | allow | allow | allow | — | R |
| `quality_finding_feedback` | 记录质量反馈 | deny | allow | allow | — | — |
| `character_voice_save` | 保存人物声口 | deny | allow | allow | — | — |
| `experience_anchor_save` | 保存经历锚点 | deny | allow | allow | — | — |
| `style_profile_extract` | 提取作者 Style DNA | ask | ask | ask | contentWrite | C |
| `style_learn` | 从附件学习文笔 | deny | ask | deny | contentWrite | C |
| `style_create` | 创建私有文笔 | deny | ask | deny | contentWrite | C |
| `style_apply` | 启用所选文笔 | deny | allow | deny | contentWrite | — |
| `research_dossier_build` | 建立创作研究档案 | allow | allow | deny | network | — |
| `first_three_prototype_build` | 建立前三章试制 | allow | allow | deny | — | — |
| `subagent_run` | 调用子 Agent | ask | ask | ask | — | — |
| `subagent_delegate` | 委派新子 Agent | ask | ask | ask | — | — |
| `ask_user` | 向作者提问 | allow | allow | allow | — | R |
| `task_respond` | 答复问题 | allow | allow | allow | — | R |
| `task_scope_bind` | 记录正文计划 | deny | allow | deny | — | — |

## 执行条件 / Execution conditions

- [持久执行器](../api/lib/agent/runtime-tool-step.ts) 有 135 项注册工具适配器，另有按任务提供的 `execution_context_read`。`task_respond` 由[原循环](../api/lib/agent/loop.ts)在允许直接答复的协议中单独处理。已开始的正文工作仍按保存和复核证据交付。
- 目标任务才可读取 `goal_read`。`goal_report` 仅保留旧调用回放兼容。可用的子任务受父任务、角色及授权限制。`task_scope_bind`、`chapter_review_batch` 分别依赖写作与复查协议。`plan_exit` 仅在计划模式可见。
- `novel_create` 需要本人的空占位作品。正式作品禁止重复创建。附件导入受功能开关和已绑定原件约束，附件学习需要本人明确选材、授权及审批。提取章节统计画像不会自动启用文笔。安装写作技能需确认，已冻结的任务继续使用其原技能版本。
- 复查报告绑定当时的正文。改稿后应核对新版本，批量初检不能代替对修改结果的复核。付费结果未知时须先核对原请求。

The durable runtime has adapters for 135 registry entries plus the task-specific `execution_context_read`. The legacy loop handles `task_respond` separately. Goal tools require goal ownership and `goal_report` is retained only for replay. Role, parent authority and task protocols restrict child tasks, writing and review. `plan_exit` is plan-only.

New books require an empty placeholder owned by the author. Imports need enabled features and bound files. Learning from attachments and extracting private style samples require consent. A statistical profile alone does not activate learned rules. Newly installed skills take effect on a subsequent task. Reviews refer to the observed revision. Re-read changes and reconcile uncertain paid requests before proceeding.

## 验证范围 / Verification scope

| 模式 / Mode | 注册表允许或需确认 / Eligible | 其中默认需询问 / Declared ask |
| --- | ---: | ---: |
| 计划 / Plan | 100 | 9 |
| 创作 / Build | 135 | 16 |
| 复查 / Review | 85 | 9 |

每列均按注册表声明计数。分派前的目录只能说明候选能力。普通主任务不带目标任务的读取权限。原件、功能开关、会话沙盒、作者个性化设置、写作范围和任务当前状态还会改变实际可用性。提交后核对执行器生成的工具清单与权限。作者在运行中撤销权限后，后续调用必须重新核对。

The counts come from the registry. A catalog query describes potential tools. The executor checks current ownership, rollouts, author selections, sandbox, preferences, writing scope and task state. Revoking access during a run applies to subsequent calls.

[注册表回归测试](../tests/unit/ink-assistant-tool-registry.test.ts)逐行比对名称、权限、会话策略、标志及适配器，并检查角色和会话限制。表中条目表示可核对的工具契约。真实模型、数据库执行和发布各需独立的验收记录。

The registry tests compare each row against the live contract and check role, session and adapter coverage. Live-model acceptance, database execution and release status each require separate evidence.

### 隔离场景 / Isolated scenarios

- [三种模式与执行路径](../tests/integration/ink-assistant-writing-authority.test.ts)从作者原话进入小墨服务、实际排队和写作执行器。在持久化任务上逐项比对原生权限、参数定义名称和撤权后的可用性。计划、复查分别验证默认旧路径和仅测试作者开放的持久化路径。旧路径只验证实际准入、原执行器分派参数和模拟中断后的事件要求。持久化路径使用原暂停记录和任务根标识。测试不会恢复真实作者的旧任务。
- [原始附件和授权](../tests/integration/ink-assistant-writing-attachments.test.ts)核对归属、实际大小和内容摘要。文件按原生读取路径返回，图片校验交给隔离视觉传输层的完整字节。文笔学习先等待单独批准，再检查队列。导入仅核对任务绑定的实际原件及拒绝无关文件，未提交导入或覆盖章节。

- [从零建书到正文回读](../tests/integration/ink-assistant-writing.test.ts)让同一请求并发进入两次，核对唯一的私有作品、卷、会话与队列记录。通过真实工具保存作品信息、安装技能，再由后续任务加载该版本，保存大纲与细纲、调整卷名、建章、写入、追加、局部修订并核对章节版本。
- [复查与写入保护](../tests/integration/ink-assistant-writing-review.test.ts)执行单章连续性检查、批量复查和质量分析，改稿后核对报告对应的新版本。另测作者并发修改、工具重放与撤销会话写权限。
- [私人文笔与作品技能](../tests/integration/ink-assistant-writing-library.test.ts)分别拒绝和批准提取样章，独立发起文笔学习，核对文笔摘要和检索记录。创建私有技能后，检查正反例、发布审批、启用与后续复查实际加载的指令。
- [工作台确认卡](../tests/integration/ink-assistant-craft.test.ts)从小墨服务和 PostgreSQL 对话记录进入，检查只读清单、目标版本、授权过期及重复点击。保存样章和发送给模型学习各需确认。学习使用作品当前指定的风格学习模型。跨作品启用只引用同一作者已有的可用规则，保留来源作品和样章。

这些场景使用[隔离夹具](../tests/support/ink-assistant-writing.ts)创建专用测试账号和虚构稿件。写作测试注入模型提出的工具调用，复查和学习采用合成供应商响应。工具、审批、版本、持久化和回读走项目代码。测试不会向外部模型发送请求。每个 PostgreSQL 分片按 CI 配置串行执行测试文件，需并发的操作在同一用例中发起。

The PostgreSQL scenarios cover first-book admission, revision checks, private styles, custom skills, original uploads and the assistant's confirmation cards. The mode tests compare actual grants on durable tasks. For the legacy path they check admission, dispatch arguments and the event required to identify a simulated interruption. The import test checks the original source binding without committing an import. Synthetic authors, manuscripts, model proposals and provider responses exercise real tools, permissions and persistence. Files run serially within a CI database. Concurrency tests issue competing requests inside one scenario.

### 原生工具执行证据 / Native tool execution evidence

旧版核对了 134 项声明，隔离执行记录覆盖 31 种工具。下表另外列入[独立文笔选择场景](../tests/integration/agent-style-selection.test.ts)中的 `style_create` 和 `style_apply`，合计 33 个名称。新增两项需单独核对该场景的执行结果。只有注册表、适配器或权限检查的条目不能计作执行成功。

The earlier review checked 134 declarations and exercised 31 distinct tools in isolation. The 33 names below also include `style_create` and `style_apply` from the separate style selection scenario. Verify its execution results independently. A registry, adapter or permission check alone cannot prove successful execution.

| 场景 / Scenario | 场景涉及的工具 / Tools by scenario |
| --- | --- |
| 作品、卷与章节 / Book structure | `novel_create` `volume_list` `volume_create` `volume_update` `structure_outline` `chapter_create` |
| 大纲与正文 / Plans and prose | `plan_save` `plan_read` `plan_exit` `chapter_write` `chapter_append` `chapter_edit_range` `chapter_read` |
| 复查与质量 / Review | `continuity_validate` `chapter_review_batch` `quality_analyze` `quality_report_get` |
| 文笔与检索 / Style and retrieval | `craft_search` `retrieval_trace_read` `style_profile_extract` `style_profile_get` `style_learn` `style_create` `style_apply` |
| 写作技能 / Skills | `skill_catalog` `skill_load` `skill_create_draft` `skill_test` `skill_install_writing` `skill_publish` `skill_enable` |
| 附件 / Attachments | `read_file` `view_image` |

The table distinguishes tools exercised in these scenarios from the broader registry, adapters and grant checks. Live provider calls, public publishing and device acceptance require separate evidence.

## 小墨后台观察与恢复隔离

服务端每 15 秒检查到期工作。作品观察复用原平台观察额度。作者处于免打扰时段或正在聊天时，服务端可暂存一条已结算、有原文依据的发现，最长保留六小时。再次投递前核对作品、原文版本、关注事项、记忆权限和近期投递记录。记录不足时放弃本次投递。已存提醒单独处理，到期不再调用模型。

- 暂停作品观察时，在所有实例启动前设置 `INK_BACKGROUND_REVIEW_ENABLED=false`。这会停止新的章节观察，待投递发现核实时会被丢弃。已经派发的请求仍须核账。普通聊天、既有提醒和表态理解保持原有流程。
- 还原旧快照前，在数据库以外的进程配置设置 `INK_DISPATCH_MODE=recovery`。未配置或精确设为 `live` 时允许后台调度，其他值均暂停。启动时读取一次。隔离期间，小墨定时消费者不领取保存事件、到期提醒、回执核对或通知任务，也不执行跟踪记录清理。
- 该开关只覆盖小墨调度器。还原演练仍须隔离网络、用户访问、其他服务和写作队列，不得以普通生产启动流程代替隔离。先核对快照之后的删除与撤权记录、已投递消息、费用回执和未知操作。无法证明未发生的外部动作不得重放。保留原始操作标识，核对完成并取得恢复授权后才可在新进程恢复调度。

### 主动联系与已确认约定

- 主动建议默认沿用普通模式。通过小墨的确认卡选择暂停或按常用时段联系。后者仅在助理记忆开启时生效，使用确认的时区，把之后的站内聊天归入本地日历日的三小时时段。多端同一天同一时段计一次。只参考近十四个日历日，分开统计工作日和周末，至少两个历史日期命中才可用于主动建议。关闭、重置或切回普通模式会清除时段。更换常用时区需要重新确认。清理按账号错峰，读取时立即排除过期日期。
- 工作区保存事件先在进程内合并。写入账号后，可从到期索引恢复最近一次候选。保存后至少等待 45 秒，超过 30 分钟不再启动分析。进程在写入候选之前退出时可能错过机会式回顾。已有提醒和已确认的进度约定单独持久化。相同证据再次保存时，用最近八次派发的内容摘要去重。没有新的可用发现时不生成可见消息。
- 作品进度约定按非空章节数或字数检查，只读统计值。到达阈值后投递一次。后台检查按分钟级调度，停服后从已存约定继续。原有定时提醒保持独立。
- 用户要求未来收到一封信时，小墨可在当次对话准备正文。确认卡只显示时间和范围，五分钟内未确认的草稿在到期检查中清除。确认后按约定时刻投递到本账号会话。改期和投递均重查原始权限。暂时无法核权时保留约定并延后一分钟再查，明确撤权则取消。取消、重置或成功投递会清除暂存正文。到期无需新的模型请求。
- 采购成本模拟位于 `scripts/ink-review-simulation.ts`。模拟按同一整数单位核对单次、连续操作、用户、全平台日和月上限。跨期未决费用继续占用预算。模拟参数不会写入会员、钱包、价卡或生产模型路由。
