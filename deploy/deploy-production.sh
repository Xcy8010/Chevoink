#!/usr/bin/env bash
set -euo pipefail

# Routine, compatible-schema release. Prepare off the live path. No idle wait,
# task cancellation or automatic whole-script retry. Database changes are limited
# to an exact reviewed migration plan verified below.
REVISION="${1:?candidate SHA}"
ARCHIVE_HASH="${2:?archive digest}"
BASELINE="${3:?expected active SHA}"
ARCHIVE="${4:?archive path}"
MANIFEST="${5:?baseline manifest}"
PUBLICATION="${6:-full}"
[[ "${7:-ordinary}" == ordinary || "${7:-ordinary}" == protect-agents ]]
[[ "$PUBLICATION" == full || "$PUBLICATION" == api-only ]]
[[ "$REVISION" =~ ^[a-f0-9]{40}$ && "$BASELINE" =~ ^[a-f0-9]{40}$ && "$ARCHIVE_HASH" =~ ^[a-f0-9]{64}$ ]]
[[ "$ARCHIVE" == "/tmp/chevoink-$REVISION.tar.gz" && "$MANIFEST" == "/tmp/chevoink-$REVISION-baseline.json" ]]
APP_ROOT=/opt/chevoink
CURRENT="$APP_ROOT/app/current"
STAGE="$APP_ROOT/app/release-$REVISION"
PREVIOUS="$APP_ROOT/app/previous-$BASELINE-for-$REVISION"
WEB_ROOT=/var/www/chevoink/current
JOURNAL="$APP_ROOT/app/.release-$REVISION.jsonl"
[[ "$(pwd -P)" == "$STAGE" && ! -L "$CURRENT" && -d "$CURRENT" && ! -e "$PREVIOUS" && ! -e "$JOURNAL" ]]
[[ "$(id -un)" == ubuntu && -f "$APP_ROOT/shared/app.env" && -S "$HOME/.pm2/rpc.sock" ]]
[[ "$(sha256sum "$ARCHIVE" | cut -d' ' -f1)" == "$ARCHIVE_HASH" ]]
umask 077
exec 9>"$APP_ROOT/app/.release.lock"
flock -n 9
if [[ "$PUBLICATION" == api-only ]]; then
  WEB_INDEX_BEFORE=$(sha256sum "$WEB_ROOT/index.html" | cut -d' ' -f1)
fi
phase() {
  local proof=''
  if [[ "$1" == prepared ]]; then
    [[ "$RUNTIME_HASH" =~ ^[a-f0-9]{64}$ ]]
    proof=',"runtimeSha256":"'"$RUNTIME_HASH"'"'
  fi
  printf '{"revision":"%s","phase":"%s","at":"%s","publication":"%s"%s}\n' "$REVISION" "$1" "$(date -u +%FT%TZ)" "$PUBLICATION" "$proof" >> "$JOURNAL"
}
trap 'echo "[chevoink] release stopped; inspect $JOURNAL and actual paths/process before retrying" >&2' ERR
PINNED_NODE=$(tr -d '\r\n' < .node-version)
[[ "$PINNED_NODE" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
export PATH="$APP_ROOT/runtime/node-v${PINNED_NODE}-linux-x64/bin:$PATH"
export CHEVOINK_NODE_BINARY="$APP_ROOT/runtime/node-v${PINNED_NODE}-linux-x64/bin/node"
[[ -x "$CHEVOINK_NODE_BINARY" && "$(node --version)" == "v$PINNED_NODE" ]]

verify_baseline() {
  node --input-type=module - "$CURRENT" "$MANIFEST" "$BASELINE" <<'JS'
import {readFileSync,lstatSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
const [root,manifestPath,revision]=process.argv.slice(2);
const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
if(manifest.revision!==revision || !manifest.files.length) throw Error('baseline identity mismatch');
for(const file of manifest.files){
  if(!/^(api|shared|prisma)\//.test(file.path) && !['.node-version','package.json','package-lock.json','ecosystem.config.cjs','scripts/prune-application-copies.mjs'].includes(file.path)) throw Error('invalid manifest path');
  const full=resolve(root,file.path);
  if(!full.startsWith(root+'/') || !lstatSync(full).isFile() || createHash('sha256').update(readFileSync(full)).digest('hex')!==file.sha256) throw Error('active source mismatch: '+file.path);
}
if(existsSync(root+'/.chevoink-release.json') && JSON.parse(readFileSync(root+'/.chevoink-release.json','utf8')).revision!==revision) throw Error('active release marker mismatch');
console.log('[chevoink] expected active source verified');
JS
}
snapshot_process() {
  node scripts/production-process-snapshot.mjs
}
verify_baseline
PROCESS_BEFORE=$(snapshot_process)
# The helper accepts byte-identical schemas or an exact reviewed migration plan.
# There is no generic schema override; the optional protected cutover also checks active leases.
MIGRATION_PLAN=$(node scripts/verify-release-migration.mjs plan "$STAGE" "$CURRENT")
if [[ "$MIGRATION_PLAN" == "20270102090000_publication_jobs" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] publication jobs migration requires API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261227080000_ink_assistant" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] ink assistant migration requires API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261112090000_email_account_auth" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] email account migration requires API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261120000100_account_device_sessions" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] account device sessions migration requires API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261119090000_story_profiles" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] story profiles migration requires API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261128_platform_governance" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] governance migrations require API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261126010000_verified_credit_entitlements" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] verified credit entitlements migration requires API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261205_membership" && "$PUBLICATION" != api-only ]] || \
   [[ "$MIGRATION_PLAN" == "20261205120000_membership_jsapi_pilot" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] membership migrations require API-only deployment' >&2
  exit 1
fi
node --input-type=module -e '
import {readFileSync} from "node:fs";import {execFileSync} from "node:child_process";
const p=JSON.parse(readFileSync("package.json","utf8"));
if(process.versions.node!==p.engines.node || execFileSync("npm",["--version"],{encoding:"utf8"}).trim()!==p.engines.npm) throw Error("runtime mismatch");'
if [[ "$MIGRATION_PLAN" == "20261206_agent_device_execution" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] Agent device execution migrations require API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261207090000_credit_reset_cards" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] quota reset card migration requires API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261224080000_app_release_reads" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] app release reads migration requires API-only deployment' >&2
  exit 1
fi
if [[ "$MIGRATION_PLAN" == "20261220000100_admin_workbench" && "$PUBLICATION" != api-only ]]; then
  echo '[chevoink] admin workbench migration requires API-only deployment' >&2
  exit 1
fi
phase preparing
ln -s "$APP_ROOT/shared/app.env" "$STAGE/.env"
npm ci
npm run runtime:verify
npx prisma generate
npm run build:client
[[ -f dist/index.html && "$(readlink "$STAGE/.env")" == "$APP_ROOT/shared/app.env" ]]
verify_baseline
[[ "$(snapshot_process)" == "$PROCESS_BEFORE" ]]
printf '{"revision":"%s","archiveSha256":"%s"}\n' "$REVISION" "$ARCHIVE_HASH" > "$STAGE/.chevoink-release.json"
# Bind the fresh, locked build to its own journal before touching the database
# or stopping the running API. Do not bootstrap a proof from a retired copy.
RUNTIME_HASH=$(node --input-type=module - "$APP_ROOT/app" "$REVISION" <<'JS'
import { readFileSync } from 'node:fs'
import { recordRuntimeProof } from './scripts/prune-application-copies.mjs'
const hash = recordRuntimeProof({ root: process.argv[2], uid: process.getuid(), processes: () => [],
  mountinfo: () => readFileSync('/proc/self/mountinfo', 'utf8') }, process.argv[3])
process.stdout.write(hash)
JS
)
phase prepared
if [[ "$MIGRATION_PLAN" == "20270102235000_ink_chapter_saves" || "$MIGRATION_PLAN" == "20270102090000_publication_jobs" || "$MIGRATION_PLAN" == "20261227080000_ink_assistant" || "$MIGRATION_PLAN" == "20261224080000_app_release_reads" || "$MIGRATION_PLAN" == "20261220000100_admin_workbench" || \
      "$MIGRATION_PLAN" == "20261207090000_credit_reset_cards" || "$MIGRATION_PLAN" == "20261206_agent_device_execution" || "$MIGRATION_PLAN" == "20261205120000_membership_jsapi_pilot" || "$MIGRATION_PLAN" == "20261205_membership" || "$MIGRATION_PLAN" == "20261202010000_email_template_settings" || "$MIGRATION_PLAN" == "20261129032000_agent_next_prompt_supplement" ]] || \
   [[ "$MIGRATION_PLAN" == "20261009010000_quality_finding_span_identity" || "$MIGRATION_PLAN" == "20261019120000_web_fetch_tool_config" || "$MIGRATION_PLAN" == "20261020120000_web_tool_billing" || "$MIGRATION_PLAN" == "20261101120000_admin_model_lifecycle" || "$MIGRATION_PLAN" == "20261106_admin_model_experience" || "$MIGRATION_PLAN" == "20261107010000_app_release_retention" || "$MIGRATION_PLAN" == "20261108120000_site_announcement_reads" || "$MIGRATION_PLAN" == "20261108140000_user_notifications" || "$MIGRATION_PLAN" == "20261112090000_email_account_auth" || "$MIGRATION_PLAN" == "20261114090000_agent_personalization" || "$MIGRATION_PLAN" == "20261114150000_personalization_memory_rules" || "$MIGRATION_PLAN" == "20261115003000_personalization_rule_texts" || "$MIGRATION_PLAN" == "20261119090000_story_profiles" || "$MIGRATION_PLAN" == "20261120000100_account_device_sessions" || "$MIGRATION_PLAN" == "20261125_directed_email" || "$MIGRATION_PLAN" == "20261126010000_verified_credit_entitlements" || "$MIGRATION_PLAN" == "20261128_platform_governance" ]]; then
  DOTENV_CONFIG_QUIET=true node --import dotenv/config scripts/verify-release-migration.mjs before "$STAGE" "$CURRENT" "$STAGE/.release-migration-before.json"
  phase migrating
  npx prisma migrate deploy
  DOTENV_CONFIG_QUIET=true node --import dotenv/config scripts/verify-release-migration.mjs after "$STAGE" "$CURRENT" "$STAGE/.release-migration-after.json"
  phase migrated
fi

# Normal authorized restart with native recovery; no task/accounting edits.
phase stopping
if [[ "${7:-ordinary}" == protect-agents ]]; then
  node scripts/stop-protected-api.mjs "$PROCESS_BEFORE" "$REVISION"
else
  pm2 stop 0
fi
node --input-type=module - "$PROCESS_BEFORE" <<'JS'
import {existsSync} from 'node:fs';
if(existsSync('/proc/'+JSON.parse(process.argv[2]).pid)) throw Error('old API process still exists');
JS
phase stopped
mv -T "$CURRENT" "$PREVIOUS"
mv -T "$STAGE" "$CURRENT"
phase switched
cd "$CURRENT"
pm2 restart ecosystem.config.cjs --only chevoink-api --update-env
snapshot_process >/dev/null
# Only read-only health retries accommodate startup.
for attempt in {1..20}; do
  if curl -fsS --max-time 2 http://127.0.0.1:3001/api/health > "$CURRENT/.release-health.json"; then break; fi
  sleep 1
done
node --input-type=module -e '
import {readFileSync} from "node:fs";
const h=JSON.parse(readFileSync(".release-health.json","utf8"));
if(!h.success || h.data?.appEnv!=="production") throw Error("production health failed");'
phase healthy
if [[ "$PUBLICATION" == full ]]; then
  # Preserve old hashed assets/native downloads; publish the entry page last.
  while IFS= read -r -d '' entry; do
    install -D -m 644 "$entry" "$WEB_ROOT/${entry#dist/}"
  done < <(find dist -type f ! -path dist/index.html -print0)
  install -m 644 dist/index.html "$WEB_ROOT/.index.html.next"
  mv -f "$WEB_ROOT/.index.html.next" "$WEB_ROOT/index.html"
  cmp -s dist/index.html "$WEB_ROOT/index.html"
else
  [[ "$(sha256sum "$WEB_ROOT/index.html" | cut -d' ' -f1)" == "$WEB_INDEX_BEFORE" ]]
fi
pm2 save
# Existing Nginx configuration is unchanged: no reload/fence.
phase completed
echo "[chevoink] deployed $REVISION; previous release retained at $PREVIOUS"
# Cleanup has its own durable receipt and reacquires the same lock without waiting.
# A completed API deployment is never retried because copy cleanup needs review.
trap - ERR
if flock -u 9 && APP_ENV=production node scripts/prune-application-copies.mjs --apply; then
  :
else
  echo "[chevoink] deployment completed; old application copy cleanup needs review (部署已完成，旧副本清理需核对)" >&2
fi
