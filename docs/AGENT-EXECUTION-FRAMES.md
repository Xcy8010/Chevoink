# Agent 执行帧增量存储 / Agent execution frame storage

## 写入和恢复

`AGENT_FRAME_DELTA_PERCENT` 未配置时为 0。0 或无效配置只写全量，1 至 99 按任务根 ID 的稳定哈希分组，100 对全部合格的新写入生效。旧任务只有在已有授权、原锁和租约允许下一次正常写入时才会产生新记录。没有迁移、后台扫描、旧任务重启或旧行重写。

本仓库的部署在启动单个新 API 前停止旧进程。若另有进程直接读取快照，先让所有新进程配置为 0，确认全部读取方支持增量、可回退版本也能读增量，再逐级启用。旧进程无法读取增量。关闭写入后，现有增量仍需兼容读取器。单独还原旧应用会导致恢复失败。

第 0 帧和每 16 版写完整快照。小于 16 KiB、无法共享前缀或预计节省不足 25% 的快照同样全量保存。其余仅替换 messages、successfulToolSignatures 两个数组的存储形式，记录同一任务块内完整检查点的编号、哈希、保留长度和新尾部。每次恢复至多解码一个完整检查点和当前记录，另查最多 15 个前序链接的哈希与回执。独立全量帧沿用原有的直接前序检查。工具观察每批至多六对，命中缓存仍复核行版本、回执和依赖。正文不进跨事务缓存。存储检查点与任务预算检查点相互独立。

完整逻辑内容仍按原 schema 和 2 MiB 上限校验哈希。顶层 phase、pendingOperationId、游标和 outbox 保持原口径。停机保护、设备恢复筛选和任务关系查询保留原 SQL。状态事件、检查点、原始操作与结果回执都属于恢复证据，归档不可移除。校验失败时保留原任务和未决结果，禁止重试外部调用或重复结算。

## Writes and recovery

`AGENT_FRAME_DELTA_PERCENT` defaults to 0. Zero and malformed values force full writes. Values from 1 to 99 select stable task-root cohorts. The setting applies only to future authorized writes under existing locks and leases. Existing rows stay unchanged. There is no backfill or task restart.

This repository stops the previous API before starting one new process. For mixed deployments keep all new writers at zero until every reader and the rollback release support deltas. Turning off new delta writes leaves existing deltas readable only by compatible releases.

Revision zero and every sixteenth revision are full. Writes under 16 KiB, with no reusable prefix or less than 25% logical savings, are full as well. Each delta stores only the new tails of the messages and successfulToolSignatures arrays, binding the retained prefixes to one full checkpoint in the same block. Recovery decodes at most two bodies and checks up to 15 preceding links and receipts. Independent full frames retain their immediate predecessor check. Historical observations load at most six pairs per page and recheck tuple versions and receipts even on warm hits. The cache retains no manuscript. Budget checkpoints are independent of storage checkpoints.

The full logical state keeps its schema, 2 MiB limit, digest, cursor, top-level phase and pendingOperationId, and original outbox payload. Shutdown protection, device lookup and lineage SQL continue to work. Preserve state events, checkpoints, operations and receipts during archival. Leave disputed outcomes untouched. Never repeat dispatch or settlement as a recovery shortcut.

## 启用前与回退前检查 / Rollout and rollback checklist

1. 首发默认全量，核实所有 API、执行进程和设备支持服务的生效环境均未设置开关或显式为 0。分别在授权隔离副本上用当前版和直接回退版读取全量、增量及混合链，覆盖冷启动、任务头、待答、已答、事件投影及批量观察。直接回退版本仍为 be66289e 时禁止启用增量。
2. 验证后才可由获授权的运维人员在服务环境设置 `AGENT_FRAME_DELTA_PERCENT=1`，核实按任务根稳定分桶，再分阶段提高。观察真实恢复错误、写入、WAL 与延迟。失败即停止扩展并设回 0，保留双读服务、所有原行及回执。开关不改变已存帧。
3. 文笔选择的活动帧沿用 be66289e 的严格调用格式。每个活动版本在同一事务写入仅供内部校验的 `style.selection.bound`，带完成时间并按键查找，不投递、不归档删除。其标识绑定根、原运行、版本、帧哈希和候选。读取时只恢复内存标记，执行仍须复核原始引用或创建回执、对应作者回答、当前归属与版本。缺证、损坏或身份不符时停止。备份及恢复验证必须包含相关证明与作者回执。
4. 旧版能解析全量快照不代表能执行新动作。回退前按任务核对活动文笔选择、待投影的创建和启用、未确定的调用及结算。有此类任务时保留具备相应能力的服务并禁止切至不支持的版本，不得让旧版重新派发、手动补写成功或结算。回退后只读核对状态头、哈希和回执。

1. Ship full writes. Confirm an unset or zero switch on every API, executor and device support service. On an authorized isolated clone check both the candidate and immediate rollback readers against full, delta and mixed chains, including cold heads, unanswered and answered questions, projections and batch observations. Keep the switch at zero while be66289e remains the rollback target.
2. Only after those checks, authorized operations may set `AGENT_FRAME_DELTA_PERCENT=1` in the service environment. Confirm stable root cohorts and increase in stages while checking recovery errors, writes, WAL and latency. Stop expansion on failure, set zero and keep compatible readers and original rows.
3. Active style questions and applications use the strict be66289e call shape. Each active revision commits a private, already closed `style.selection.bound` receipt with the frame. Its ID binds the root, origin run, revision, frame hash and candidate. Keep these receipts with the author evidence in backups. They are looked up by key and never projected or purged. A verified receipt restores an in-memory marker only. Execution checks the original reference or creation receipt, matching author decision, current ownership and versions. Missing or inconsistent proof stops the action.
4. Before rollback check active style decisions, unprojected creation or application results, unresolved operations and settlement. Keep a compatible executor and block cutover to a release without those actions. Never redispatch, manufacture success or repeat settlement on an old reader. Recheck heads, hashes and receipts read-only after rollback.

## 验证 / Verification

```sh
node --import tsx scripts/benchmark-agent-frames.ts
```

合成 913 帧，核实默认全量和显式 100 两种模式，逐帧比较恢复结果、逻辑字节、CPU 端解析与校验时间。该基准不访问数据库。PostgreSQL 压缩、索引、WAL 和事务延迟需要在授权隔离环境单独测量。测试源见 `tests/unit/runtime-frame-storage.test.ts`、`tests/integration/agent-runtime-frame-storage.test.ts`。

The synthetic 913-frame benchmark checks default full writes, explicit 100% writes and every reconstruction and reports logical bytes and CPU-side parse and validation times. PostgreSQL compression, indexes, WAL and transaction latency require a separate authorized isolated run. The unit and PostgreSQL cases are in the two test files above.

## 离线回退演练 / Offline rollback rehearsal

首选保留可读增量的版本并设为 0。只有必须回退到旧读取器时才物化。在明确授权、恢复校验通过且无应用写入的隔离副本上执行，禁止对在线数据库、原备份或用户工作目录操作。先确认专用加密临时空间能容纳全量副本、两次导出、展开行、临时表、更新产生的旧元组和 WAL。资料可能含原文，禁止上传、打印、提交或覆盖旧文件。空间不足或任一校验失败时中止，保留源副本，不切换。

Prefer a compatible release with writes set to zero. Materialize only for an incompatible reader, on an explicitly authorized, independently restored and verified isolated clone with application writers disabled. Never use a live database or original backup. Reserve encrypted private storage for the clone, both exports, expanded rows, staging, new tuples and WAL. Do not upload, log, commit or overwrite the exports. Stop on insufficient space or any failed check. Preserve the original and do not switch over.

1. 在该副本的 psql 会话中创建临时视图。使用权限受限的空目录和 UTF-8。导出前核实每个状态头都有快照且总帧数等于所有 revision + 1 之和。
   In a UTF-8 psql session on the clone, use a private empty directory. Require both counts to match and no missing head before exporting.

```sql
\set ON_ERROR_STOP on
SELECT count(*) FROM agent_execution_frames;
SELECT sum(revision::bigint + 1) FROM agent_execution_states;
SELECT count(*) AS must_be_zero FROM agent_execution_states s
LEFT JOIN agent_execution_frames f USING (task_root_id, revision) WHERE f.task_root_id IS NULL;
CREATE TEMP VIEW frame_export AS
SELECT jsonb_build_object('taskRootId', f.task_root_id, 'revision', f.revision,
  'originRunId', f.origin_run_id, 'head', s.revision, 'previousHash', f.previous_hash,
  'snapshotHash', f.snapshot_hash, 'snapshot', f.snapshot,
  'event', jsonb_build_object('taskRootId', o.task_root_id, 'runId', o.run_id,
  'type', o.type, 'eventKey', o.event_key, 'payload', o.payload)) AS row
FROM agent_execution_frames f
LEFT JOIN agent_execution_states s USING (task_root_id)
LEFT JOIN agent_execution_outbox o ON o.event_key = 'state:' || f.task_root_id || ':' || f.revision::text
ORDER BY f.task_root_id COLLATE "C", f.revision;
\copy (SELECT * FROM frame_export) TO 'frames.ndjson' WITH (FORMAT csv, DELIMITER E'\x02', QUOTE E'\x01')
```

2. 在当前代码目录使用已有依赖，输入和输出均指向隔离目录。工具不连接数据库。逐根检查完整性、连续性、归属、每个逻辑哈希和回执，只输出展开后的增量行。非零退出或中断后的部分文件一律不可导入。
   Run from this checkout with existing dependencies and private file paths. The offline tool checks complete ordered roots, ownership, every logical hash and receipt. It emits only expanded delta rows. Never import a partial file or proceed after a failed command.

```sh
node --import tsx scripts/materialize-agent-frames.ts "$PRIVATE_DIR/frames.ndjson" "$PRIVATE_DIR/full.ndjson"
```

3. 在原隔离会话中导入成功输出。下例假定输出文件名为 full.ndjson。仅更新副本中的增量载荷，保留哈希、版本、事件和归属。再次导出到新文件并运行同一工具，必须报告零个待展开行。
   In the same isolated session stage the successful output as full.ndjson. Update only the clone's delta payloads. Re-export to a new filename and run the same verifier against that export. Require zero remaining deltas.

```sql
BEGIN;
CREATE TEMP TABLE frame_stage (body jsonb NOT NULL) ON COMMIT DROP;
\copy frame_stage FROM 'full.ndjson' WITH (FORMAT csv, DELIMITER E'\x02', QUOTE E'\x01')
CREATE UNIQUE INDEX ON frame_stage ((body->>'taskRootId'), ((body->>'revision')::int));
DO $verify$
DECLARE changed bigint;
BEGIN
  UPDATE agent_execution_frames f SET snapshot = t.body->'snapshot'
  FROM frame_stage t WHERE f.task_root_id = t.body->>'taskRootId'
    AND f.revision = (t.body->>'revision')::int AND f.snapshot_hash = t.body->>'snapshotHash'
    AND f.snapshot ? 'frameDelta';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> (SELECT count(*) FROM frame_stage)
     OR EXISTS (SELECT FROM agent_execution_frames WHERE snapshot ? 'frameDelta')
    THEN RAISE EXCEPTION 'frame reconciliation failed';
  END IF;
END $verify$;
COMMIT;
\copy (SELECT * FROM frame_export) TO 'verified.ndjson' WITH (FORMAT csv, DELIMITER E'\x02', QUOTE E'\x01')
```

4. 对照源导出核对所有任务头、哈希、归属、事件和回执，另用目标版本做只读兼容检查。旧版可能还不支持其他新字段。未验证兼容或存在新的在线写入时不得切换。演练不授权生产切换、旧任务恢复或删除源数据。
   Compare all heads, hashes, ownership, events and receipts with the source export. Separately validate the target reader against the clone, including any other new fields. New live writes or an unverified reader block cutover. A rehearsal grants no production cutover, task restart or source deletion authority.
