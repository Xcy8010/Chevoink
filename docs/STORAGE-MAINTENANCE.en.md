# Application copy retention and database capacity plan

[简体中文](./STORAGE-MAINTENANCE.md) · [Retention tool](../scripts/prune-application-copies.mjs) · [Deployment entry point](../deploy/deploy-production.sh)

This describes repository behavior and a proposed migration requiring separate approval. No production access, live host verification, scheduler change, purchase, migration or external notification took place. Operators previously reported moving 23 older copies and three transfer packages, correcting the npm path and setting up monitoring. Leave those changes intact.

## Automatic post-release retention

The pruner runs as ubuntu. A permission denial on a same-UID non-Node process working directory, descriptors or mappings sends only its PID and proc directory inode to the separately installed [read-only checker](../deploy/check-copy-references.py). An administrator must verify its release digest and install it at `/usr/local/libexec/chevoink-check-copy-references.py`. Root owns the file and parent directories with no group or other write access. The fixed invocation is `sudo -n -- /usr/bin/python3 -I -S /usr/local/libexec/chevoink-check-copy-references.py`. Never elevate application-directory code or weaken host process protections.

The checker accepts only designated system services with the same mount namespace, system root and working directory at root. It verifies executable identity, descriptors, mappings and process identity. The normal command-line checks still apply. Missing tools, permission failures, timeouts, references or mismatches block pruning. For `COPY_PROTECTED_SERVICE_UNVERIFIED`, check installation and service references before another preview. Never replay deployment.

On the designated Linux host, under the pinned Node version and user in the current deployment directory, this command previews the operation. It takes the existing release lock without waiting and verifies the parent process, command line and kernel lock record. Missing prerequisites cause a skip. Preview creates no quarantine or operation ID and never resumes or deletes anything.

```sh
APP_ENV=production node scripts/prune-application-copies.mjs
```

- Default mode and `--dry-run` report keepers, candidate scopes, logical bytes and skip reasons. Pending receipts take precedence and only pending operations are listed for review. Shared blocks, compression and audit overhead affect actual net savings.
- After `completed`, the existing deployment releases its lock and invokes `--apply` for an independent check under the same lock. A busy lock skips cleanup. Reconcile a failed operation without replaying deployment. No scheduler was added.
- Only `previous-<old SHA>-for-<successor SHA>` under the application root qualifies. Keep `current` and its unique immediate predecessor. Under the release lock, after installation, Prisma generation and client build, exclusively create `.release-<SHA>.runtime.json.gz`. Record its SHA-256 in the existing journal’s `prepared.runtimeSha256`. Failure stops the release before migration or API shutdown. The release entry point and phase order remain unchanged.
- Linux Prisma generation can leave four Debian/OpenSSL 3 engine files at mode 0775 despite the release entry point setting umask 0077. Only within the verified fresh candidate, while its original journal remains in preparing, the runtime-proof entry point removes group/other write bits from the four fixed paths after checking same device, owner, and unlinked regular files; the full inventory validation still runs. Other writable entries still block release. If this phase fails, first verify the journal and production marker, preserve the failed candidate as evidence, and never recover by replaying the old deployment or bypassing proof.
- The build inventory covers runtime configuration source, version and lock files, api, shared, prisma, dist, node_modules and the archive roots registered in the script. Version 3 includes direct .cache, .vite and .vite-temp children of node_modules. Record only the .env link itself and verify its readable, nonempty regular target without reading configuration contents. Check locked direct dependencies, API entry points, tsx, generated Prisma client and Linux engine, and client assets. Before retention, compare the immediate predecessor against its own completed release inventory using its original format and check production health, marker and journal order. During the first upgrade a legacy predecessor with no proof blocks both scopes. Never retroactively certify it or replay deployment. Rehearse startup, database compatibility and rollback separately.
- Eligible whole copies include private build output and dependencies. Where the entire tree cannot qualify, assess only its `node_modules` separately. Leave other source and evidence in place. Never link dependencies between releases to save space. New Git release archives exclude only root `plan/evidence`. Retain the repository originals and protections on historical copies.
- No separate removal of `dist`, transfer files, shared npm caches, release history, unfinished stages, previously moved copies, native installers, external static assets, user data or backups. Leave unidentified caches alone.
- File protections include backup archives, database dumps, WAL segments and timeline history. The narrow exceptions below require original release evidence for migration source, specific icons and internal dependency links. Verification reads runtime files. Measure lock duration and net savings on the target host.
- Check ownership, device, canonical path, mounts, hard links, Linux sparse files, protected directories, process working directories, arguments, descriptors, memory mappings and dependency references. Unlink symlinks without deleting external targets. Skip or defer unverified host state, shared files, active references and identity changes. Process snapshots cannot stop concurrent writers. Keep managed directories writable only by trusted programs honoring the deployment lock.

### Original build verification

New builds produce a v3 inventory with identities for the root, directories and links, plus each regular file’s device, inode, owner, group, permissions, size, modification time and content digest. It preserves dependency link groups within one build. Whole-copy removal requires the release’s own original v3 proof. Any unlisted path blocks whole-copy removal, including custom backups, runtime additions and newly introduced archive roots missing from the registry. Only four root-level regular files receive separate verification and byte-for-byte preservation in the independent evidence store. These are `.chevoink-release.json`, `.release-health.json`, `.release-migration-before.json` and `.release-migration-after.json`.

Version 1 supports rollback verification only. Version 2 supports rollback verification and separate assessment of a fully inventoried `node_modules`. Cache directories excluded by v2 or any other unlisted entries there block dependency removal too. Keep versions without original proof. Never backfill a proof or rewrite installed files.

Verify the candidate’s **own** complete release journal, original release marker, inventory digest from `prepared`, and every entry within the relevant scope. Only these verified originals qualify for exceptions.

- `migration.sql` and `rollback.sql` under `prisma/migrations/<8–14 digits>_<lowercase letters, digits or underscores>/`.
- `node_modules/lucide-react/dist/esm/icons/database-backup.js` and its adjacent `database-backup.js.map`.
- Dependency hard links wholly inside this release’s `node_modules`, including Linux esbuild installer links. Their members and inode must match the recorded group. The link count must equal the number of verified local members. Count logical bytes once per inode on the same device. Measure actual reclaimable space separately.

In new v3 builds the only dependency link allowed outside `node_modules` is `node_modules/braces → ../vendor/braces`. Verify the physical directories in the same release, device, owner, permissions, root `file:vendor/braces` declaration and `$braces` override, local lock entries, private package version `3.0.3-chevoink.1`, pinned digest of the LF archive’s `INTEGRITY.json` and bytes of every listed file. Review the version and digest together when upgrading. The same inventory includes the entire `vendor` tree. After installation and Prisma generation, Linux CI reads the installed dependencies without creating release evidence or requiring a built frontend.

Moving this `node_modules` alone would break the relative link. Only isolate it with the complete verified copy. If that copy fails verification, leave the cache in place with `CACHE_REQUIRES_WHOLE_RELEASE` and exclude it from projected savings. Assess other copies independently. Keep the original verification rules for older formats. Preserve any previously unresolved broken link or quarantine without rewiring links or backfilling inventories.

Replacements, modified files, unknown links, cross-release sharing and missing or added inventory entries block the corresponding scope. Evaluate caches independently if a whole copy fails. The operation manifest and receipt bind the original release proof. Verify it again after isolation and immediately before deletion. Only the same UUID already in `deleting` may resume with missing entries. Each remaining member must match both inventories, and its link count must equal the number of surviving group members. Preserve everything if the original evidence ceases to verify.

### Audit and interruption handling

In same-device `.retired-copies`, new whole-copy operations use compressed inventories. Cache operations retain separate manifests. Receipts bind the UUID, target, keepers, inventory digest and metadata. Manifest entries include item identity, content digest or link text. Limits are 100,000 items and 32 MiB uncompressed. Keep these internal paths on the restricted host.

1. Inspect the receipt, original path, quarantine path and active release. The next authorized apply prioritizes recovery under the same UUID before any fresh work. Delete only after isolation and revalidation.
2. Missing items are allowed only after entering `deleting`. Remaining items must match. Keep surviving files when the receipt lacks release proof or an itemized deletion manifest, or when a whole-copy receipt has only v2 proof. Legacy whole copies without a manifest can still pass safety checks for manual review and retention as described below. The review digest binds paths, identities, sizes and change times of remaining entries without reading unknown file contents or granting deletion authority.
3. Preserve and review recreated paths, orphan manifests, damaged receipts, missing evidence and changed keepers. Do not clear quarantine or rewrite receipts. Manifests cannot restore deleted files. Actual rollback requires an independent previous release, database compatibility checks and separate authorization.
4. Record a redacted preview, terminal UUID outcome, net free space, audit growth, release health and lock duration. Windows fixtures cannot verify the Linux host lock, real mounts or actual savings.

### Manual retention under the original UUID

A keeper change defers the original operation with `COPY_KEEPERS_CHANGED`. Normal execution also stops if the inventory is durable but the first registration is missing or incomplete. On the restricted host inspect the original UUID, inventory, receipt, source and quarantine. The first command only previews. Use the second only with separate approval after checking `subject`, `keep` and `reviewSha256`. Both use the release lock and reject combinations with `--apply`.

```sh
APP_ENV=production node scripts/prune-application-copies.mjs --review "$UUID"
APP_ENV=production node scripts/prune-application-copies.mjs --retain "$UUID" "$REVIEW_SHA256"
```

An unregistered inventory must uniquely match the original device, inode and full inventory. A torn later receipt row, ambiguous paths, changed evidence or a stale review digest stops review. Retention exclusively creates `<UUID>.retained.json` and preserves the original files and unknown outcome. Future runs verify the retention record and original evidence hashes, permanently exclude that release and cache, and protect quarantine dependencies. Independent batches can proceed. Retained data consumes space and never reenters automatic deletion.

If both paths disappear before the terminal receipt is durable and the keepers have changed, first compare `deleting.verifiedKeep` with the original registration. Manual review also compares the complete operation inventory to the original v3 proof entry by entry, verifies release and successor journals, original marker, health and applicable migration evidence, cache parent or external evidence directory identity, mounts and active references. Missing evidence blocks review. The preview shows `pathState=absent` and `outcome=unknown`. Repeat the preview if the keepers or review contents change. An authorized hold records only the unknown outcome. Never repeat deletion, record success or count these bytes as recovered space.

## Baseline and phased budget

Earlier observations showed about 5.2 GiB free on the system disk and 14 GiB on the data disk. A roughly 22 GB database included 12 GB of events and 6.3 GB of snapshots. One task produced 913 snapshots totaling about 179 MiB in half an hour. Count tables only once. A single burst cannot predict daily net growth. The reported free capacity is insufficient for a second database. Replace the examples below with measured values.

**Phase 0. Measure capacity.** Verify the actual PostgreSQL version, cluster, tablespaces, WAL volumes and backup topology. Sample peak load, a deployment and multiple days. Track available bytes and inodes, allocated blocks, database and relation sizes, resident WAL high water, archive failures, replication slot retention and backup age. Measure generation via [wal_bytes deltas](https://www.postgresql.org/docs/16/monitoring-stats.html) within one statistics reset period. [pg_total_relation_size](https://www.postgresql.org/docs/16/functions-admin.html) includes indexes and TOAST. Avoid double counting. [WAL segments can be recycled](https://www.postgresql.org/docs/16/wal-configuration.html) and archive backlog can increase residency. These references describe PostgreSQL 16. Verify against the installed version.

**Phase 1. Reserve separate capacity.** Example values use GiB and reserve 25% free. Assume cluster data D of 26, allowing 22 for the reported database plus 4 for other databases and global files, excluding separately budgeted WAL. Assume 0.2 per day over 90 days for growth of 18.

| Location | Illustrative budget | Minimum and example size |
|---|---|---|
| Dedicated database volume | (D + 18 growth + 12 resident WAL + 20 maintenance workspace + 4 other) / 0.75 | 106.7, e.g. 128 GiB |
| Encrypted backup in a separate failure domain | (2 × D + 14 archived WAL and manifests) / 0.75 | 88, e.g. 96 GiB |
| Isolated restore rehearsal | Match the target without consuming space on the original or target | e.g. 128 GiB |
| Original and application disks | Keep the old cluster and rollback copy intact. Add release staging, dependencies, builds, logs, manifests and cutover WAL peaks | Defer if any volume is short |

Recalculate resident WAL using measured peaks, maximum archive outage and generation rate. Size archives for total generation over the recovery window and workspace for concurrent rebuilds. Check IOPS, throughput, latency, encryption, persistent mounts and failure domains.

**Phase 2. Rehearse recovery first.** Obtain separate approval for the window, maximum data loss and restoration time. Keep a consistent physical backup, complete WAL chain and controlled configuration on separate storage. Record system ID, timeline, LSN, version, extensions and verification results. Use [pg_verifybackup](https://www.postgresql.org/docs/16/app-pgverifybackup.html) where supported, then actually restore to a chosen point in isolation. Disable outbound access, paid requests, notifications and task consumers. Verify migrations, extensions, constraints, indexes, key table counts and digests, latest chapter revisions, event order, reconstructed snapshots, unsettled charges and task ownership. Measure the recovered point and elapsed time. Resolve discrepancies before switching.

**Phase 3. Cut over and recover from failure.** Only in an authorized database migration window, fence all writers to the original, confirm transactions have ended, record the final commit position and verify replay through it. Keep the original isolated. Check mounts, permissions, cluster identity, single-writer fencing, read-only parity, application health and backups before enabling writes. If the new database has received no writes, isolate it and verify the original before reconnecting. If new writes occurred or are unknown, fence writers, preserve both timelines and WAL, reconcile changes and rehearse a forward repair or validated transfer back. Never point directly at stale data, replay unknown settlements or reactivate historical tasks. Decommissioning old data and backups requires separate approval.

## Monitoring and proposed external alerts

Operators reported five-minute disk and WAL sampling with local logs only. Repository scripts and deployment files cannot establish live operation. Before connecting any channel, authorized staff should verify scheduling, latest success, volume identity, rotation and failure paths. Reuse the sampler. Suggested warning levels are two consecutive samples under 20% free or less than 72 hours remaining. Escalate under 10% or 24 hours. Track inodes, archive delay, resident WAL, backup age and three consecutive missing heartbeats. Tune thresholds from measured load.

Check heartbeats externally to detect host failure. Send only environment and volume codes, time, capacity, trend and alert code. Recipients, channel and test delivery need separate approval. Use managed secrets, TLS, a fixed destination, deduplication by volume and code, rate limits, retry backoff and recovery notices. Exclude paths, logs, SQL, user identities and content. Rehearse alerts, silence, recovery and network loss against an isolated receiver. Alerts must never initiate deletion, purchases or cutover.
