import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const migrationName = '20261009010000_quality_finding_span_identity'
export const migrationChecksum = '27b78febf135faf99d4d611adf60e1f597e92befb6c961c7a5970153d8a7f21e'
export const fetchMigrationName = '20261019120000_web_fetch_tool_config'
export const fetchMigrationChecksum = '2e318f4b0a2004efdccfad7ad7a3962c4e8346a3da1e58c144aa1646dd034191'
export const webToolBillingMigrationName = '20261020120000_web_tool_billing'
export const webToolBillingMigrationChecksum = 'f7797fe83d78f72a07c9c6e4b8a6cc17ff758db54b1709776f9b1dd35b7933f0'
export const adminModelLifecycleMigrationName = '20261101120000_admin_model_lifecycle'
export const adminModelLifecycleMigrationChecksum = 'ced5cef83baa1d9bfe9ebe54e5c39388e85f7e6ea0ee9aa7c2257958e9181baf'
export const appReleaseRetentionMigrationName = '20261107010000_app_release_retention'
export const appReleaseRetentionMigrationChecksum = '04c0397ce2534083461e58030b7cb8c169ea3e215e2a3d83164481b2d759ccca'
const appReleaseRetentionCandidateSchema = '7873d4e27151613e878436c3323c13dbeff337411e1eb42c7b8b344dfd014c18'
export const announcementReadsMigrationName = '20261108120000_site_announcement_reads'
export const announcementReadsMigrationChecksum = '36096e6622d4f68947252897d15a4a91f5f3c07ffd14dcc0daa8315afdd3dd3c'
const announcementReadsCandidateSchema = '1e33e41db6208c87ff874b522328f301dfabfe3f4ecab0bbff115173e161c856'
const announcementReadsTable = 'site_announcement_reads'
export const userNotificationsMigrationName = '20261108140000_user_notifications'
export const userNotificationsMigrationChecksum = '312ba252d6159c02696f9b60d2eaa31a855f7fc53912479f0ebcaaf643a8f03a'
const userNotificationsCandidateSchema = '19f4edd40b6bc2fb8012a823f0f5581f92ca05258ab38ffb86ae682ef0d1833f'
const userNotificationsTable = 'user_notifications'
export const emailAccountMigrationName = '20261112090000_email_account_auth'
export const emailAccountMigrationChecksum = '07112bd97b8b5163f951d748df6d6681be343b9456866f2329235d9f07b48740'
const emailAccountCandidateSchema = '8d8b27d023654f0330e35f81a12ee1894f0017dce1f31d663a3fd93d77dc1ecc'
export const agentPersonalizationMigrationName = '20261114090000_agent_personalization'
export const agentPersonalizationMigrationChecksum = 'bfdb011141b5fd5a447e6e896aef12e48203b2d199d23ec390629480e1fe6892'
const agentPersonalizationCandidateSchema = 'b55c24ace244e9695ffa4d6733554fa16aa384907e8085766b12922ef12a8302'
export const personalizationRulesMigrationName = '20261114150000_personalization_memory_rules'
export const personalizationRulesMigrationChecksum = 'd41574f1cce335e0046ea6c18a59407a34523a409dd8c1689ceb65e6660f91ba'
const personalizationRulesCandidateSchema = 'fc3dfaaaf9c3d9bc4515e7ac380817bf87b6333a56e9945318393672f58c34d4'
export const personalizationRuleTextsMigrationName = '20261115003000_personalization_rule_texts'
export const personalizationRuleTextsMigrationChecksum = '824fddcfd9d96458709b0b2e00448307d381ce967678cf5077ff139b6da45d18'
const personalizationRuleTextsCandidateSchema = 'cc3c8a349ef54e3baf3e7881202e3c49b6f46b979b9a76163202b801f94ab91c'
export const storyProfilesMigrationName = '20261119090000_story_profiles'
export const storyProfilesMigrationChecksum = 'dec7e25ff65d8d191d277c3477587cede647dd31673ad61eaff86ead7cc58bc6'
const storyProfilesCandidateSchema = 'e2f391cb7853325160d21ef619b0cc94e2ef60e10fcdd5df75050c673ef686a1'
export const deviceSessionsMigrationName = '20261120000100_account_device_sessions'
export const deviceSessionsMigrationChecksum = '0963c42ab6ab7fb1ea765ef8c68491913e76356c976298a0e56841a389913dc7'
const deviceSessionsCandidateSchema = 'e2703020e367b55b2f7df900d6f0f0935364b50f3534625c529ecdc3c5ad3e5e'
const deviceSessionsTable = 'account_device_sessions'
export const directedEmailPlan = '20261125_directed_email'
export const directedEmailMigrations = [
  ['20261124090000_admin_directed_email', 'afbd87d10648998d01b3f8ed71ab13d0d808b132191634fbdfbda1ec195af989'],
  ['20261125050000_admin_email_library', '71c200618bd467170b12b35a0752ee8fdc9a2296a5e2c639c41e984ef2cefa86'],
  ['20261125060000_admin_return_reward', 'e3f77652b8b1e32b538e4df3d4321986d15af483433db5e4ecab48acfd056209'],
]
const directedEmailCandidateSchema = 'a55d3ee026715ce5c32cf9f46c2ddeb0be30e48d816af2f46d9a5577900dbee6'
export const verifiedCreditMigrationName = '20261126010000_verified_credit_entitlements'
export const verifiedCreditMigrationChecksum = 'c3aa054fed8e9418c8e3db00bf539c50942f62680ad0931507d95ee5640e58ea'
export const governancePlan = '20261128_platform_governance'
export const governanceMigrations = [
  ['20261128090000_governance_restrictions', '65b8addb9da0183c375e8cd52f6316e3fb02ca607054c405033fabb11fadc639'],
  ['20261128120020_governance_cases', 'f05029cdd8145909d2d11a40c0f17e8c94a24d5b4499f909b7cf68198f3ce443'],
  ['20261128120030_governance_mail', '2b63bd10ee18bf6a80c04079ee1150ac01dd0c48d033ad300c9a90e1bf693516'],
  ['20261128120040_yunshu_request_links', 'deaa15cce02085a4dc17d2e1d0da86d2f3ec830b3d328466e0bab650feb2ff8e'],
]
const governanceCandidateSchema = 'a5bf90a4cce94a9cf2e0d0098e2d75e93d79919d7bd96c96190988c7963a29ca'
export const emailTemplateSettingsMigrationName = '20261202010000_email_template_settings'
export const emailTemplateSettingsChecksum = 'b5063bb940fc34b77eb013000ff5c88a15433b2b69c8a7c7fe8c13dd2c9219f2'
const emailTemplateSettingsSchema = 'f93de80e06ae4cd5f6c92fbcd112030615830dcc1dc22c7ea125b1ff783ee9da'
export const membershipPlan = '20261205_membership'
export const membershipMigrations = [
  ['20261204090000_formal_membership', '96634f3d65f6c04ba972a3369a85c6ffb738fe463d5c1e0a6a8e36e0a60f2394'],
  ['20261204100000_membership_cycle_activation', '9b8ccec035d8ca1eaa73b0512ced07e69ea58397c5d6f9fba06d18eebfbcf737'],
  ['20261205100000_membership_orders', '742f0bdfe88996825218fab4413172df67960a12219a3d5e6c2c192b61ac7c57'],
  ['20261205110000_membership_refunds', 'f6728351cd43660c1580ce403a76688e77696a41312a0a69cde308e1b233561a'],
]
// Baseline: 743fb64ac3b9a5dddc524ebd64c8ffcee91c9285.
const membershipCandidateSchema = '07773302b30f52d3d5a267d54aa44a55e571303afe26986b7e94817256832280'
export const membershipJsapiMigrationName = '20261205120000_membership_jsapi_pilot'
export const membershipJsapiMigrationChecksum = '3bce0022e36c130ba08e75d90e62e60241808f90b0bd474f153b55466fb537b9'
// Baseline: 4429cbcb06e8d6a421020525b77970219ee74d60.
const membershipJsapiCandidateSchema = 'd4cb14df90fbf6de5c2c9a6e0f2de995c2f15b2d0bef0ac1f76e3ead9d170e97'
export const agentDeviceExecutionPlan = '20261206_agent_device_execution'
export const agentDeviceExecutionMigrations = [
  ['20261206090000_agent_execution_placement', '53bb9a26b1cde522820e84a3fbf12723569bcd6585c473c37175c08a4d78bd20'],
  ['20261206100000_agent_device_execution_placement', '3dcabdd04feea5ff120adb3800d40e102145a98a9359673d86c45cda461434b3'],
  ['20261206103000_agent_device_effect_fence', '448830b42ae71a75ce1cfbeebde26b979130ec38f00d897af5af95d27daec4f9'],
]
// Baseline: 931d6a72f1862c0b7f3382226e9ccf6cf001d2d8 (same schema as membership JSAPI).
const agentDeviceExecutionSchema = '3449137ee9baec394b15a85f57cd05f61d888c9e94d73063fe71c80a97894654'
export const nextPromptMigrationName = '20261129032000_agent_next_prompt_supplement'
export const nextPromptMigrationChecksum = 'ac9d555653350c0e2e71382e3002f3e5a193dad33aad7c839ee753bd608823be'
const nextPromptCandidateSchema = '3ccd5bb7e840bc6509a8f500f2f8d5e5ade473d0f1062f388a5728a04c151c0c'
const verifiedCreditCandidateSchema = 'ff346a3d5845f97654b27000ee0028deef8d35057276f89aaf27df2bf09f1dcc'
export const adminExperiencePlan = '20261106_admin_model_experience'
export const adminExperienceMigrations = [
  ['20261106120000_site_content', 'e482a56f154bc0207c5a221a823869151518a4ac3253c2d5e7ea6c8f928d4bde'],
  ['20261106121000_tester_app_release', '978cc8ec92106adefdf372583960e7af18f8a8444ae383d682a51aeae9dd4d33'],
  ['20261106122000_image_operation', 'e2875436ca2e5280fe742bcc9c9c2e2bfc6a99a01bff9bb2639a0a621ef0569e'],
  ['20261106123000_app_release_validation', '22fa01d898965c11c356f9f1bb311661c24e75cbd6fd0334190d1f69866bf7bc'],
]
// Frozen bdf8032da9970fdbeafdbbee76dba14886d3a75e -> reviewed admin/model candidate.
const adminExperienceCandidateSchema = '47366b5ecb5d6cd6f4029b9134c8164812349b546f24dfc8551184475810f4db'
// Frozen ae6cd5f7d43e77e1a75ce9c4d2dfe3ce60ee568e -> 8ba827a5029010f4ad87e3c6e59a513edb90ce53 schema pair.
const lifecycleCandidateSchema = 'da62c9651530ce93646848e7be0f0634787ef397317a1e4d321e3242ffca265f'
const billingBaselineSchema = 'e7752d3afe61d9e6172404cf5ea93cec78087dab274743804f3a90fd2b01d774'
const billingCandidateSchema = 'f981e01401a19d5a18e0c28556a12cb2fb0b35eefe6a9be2975980da2ddf5afa'
const resetCardsMigrationName = '20261207090000_credit_reset_cards'
const resetCardsMigrationChecksum = '540d1de60cec56013b55c95373844b9634e90f30525f2d02608dcf1a19097d6f'
const resetCardsBaselineSchema = '3449137ee9baec394b15a85f57cd05f61d888c9e94d73063fe71c80a97894654'
const resetCardsCandidateSchema = '7105ac1f429d2aa33fe5cf395330cb266df13371972c4ad57bdab06fa3c5fac1'
const reviewed = new Map([[migrationName, migrationChecksum], [fetchMigrationName, fetchMigrationChecksum],
  [webToolBillingMigrationName, webToolBillingMigrationChecksum], [adminModelLifecycleMigrationName, adminModelLifecycleMigrationChecksum]])
reviewed.set(adminExperiencePlan, createHash('sha256').update(JSON.stringify(adminExperienceMigrations)).digest('hex'))
reviewed.set(appReleaseRetentionMigrationName, appReleaseRetentionMigrationChecksum)
reviewed.set(announcementReadsMigrationName, announcementReadsMigrationChecksum)
reviewed.set(userNotificationsMigrationName, userNotificationsMigrationChecksum)
reviewed.set(emailAccountMigrationName, emailAccountMigrationChecksum)
reviewed.set(agentPersonalizationMigrationName, agentPersonalizationMigrationChecksum)
reviewed.set(personalizationRulesMigrationName, personalizationRulesMigrationChecksum)
reviewed.set(personalizationRuleTextsMigrationName, personalizationRuleTextsMigrationChecksum)
reviewed.set(deviceSessionsMigrationName, deviceSessionsMigrationChecksum)
reviewed.set(directedEmailPlan, createHash('sha256').update(JSON.stringify(directedEmailMigrations)).digest('hex'))
reviewed.set(verifiedCreditMigrationName, verifiedCreditMigrationChecksum)
reviewed.set(governancePlan, createHash('sha256').update(JSON.stringify(governanceMigrations)).digest('hex'))
reviewed.set(emailTemplateSettingsMigrationName, emailTemplateSettingsChecksum)
reviewed.set(membershipPlan, createHash('sha256').update(JSON.stringify(membershipMigrations)).digest('hex'))
reviewed.set(membershipJsapiMigrationName, membershipJsapiMigrationChecksum)
reviewed.set(agentDeviceExecutionPlan, createHash('sha256').update(JSON.stringify(agentDeviceExecutionMigrations)).digest('hex'))
reviewed.set(nextPromptMigrationName, nextPromptMigrationChecksum)
reviewed.set(storyProfilesMigrationName, storyProfilesMigrationChecksum)
const fullHistoryPlans = new Set([adminExperiencePlan, appReleaseRetentionMigrationName, announcementReadsMigrationName, userNotificationsMigrationName, emailAccountMigrationName, agentPersonalizationMigrationName, personalizationRulesMigrationName, personalizationRuleTextsMigrationName, storyProfilesMigrationName, deviceSessionsMigrationName])
const oldIndex = 'quality_findings_report_id_source_signal_evidence_hash_key'
fullHistoryPlans.add(directedEmailPlan)
fullHistoryPlans.add(verifiedCreditMigrationName)
fullHistoryPlans.add(governancePlan)
reviewed.set(resetCardsMigrationName, resetCardsMigrationChecksum)
fullHistoryPlans.add(resetCardsMigrationName)
export const appReleaseReadsMigrationName = '20261224080000_app_release_reads'
export const appReleaseReadsMigrationChecksum = '8847d932d9c375c4726f7a9966033aaafc74630b5a0c5772298fda0806ab5836'
const appReleaseReadsBaselineSchema = '0891e60e1c44654e90586dc97a9d1cbef3fbc548394d3283aa5e8709ea2c9e1f'
const appReleaseReadsCandidateSchema = '24744fa6fcfc095aa9117796cb2c6d7334b26f2b2a011a6e063840cfc3e9e6f3'
reviewed.set(appReleaseReadsMigrationName, appReleaseReadsMigrationChecksum)
fullHistoryPlans.add(appReleaseReadsMigrationName)
const inkMigration = '20261227080000_ink_assistant'
reviewed.set(inkMigration, 'b572cea8db7ebb531272c0ed46a4ff87dc47d9303ba0393ea105eab030764d37')
fullHistoryPlans.add(inkMigration)
const publicationMigration = '20270102090000_publication_jobs'
const publicationSchema = '402f36e5cda58ee67387ca85937ebf649b26dd3b265192d0d39f22cbe173853b'
reviewed.set(publicationMigration, '29ab94d3ea1ac1087c28e6af83dbda5fbf55e4d02d914aabeed0fab65d3f918b')
fullHistoryPlans.add(publicationMigration)
const savesMigration = '20270102235000_ink_chapter_saves'
reviewed.set(savesMigration, '5d5101991bbdc4c0e7fce207e0550a63ced958ea6b104bd16d8cccb0e4074d74')
fullHistoryPlans.add(savesMigration)
const workbench = '20261220000100_admin_workbench'
reviewed.set(workbench, 'd24127df0ee2c5d8f6a28edea59194f07a60d738f965062399c5e77b9ac31bb8')
fullHistoryPlans.add(workbench)
fullHistoryPlans.add(nextPromptMigrationName)
fullHistoryPlans.add(emailTemplateSettingsMigrationName)
fullHistoryPlans.add(membershipPlan)
fullHistoryPlans.add(membershipJsapiMigrationName)
fullHistoryPlans.add(agentDeviceExecutionPlan)
const newIndex = 'quality_findings_report_source_signal_span_key'
const oldDeclaration = '@@unique([reportId, source, signal, evidenceHash])'
const newDeclaration = '@@unique([reportId, source, signal, startOffset, endOffset, evidenceHash], map: "quality_findings_report_source_signal_span_key")'
const digest = value => createHash('sha256').update(value).digest('hex')
function files(root, relative = '') {
  return readdirSync(path.join(root, relative)).sort().flatMap(name => {
    const key = relative ? `${relative}/${name}` : name
    const stat = lstatSync(path.join(root, key))
    if (stat.isDirectory()) return files(root, key)
    if (!stat.isFile()) throw Error('Unexpected migration filesystem entry')
    return [[key, digest(readFileSync(path.join(root, key)))]]
  })
}

/** Ordinary releases stay byte-identical. These exact reviewed exceptions cannot
 * authorize unrelated schema edits, historical checksum changes or extra SQL. */
export function releaseMigrationPlan(candidate, baseline) {
  const next = readFileSync(path.join(candidate, 'prisma/schema.prisma'), 'utf8')
  const previous = readFileSync(path.join(baseline, 'prisma/schema.prisma'), 'utf8')
  const currentFiles = files(path.join(candidate, 'prisma/migrations'))
  const oldFiles = files(path.join(baseline, 'prisma/migrations'))
  if (next === previous && JSON.stringify(currentFiles) === JSON.stringify(oldFiles)) return 'routine'
  const inkTarget = inkMigration + '/migration.sql'
  const publicationTarget = publicationMigration + '/migration.sql'
  const savesTarget = savesMigration + '/migration.sql'
  if (next === previous && digest(next.replaceAll('\r\n', '\n')) === publicationSchema
    && oldFiles.find(([name]) => name === publicationTarget)?.[1] === reviewed.get(publicationMigration)
    && !oldFiles.some(([name]) => name === savesTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== savesTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === savesTarget)?.[1] === reviewed.get(savesMigration)) return savesMigration
  if (digest(previous.replaceAll('\r\n', '\n')) === appReleaseReadsCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === publicationSchema
    && oldFiles.find(([name]) => name === inkTarget)?.[1] === reviewed.get(inkMigration)
    && !oldFiles.some(([name]) => name === publicationTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== publicationTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === publicationTarget)?.[1] === reviewed.get(publicationMigration)) return publicationMigration
  if (next === previous && digest(previous.replaceAll('\r\n', '\n')) === appReleaseReadsCandidateSchema
    && !oldFiles.some(([name]) => name === inkTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== inkTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === inkTarget)?.[1] === reviewed.get(inkMigration)) return inkMigration
  const releaseReadsTarget = appReleaseReadsMigrationName + '/migration.sql'
  if (digest(previous.replaceAll('\r\n', '\n')) === appReleaseReadsBaselineSchema
    && digest(next.replaceAll('\r\n', '\n')) === appReleaseReadsCandidateSchema
    && !oldFiles.some(([name]) => name === releaseReadsTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== releaseReadsTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === releaseReadsTarget)?.[1] === appReleaseReadsMigrationChecksum) return appReleaseReadsMigrationName
  const resetCardsTarget = `${resetCardsMigrationName}/migration.sql`
  const workbenchTarget = `${workbench}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === resetCardsCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === '0891e60e1c44654e90586dc97a9d1cbef3fbc548394d3283aa5e8709ea2c9e1f'
    && !oldFiles.some(([name]) => name === workbenchTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== workbenchTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === workbenchTarget)?.[1] === reviewed.get(workbench)) return workbench
  if (digest(previous.replaceAll('\r\n', '\n')) === resetCardsBaselineSchema
    && digest(next.replaceAll('\r\n', '\n')) === resetCardsCandidateSchema
    && !oldFiles.some(([name]) => name === resetCardsTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== resetCardsTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === resetCardsTarget)?.[1] === resetCardsMigrationChecksum) return resetCardsMigrationName
  const agentDeviceTargets = new Map(agentDeviceExecutionMigrations.map(([name, hash]) => [name + '/migration.sql', hash]))
  if (digest(previous.replaceAll('\r\n', '\n')) === membershipJsapiCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === agentDeviceExecutionSchema
    && !oldFiles.some(([name]) => agentDeviceTargets.has(name))
    && JSON.stringify(currentFiles.filter(([name]) => !agentDeviceTargets.has(name))) === JSON.stringify(oldFiles)
    && [...agentDeviceTargets].every(([name, hash]) => currentFiles.some(([file, actual]) => file === name && actual === hash))) return agentDeviceExecutionPlan
  const membershipJsapiTarget = `${membershipJsapiMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === membershipCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === membershipJsapiCandidateSchema
    && !oldFiles.some(([name]) => name === membershipJsapiTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== membershipJsapiTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === membershipJsapiTarget)?.[1] === membershipJsapiMigrationChecksum) return membershipJsapiMigrationName
  const membershipTargets = new Map(membershipMigrations.map(([name, sum]) => [`${name}/migration.sql`, sum]))
  if (digest(previous.replaceAll('\r\n', '\n')) === emailTemplateSettingsSchema
    && digest(next.replaceAll('\r\n', '\n')) === membershipCandidateSchema
    && !oldFiles.some(([name]) => membershipTargets.has(name))
    && JSON.stringify(currentFiles.filter(([name]) => !membershipTargets.has(name))) === JSON.stringify(oldFiles)
    && [...membershipTargets].every(([name, sum]) => currentFiles.find(([file]) => file === name)?.[1] === sum)) return membershipPlan
  const emailSettingsTarget = `${emailTemplateSettingsMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === nextPromptCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === emailTemplateSettingsSchema
    && !oldFiles.some(([name]) => name === emailSettingsTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== emailSettingsTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === emailSettingsTarget)?.[1] === emailTemplateSettingsChecksum) return emailTemplateSettingsMigrationName
  const nextPromptTarget = `${nextPromptMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === governanceCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === nextPromptCandidateSchema
    && !oldFiles.some(([name]) => name === nextPromptTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== nextPromptTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === nextPromptTarget)?.[1] === nextPromptMigrationChecksum) return nextPromptMigrationName
  const governanceTargets = new Map(governanceMigrations.map(([name, sum]) => [`${name}/migration.sql`, sum]))
  if (digest(previous.replaceAll('\r\n', '\n')) === verifiedCreditCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === governanceCandidateSchema
    && !oldFiles.some(([name]) => governanceTargets.has(name))
    && JSON.stringify(currentFiles.filter(([name]) => !governanceTargets.has(name))) === JSON.stringify(oldFiles)
    && [...governanceTargets].every(([name, sum]) => currentFiles.some(([file, hash]) => file === name && hash === sum))) return governancePlan
  const verifiedCreditTarget = `${verifiedCreditMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === directedEmailCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === verifiedCreditCandidateSchema
    && !oldFiles.some(([name]) => name === verifiedCreditTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== verifiedCreditTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === verifiedCreditTarget)?.[1] === verifiedCreditMigrationChecksum) return verifiedCreditMigrationName
  const emailTargets = new Map(directedEmailMigrations.map(([name, hash]) => [`${name}/migration.sql`, hash]))
  if (digest(previous.replaceAll('\r\n', '\n')) === deviceSessionsCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === directedEmailCandidateSchema
    && !oldFiles.some(([name]) => emailTargets.has(name))
    && JSON.stringify(currentFiles.filter(([name]) => !emailTargets.has(name))) === JSON.stringify(oldFiles)
    && [...emailTargets].every(([name, hash]) => currentFiles.some(([file, actual]) => file === name && actual === hash))) return directedEmailPlan
  const deviceTarget = `${deviceSessionsMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === storyProfilesCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === deviceSessionsCandidateSchema
    && !oldFiles.some(([name]) => name === deviceTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== deviceTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === deviceTarget)?.[1] === deviceSessionsMigrationChecksum) return deviceSessionsMigrationName
  const profileTarget = `${storyProfilesMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === personalizationRuleTextsCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === storyProfilesCandidateSchema
    && !oldFiles.some(([name]) => name === profileTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== profileTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === profileTarget)?.[1] === storyProfilesMigrationChecksum) return storyProfilesMigrationName
  const ruleTextsTarget = `${personalizationRuleTextsMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === personalizationRulesCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === personalizationRuleTextsCandidateSchema
    && !oldFiles.some(([name]) => name === ruleTextsTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== ruleTextsTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === ruleTextsTarget)?.[1] === personalizationRuleTextsMigrationChecksum) return personalizationRuleTextsMigrationName
  const rulesTarget = `${personalizationRulesMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === agentPersonalizationCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === personalizationRulesCandidateSchema
    && !oldFiles.some(([name]) => name === rulesTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== rulesTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === rulesTarget)?.[1] === personalizationRulesMigrationChecksum) return personalizationRulesMigrationName
  const personalizationTarget = `${agentPersonalizationMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === emailAccountCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === agentPersonalizationCandidateSchema
    && !oldFiles.some(([name]) => name === personalizationTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== personalizationTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === personalizationTarget)?.[1] === agentPersonalizationMigrationChecksum) return agentPersonalizationMigrationName
  const emailTarget = `${emailAccountMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === userNotificationsCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === emailAccountCandidateSchema
    && !oldFiles.some(([name]) => name === emailTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== emailTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === emailTarget)?.[1] === emailAccountMigrationChecksum) return emailAccountMigrationName
  const notificationTarget = `${userNotificationsMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === announcementReadsCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === userNotificationsCandidateSchema
    && !oldFiles.some(([name]) => name === notificationTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== notificationTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === notificationTarget)?.[1] === userNotificationsMigrationChecksum) return userNotificationsMigrationName
  const announcementTarget = `${announcementReadsMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === appReleaseRetentionCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === announcementReadsCandidateSchema
    && !oldFiles.some(([name]) => name === announcementTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== announcementTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === announcementTarget)?.[1] === announcementReadsMigrationChecksum) return announcementReadsMigrationName
  const retentionTarget = `${appReleaseRetentionMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === adminExperienceCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === appReleaseRetentionCandidateSchema
    && !oldFiles.some(([name]) => name === retentionTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== retentionTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === retentionTarget)?.[1] === appReleaseRetentionMigrationChecksum) return appReleaseRetentionMigrationName
  const experienceTargets = new Map(adminExperienceMigrations.map(([name, hash]) => [`${name}/migration.sql`, hash]))
  if (digest(previous.replaceAll('\r\n', '\n')) === lifecycleCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === adminExperienceCandidateSchema
    && !oldFiles.some(([name]) => experienceTargets.has(name))
    && JSON.stringify(currentFiles.filter(([name]) => !experienceTargets.has(name))) === JSON.stringify(oldFiles)
    && [...experienceTargets].every(([name, hash]) => currentFiles.find(([file]) => file === name)?.[1] === hash)) return adminExperiencePlan
  const lifecycleTarget = `${adminModelLifecycleMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === billingCandidateSchema
    && digest(next.replaceAll('\r\n', '\n')) === lifecycleCandidateSchema
    && !oldFiles.some(([name]) => name === lifecycleTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== lifecycleTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === lifecycleTarget)?.[1] === adminModelLifecycleMigrationChecksum) return adminModelLifecycleMigrationName
  const billingTarget = `${webToolBillingMigrationName}/migration.sql`
  if (digest(previous.replaceAll('\r\n', '\n')) === billingBaselineSchema
    && digest(next.replaceAll('\r\n', '\n')) === billingCandidateSchema
    && !oldFiles.some(([name]) => name === billingTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== billingTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === billingTarget)?.[1] === webToolBillingMigrationChecksum) return webToolBillingMigrationName
  const fetchTarget = `${fetchMigrationName}/migration.sql`
  if (next === previous && !oldFiles.some(([name]) => name === fetchTarget)
    && JSON.stringify(currentFiles.filter(([name]) => name !== fetchTarget)) === JSON.stringify(oldFiles)
    && currentFiles.find(([name]) => name === fetchTarget)?.[1] === fetchMigrationChecksum) return fetchMigrationName
  if (previous.split(oldDeclaration).length !== 2 || next !== previous.replace(oldDeclaration, newDeclaration)) throw Error('Unapproved schema change')
  const target = `${migrationName}/migration.sql`
  if (oldFiles.some(([name]) => name === target)
    || JSON.stringify(currentFiles.filter(([name]) => name !== target)) !== JSON.stringify(oldFiles)
    || currentFiles.find(([name]) => name === target)?.[1] !== migrationChecksum) throw Error('Unapproved migration change')
  return migrationName
}

export function assertMigrationState(rows, checksums, phase, before, plan = migrationName) {
  if (!reviewed.has(plan)) throw Error('Unapproved migration plan')
  if (!['before', 'after'].includes(phase)) throw Error('Invalid migration verification phase')
  const expected = new Map(checksums)
  const additions = plan === adminExperiencePlan ? new Map(adminExperienceMigrations)
    : plan === governancePlan ? new Map(governanceMigrations)
    : plan === membershipPlan ? new Map(membershipMigrations)
    : plan === agentDeviceExecutionPlan ? new Map(agentDeviceExecutionMigrations)
    : plan === directedEmailPlan ? new Map(directedEmailMigrations) : new Map([[plan, reviewed.get(plan)]])
  for (const [name, hash] of additions) {
    if (checksums.find(([key]) => key === name)?.[1] !== hash) throw Error('Approved migration files are missing or changed')
    if (phase === 'before') expected.delete(name)
  }
  if (rows.length !== expected.size) throw Error('Unexpected pending, duplicate or additional migration')
  if (phase === 'after') assertMigrationState(before, checksums, 'before', undefined, plan)
  const previous = new Map((before ?? []).map(row => [row.migration_name, row]))
  for (const row of rows) {
    if (!expected.has(row.migration_name) || !/^[a-f0-9]{64}$/.test(row.checksum)
      || !row.finished_at || row.rolled_back_at || !Number.isInteger(row.applied_steps_count) || row.applied_steps_count < 1) throw Error('Migration history is not fully verified')
    if (fullHistoryPlans.has(plan) && !/^[a-f0-9]{32}$/.test(row.historyHash)) throw Error('Migration history fingerprint missing')
    if (phase === 'after') {
      if (additions.has(row.migration_name)) {
        if (row.checksum !== additions.get(row.migration_name)) throw Error('New migration checksum mismatch')
      } else {
        const old = previous.get(row.migration_name)
        if (!old || row.checksum !== old.checksum || new Date(row.finished_at).toISOString() !== new Date(old.finished_at).toISOString()
          || row.applied_steps_count !== old.applied_steps_count
          || (fullHistoryPlans.has(plan) && row.historyHash !== old.historyHash)) throw Error('Historical migration changed during deployment')
      }
    }
    expected.delete(row.migration_name)
  }
  if (expected.size) throw Error('Historical migration is pending')
}

/** Only a digest of an existing row enters evidence, never its credential. */
export function fetchSeedEvidence(row) {
  return row ? { hash: digest(JSON.stringify(row)), disabledSeed: row.id === 'tool-web-fetch' && row.key === 'tool:web-fetch'
    && row.ownerUserId === null && row.provider === 'unconfigured' && row.modelName === 'unconfigured'
    && row.baseUrl === null && row.apiKeyCiphertext === null && row.tier === 'tool_fetch'
    && row.enabled === false && row.selectable === false && row.isDefault === false
    && row.multiplierBps === 10000 && row.metadata?.modelKind === 'web_fetch' } : null
}
export function assertFetchSeed(after, before) {
  if (!after || (before ? after.hash !== before.hash : !after.disabledSeed)) throw Error('Fetch seed changed existing configuration or is not disabled/keyless')
}

/** Protected catalog hashes are computed inside PostgreSQL; no secret columns leave the DB. */
export function assertWebToolBillingState(after, before) {
  const keys = ['tool:web-fetch', 'tool:web-search']
  if (JSON.stringify(before.targets.map(row => row.key)) !== JSON.stringify(keys)
    || JSON.stringify(after.targets.map(row => row.key)) !== JSON.stringify(keys)
    || JSON.stringify(after.others) !== JSON.stringify(before.others)
    || after.calls !== 0 || after.audit.length !== keys.length) throw Error('Web tool migration scope mismatch')
  for (const row of after.targets) {
    const original = before.targets.find(item => item.key === row.key)
    const audit = after.audit.find(item => item.key === row.key)
    if (!/^[a-f0-9]{32}$/.test(row.protectedHash) || row.protectedHash !== original.protectedHash || row.multiplierBps !== 10000
      || !audit || audit.previousMultiplier !== original.multiplierBps
      || new Date(audit.previousUpdatedAt).toISOString() !== new Date(original.updatedAt).toISOString()
      || new Date(row.updatedAt).toISOString() !== new Date(audit.appliedAt).toISOString()) throw Error('Web tool price or protected configuration changed')
  }
}

const lifecycleTables = ['admin_model_diagnostics', 'ai_model_config_versions', 'ai_model_system_bindings']
const lifecycleRoles = ['basic', 'speed', 'tool:image-generation', 'tool:image-vision', 'tool:web-fetch', 'tool:web-search']
// pg_catalog format_type/default expressions for exactly the reviewed SQL, including nullable additions.
export const lifecycleColumns = [
  ['ai_model_configs', [['revision', 'integer', true, '1'], ['archived_at', 'timestamp(3) without time zone'], ['archived_by_id', 'character varying(64)'], ['archive_reason', 'character varying(1000)']]],
  ['agent_runs', [['model_config_id', 'character varying(64)'], ['model_config_revision', 'integer'], ['model_price_snapshot', 'jsonb']]],
  ['agent_schedules', [['model_config_id', 'character varying(64)']]],
  ['web_tool_calls', [['model_config_id', 'character varying(64)'], ['model_config_revision', 'integer']]],
  ['ai_model_system_bindings', [['role_key', 'character varying(96)', true], ['model_config_id', 'character varying(64)', true], ['revision', 'integer', true, '1'], ['updated_at', 'timestamp(3) without time zone', true, 'CURRENT_TIMESTAMP']]],
  ['admin_model_diagnostics', [['id', 'character varying(64)', true], ['admin_id', 'character varying(64)', true], ['model_config_id', 'character varying(64)', true], ['config_revision', 'character varying(96)', true], ['request_key', 'character varying(100)', true], ['mode', 'character varying(24)', true], ['status', 'character varying(24)', true], ['fee_identity', 'character varying(128)', true], ['fee_owner', 'character varying(24)', true, "'platform'::character varying"], ['fee_status', 'character varying(24)', true, "'not_requested'::character varying"], ['result', 'jsonb', true], ['created_at', 'timestamp(3) without time zone', true, 'CURRENT_TIMESTAMP'], ['updated_at', 'timestamp(3) without time zone', true, 'CURRENT_TIMESTAMP']]],
  ['ai_model_config_versions', [['model_config_id', 'character varying(64)', true], ['revision', 'integer', true], ['tier', 'character varying(24)'], ['provider', 'character varying(40)', true], ['model_name', 'character varying(160)', true], ['base_url', 'character varying(512)'], ['api_key_ciphertext', 'text'], ['multiplier_bps', 'integer', true], ['metadata', 'jsonb'], ['created_at', 'timestamp(3) without time zone', true, 'CURRENT_TIMESTAMP']]],
].flatMap(([table, columns]) => columns.map(([name, type, required = false, defaultValue = null]) => ({ table, name, type, required, defaultValue })))
export const lifecycleIndexes = [
  ['ai_model_system_bindings_pkey', 'ai_model_system_bindings', true, ['role_key']],
  ['ai_model_system_bindings_model_config_id_idx', 'ai_model_system_bindings', false, ['model_config_id']],
  ['admin_model_diagnostics_pkey', 'admin_model_diagnostics', true, ['id']],
  ['admin_model_diagnostics_fee_identity_key', 'admin_model_diagnostics', true, ['fee_identity']],
  ['admin_model_diagnostics_admin_id_request_key_key', 'admin_model_diagnostics', true, ['admin_id', 'request_key']],
  ['admin_model_diagnostics_model_config_id_created_at_idx', 'admin_model_diagnostics', false, ['model_config_id', 'created_at']],
  ['admin_model_diagnostics_admin_id_created_at_idx', 'admin_model_diagnostics', false, ['admin_id', 'created_at']],
  ['ai_model_config_versions_pkey', 'ai_model_config_versions', true, ['model_config_id', 'revision']],
].map(([name, table, unique, columns]) => ({ name, table, unique, columns, valid: true, ready: true, partial: false, expression: false }))
const ordered = rows => [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
function sameRows(actual, expected) { return JSON.stringify(ordered(actual)) === JSON.stringify(ordered(expected)) }
export function assertAdminModelLifecycleState(state, phase, before) {
  if (!['before', 'after'].includes(phase)) throw Error('Invalid lifecycle phase')
  if (!/^[a-f0-9]{32}$/.test(state.catalog.hash) || !Number.isInteger(state.catalog.count)
    || !sameRows(state.roles.map(row => row.role), lifecycleRoles)
    || new Set(state.roles.map(row => row.id)).size !== 6 || state.roles.some(row => typeof row.id !== 'string' || !row.id)) throw Error('Lifecycle role baseline mismatch')
  if (phase === 'before') {
    if (state.tables.length || state.columns.length) throw Error('Lifecycle objects already exist')
    return
  }
  assertAdminModelLifecycleState(before, 'before')
  if (!sameRows(state.tables, lifecycleTables) || !sameRows(state.columns, lifecycleColumns)
    || !sameRows(state.indexes, lifecycleIndexes)
    || !sameRows(state.foreignKeys, ['ai_model_config_versions', 'ai_model_system_bindings'].map(table => ({ table,
      columns: ['model_config_id'], target: 'ai_model_configs', targetColumns: ['id'], onDelete: 'a', onUpdate: 'a', valid: true })))
    || !sameRows(state.roles, before.roles) || JSON.stringify(state.catalog) !== JSON.stringify(before.catalog)
    || !sameRows(state.bindings.map(({ role, id, revision, hasUpdatedAt }) => ({ role, id, revision, hasUpdatedAt })),
      before.roles.map(row => ({ ...row, revision: 1, hasUpdatedAt: true })))
    || Object.values(state.invalid).some(value => value !== 0)) throw Error('Lifecycle migration objects, bindings or protected configuration mismatch')
}

/** Read-only catalog inspection; credentials are hashed in PostgreSQL and never selected. */
export async function readAdminModelLifecycleState(tx, phase) {
  const tableList = lifecycleTables.map(name => `'${name}'`).join(',')
  const pairs = lifecycleColumns.map(({ table, name }) => `('${table}','${name}')`).join(',')
  const tableRows = await tx.$queryRawUnsafe(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname IN (${tableList}) AND c.relkind='r' ORDER BY c.relname`)
  const columns = await tx.$queryRawUnsafe(`SELECT c.relname AS table, a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type,
    a.attnotnull AS required, pg_get_expr(d.adbin,d.adrelid) AS "defaultValue"
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE n.nspname=current_schema() AND a.attnum>0 AND NOT a.attisdropped
      AND (c.relname IN (${tableList}) OR (c.relname,a.attname) IN (${pairs})) ORDER BY c.relname,a.attnum`)
  const roles = await tx.$queryRawUnsafe(`SELECT CASE WHEN tier IN ('speed','basic') THEN tier ELSE key END AS role, id
    FROM ai_model_configs WHERE owner_user_id IS NULL
      AND key IN ('builtin:speed','builtin:basic','tool:image-generation','tool:image-vision','tool:web-search','tool:web-fetch') ORDER BY role`)
  const [catalog] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS count,
    md5(coalesce(string_agg(md5((to_jsonb(c) - 'revision' - 'archived_at' - 'archived_by_id' - 'archive_reason')::text), '' ORDER BY c.id), '')) AS hash
    FROM ai_model_configs c`)
  const state = { tables: tableRows.map(row => row.name), columns, roles, catalog }
  if (phase === 'before') return state
  const indexes = await tx.$queryRawUnsafe(`SELECT c.relname AS name, t.relname AS table, i.indisunique AS unique,
    ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(num,ord)
      JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num ORDER BY k.ord) AS columns,
    i.indisvalid AS valid, i.indisready AS ready, i.indpred IS NOT NULL AS partial, i.indexprs IS NOT NULL AS expression
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname=current_schema() AND t.relname IN (${tableList}) ORDER BY c.relname`)
  const foreignKeys = await tx.$queryRawUnsafe(`SELECT t.relname AS table,
    ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY x(num,ord)
      JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=x.num ORDER BY x.ord) AS columns,
    r.relname AS target, ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY x(num,ord)
      JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=x.num ORDER BY x.ord) AS "targetColumns",
    k.confdeltype::text AS "onDelete", k.confupdtype::text AS "onUpdate", k.convalidated AS valid
    FROM pg_constraint k JOIN pg_class t ON t.oid=k.conrelid JOIN pg_class r ON r.oid=k.confrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname=current_schema() AND k.contype='f' AND t.relname IN (${tableList}) ORDER BY t.relname`)
  const bindings = await tx.$queryRawUnsafe('SELECT role_key AS role, model_config_id AS id, revision, updated_at IS NOT NULL AS "hasUpdatedAt" FROM ai_model_system_bindings ORDER BY role_key')
  // Only the new fields are inspected. No author, ledger or running-task snapshot is taken.
  const [invalid] = await tx.$queryRawUnsafe(`SELECT
    (SELECT count(*)::int FROM ai_model_configs WHERE revision<>1 OR archived_at IS NOT NULL OR archived_by_id IS NOT NULL OR archive_reason IS NOT NULL) AS configs,
    (SELECT count(*)::int FROM agent_runs WHERE model_config_id IS NOT NULL OR model_config_revision IS NOT NULL OR model_price_snapshot IS NOT NULL) AS runs,
    (SELECT count(*)::int FROM agent_schedules WHERE model_config_id IS NOT NULL) AS schedules,
    (SELECT count(*)::int FROM web_tool_calls WHERE model_config_id IS NOT NULL OR model_config_revision IS NOT NULL) AS calls,
    (SELECT count(*)::int FROM admin_model_diagnostics) AS diagnostics,
    (SELECT count(*)::int FROM ai_model_config_versions) AS versions`)
  return { ...state, indexes, foreignKeys, bindings, invalid }
}

const adminExperienceTables = ['site_contents', 'site_content_versions', 'user_legal_consents', 'tester_entitlements',
  'app_releases', 'app_release_channels', 'app_release_operations', 'image_operations']
// Frozen from the four exact SQL files applied in an isolated PostgreSQL database.
export const adminExperienceCatalogHash = 'ea8e4194253f74a11c51ce775ab5633345fdc724be383ea3c2ba4123ecd2e61b'
export function adminExperienceCatalogDigest(state) {
  return digest(JSON.stringify(['tables', 'columns', 'indexes', 'constraints'].map(key => [key, state[key].map(row => JSON.stringify(row)).sort()])))
}
export function assertAdminExperienceState(state, phase, before) {
  if (!['before', 'after'].includes(phase)) throw Error('Invalid admin experience phase')
  const empty = { tables: [{ name: 'credit_accounts', kind: 'r' }], columns: [], indexes: [], constraints: [] }
  if (phase === 'before') {
    if (adminExperienceCatalogDigest(state) !== adminExperienceCatalogDigest(empty)) throw Error('Admin experience objects already exist or baseline is missing')
    return
  }
  assertAdminExperienceState(before, 'before')
  if (adminExperienceCatalogDigest(state) !== adminExperienceCatalogHash) throw Error('Admin experience catalog mismatch')
}

/** Catalog only: no user rows, balances, content, provider keys or policy snapshots. */
export async function readAdminExperienceState(tx) {
  const tableList = adminExperienceTables.map(name => `'${name}'`).join(',')
  const tables = await tx.$queryRawUnsafe(`SELECT c.relname AS name, c.relkind::text AS kind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname IN (${tableList}, 'credit_accounts') ORDER BY c.relname`)
  const columns = await tx.$queryRawUnsafe(`SELECT c.relname AS table, a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type,
    a.attnotnull AS required, pg_get_expr(d.adbin,d.adrelid) AS "defaultValue"
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE n.nspname=current_schema() AND a.attnum>0 AND NOT a.attisdropped
      AND (c.relname IN (${tableList}) OR (c.relname='credit_accounts' AND a.attname='tester_topup_sequence')) ORDER BY c.relname,a.attnum`)
  const indexes = await tx.$queryRawUnsafe(`SELECT t.relname AS table, c.relname AS name, pg_get_indexdef(i.indexrelid) AS definition,
    i.indisvalid AS valid, i.indisready AS ready
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname=current_schema() AND t.relname IN (${tableList}) ORDER BY t.relname,c.relname`)
  const constraints = await tx.$queryRawUnsafe(`SELECT t.relname AS table, k.conname AS name, k.contype::text AS kind,
    pg_get_constraintdef(k.oid) AS definition, k.convalidated AS valid
    FROM pg_constraint k JOIN pg_class t ON t.oid=k.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname=current_schema() AND t.relname IN (${tableList}) ORDER BY t.relname,k.conname`)
  return { tables, columns, indexes, constraints }
}

// Exact additive retention-claim DDL. No claim writer runs until the API restart.
export const retentionColumns = [
  ['release_id', 'character varying(64)', true], ['operation_id', 'character varying(36)', true],
  ['artifact_sha256', 'character varying(64)', true], ['quarantine_name', 'character varying(128)', true],
  ['trigger_operation_id', 'character varying(100)'], ['state', 'character varying(24)', true, "'pending'::character varying"],
  ['error_code', 'character varying(80)'], ['created_at', 'timestamp(3) without time zone', true, 'CURRENT_TIMESTAMP'],
  ['updated_at', 'timestamp(3) without time zone', true], ['completed_at', 'timestamp(3) without time zone'],
].map(([name, type, required = false, defaultValue = null]) => ({ name, type, required, defaultValue }))
export const retentionIndexes = [
  ['app_release_retirements_pkey', true, ['release_id']],
  ['app_release_retirements_operation_id_key', true, ['operation_id']],
  ['app_release_retirements_state_created_at_idx', false, ['state', 'created_at']],
].map(([name, unique, columns]) => ({ name, unique, columns, definition: `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${name} ON public.app_release_retirements USING btree (${columns.join(', ')})`, valid: true, ready: true, partial: false, expression: false }))
export const retentionConstraints = [
  { name: 'app_release_retirements_pkey', kind: 'p', definition: 'PRIMARY KEY (release_id)', valid: true },
  { name: 'app_release_retirements_release_id_fkey', kind: 'f', definition: 'FOREIGN KEY (release_id) REFERENCES app_releases(id) ON UPDATE CASCADE ON DELETE RESTRICT', valid: true },
]
const retentionState = { tables: [{ name: 'app_release_retirements', kind: 'r' }], columns: retentionColumns,
  indexes: retentionIndexes, constraints: retentionConstraints, rowCount: 0 }
const announcementReadsState = {
  tables: [{ name: announcementReadsTable, kind: 'r' }],
  columns: ['user_id', 'version_id'].map(name => ({ name, type: 'character varying(64)', required: true, defaultValue: null })),
  indexes: [
    ['site_announcement_reads_pkey', true, ['user_id', 'version_id']],
    ['site_announcement_reads_version_id_idx', false, ['version_id']],
  ].map(([name, unique, columns]) => ({
    name, unique, columns, definition: `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${name} ON public.site_announcement_reads USING btree (${columns.join(', ')})`,
    valid: true, ready: true, partial: false, expression: false,
  })),
  constraints: [
    { name: 'site_announcement_reads_pkey', kind: 'p', definition: 'PRIMARY KEY (user_id, version_id)', valid: true },
    { name: 'site_announcement_reads_user_id_fkey', kind: 'f', definition: 'FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE', valid: true },
    { name: 'site_announcement_reads_version_id_fkey', kind: 'f', definition: 'FOREIGN KEY (version_id) REFERENCES site_content_versions(id) ON UPDATE CASCADE ON DELETE CASCADE', valid: true },
  ],
  rowCount: 0,
}
const userNotificationsState = {
  tables: [{ name: userNotificationsTable, kind: 'r' }],
  columns: [
    ['id', 'character varying(64)'],
    ['user_id', 'character varying(64)'],
    ['title', 'character varying(160)'],
    ['body', 'text'],
    ['created_at', 'timestamp(3) without time zone', true, 'CURRENT_TIMESTAMP'],
    ['read_at', 'timestamp(3) without time zone', false],
  ].map(([name, type, required = true, defaultValue = null]) => ({ name, type, required, defaultValue })),
  indexes: [
    ['user_notifications_pkey', true, ['id']],
    ['user_notifications_user_id_created_at_idx', false, ['user_id', 'created_at']],
  ].map(([name, unique, columns]) => ({
    name, unique, columns, definition: `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${name} ON public.user_notifications USING btree (${columns.join(', ')})`,
    valid: true, ready: true, partial: false, expression: false,
  })),
  constraints: [
    { name: 'user_notifications_pkey', kind: 'p', definition: 'PRIMARY KEY (id)', valid: true },
    { name: 'user_notifications_user_id_fkey', kind: 'f', definition: 'FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE', valid: true },
  ],
  rowCount: 0,
}
// SQL-only journal. Verify the seven empty relations in the same read-only
// transaction as the migration ledger, before the API can write the first row.
const inkTables = {
  // column order, foreign keys, checks, indexes (including implicit unique keys)
  accounts: ['owner data review_at due_at', 1, 1, 3],
  turns: ['owner id seq attachment secondary recheck_at checks data', 1, 3, 3],
  issued: ['owner request_id', 0, 0, 1],
  charges: ['owner request_id receipt data', 1, 1, 2],
  drawings: ['owner request_id operation_id asset_id pixels digest dismissed applied created', 2, 4, 4],
  devices: ['owner device version endpoint_key secret', 2, 1, 2],
  notices: ['owner device turn_id is_push ready_at queued_at attempts', 2, 0, 2],
}

export async function verifyInkCatalog(tx, phase, before) {
  const [catalog] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS objects
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND starts_with(c.relname, 'ink_assistant_')`)
  if (phase === 'before') {
    if (catalog.objects !== 0) throw Error('Assistant relations already exist')
    return catalog
  }
  // Seven tables, seventeen indexes and the turns identity sequence.
  if (phase !== 'after' || before?.objects !== 0 || catalog.objects !== 25) throw Error('Unexpected assistant catalog')
  const indexes = new Map()
  for (const [suffix, [names, foreign, checks, count]] of Object.entries(inkTables)) {
    const table = 'ink_assistant_' + suffix
    const state = await readAddedTableState(tx, phase, table)
    const keys = kind => state.constraints.filter(key => key.kind === kind).length
    if (state.tables.length !== 1 || state.tables[0].kind !== 'r' || state.rowCount !== 0
      || state.columns.map(column => column.name).join(' ') !== names
      || keys('p') !== 1 || keys('f') !== foreign || keys('c') !== checks || state.constraints.some(key => !key.valid)
      || state.indexes.length !== count || state.indexes.some(index => !index.valid || !index.ready || index.expression)) {
      throw Error('Unexpected assistant table ' + table)
    }
    for (const index of state.indexes) indexes.set(index.name, index)
  }
  for (const [suffix, columns, partial] of [
    ['review', 'review_at owner', true], ['due', 'due_at owner', true],
    ['pending', 'recheck_at owner id', true], ['scroll', 'owner seq', false],
    ['drawings_active', 'owner', true], ['notices_ready', 'is_push ready_at', false],
  ]) {
    const index = indexes.get('ink_assistant_' + suffix)
    if (!index || index.columns.join(' ') !== columns || index.partial !== partial || index.unique !== (suffix === 'scroll')) {
      throw Error('Unexpected assistant index ' + suffix)
    }
  }
  return { ...catalog, emptyTables: Object.keys(inkTables).length, indexes: indexes.size }
}

export async function verifySavesCatalog(tx, phase, before) {
  const table = await readAddedTableState(tx, phase, 'ink_chapter_saves')
  assertAddedTableState(table, phase, before?.table, {
    tables: [{ name: 'ink_chapter_saves', kind: 'r' }],
    columns: [
      ...['chapter_id', 'owner', 'novel_id'].map(name => [name, 'character varying(64)']),
      ['epoch', 'integer'], ['revision', 'integer'], ['saved_at', 'timestamp(3) without time zone'],
      ['ticket', 'bigint'], ['due_at', 'timestamp with time zone', 'clock_timestamp()'],
    ].map(([name, type, defaultValue = null]) => ({ name, type, required: true, defaultValue })),
    constraints: [
      { name: 'ink_chapter_saves_pkey', kind: 'p', definition: 'PRIMARY KEY (chapter_id)', valid: true },
      { name: 'ink_chapter_saves_chapter_id_fkey', kind: 'f', definition: 'FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE', valid: true },
    ],
    indexes: ['ink_chapter_saves_due', 'ink_chapter_saves_pkey'].map((name, i) => {
      const columns = i ? ['chapter_id'] : ['due_at', 'ticket']
      return { name, unique: !!i, columns, valid: true, ready: true, partial: false, expression: false,
        definition: 'CREATE ' + (i ? 'UNIQUE ' : '') + 'INDEX ' + name + ' ON public.ink_chapter_saves USING btree (' + columns.join(', ') + ')' }
    }),
  }, 'Chapter saves')
  const [check] = await tx.$queryRawUnsafe(`SELECT
    (SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace=current_schema()::regnamespace AND p.proname='capture_ink_chapter_save') AS functions,
    (SELECT count(*)::int FROM pg_trigger WHERE tgrelid='chapters'::regclass AND tgname='ink_chapter_content_saved') AS triggers,
    EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('ink_chapter_saves') AND attname='ticket' AND attidentity='a') AS identity,
    (SELECT p.prosrc FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgrelid='chapters'::regclass AND t.tgname='ink_chapter_content_saved' AND t.tgenabled='O'
      AND p.pronamespace=current_schema()::regnamespace AND p.proname='capture_ink_chapter_save' AND NOT p.prosecdef
      AND pg_get_triggerdef(t.oid)='CREATE TRIGGER ink_chapter_content_saved AFTER INSERT OR UPDATE OF content ON public.chapters FOR EACH ROW EXECUTE FUNCTION capture_ink_chapter_save()') AS body`)
  const after = phase === 'after'
  if (check.functions !== Number(after) || check.triggers !== Number(after) || check.identity !== after ||
      (after && digest(check.body ?? '') !== '6ddd4119048f38bbdd84ea894c803cb9aef9a758a8f3df397ea31bdef3d06d0c')) throw Error('Unexpected chapter save trigger or identity')
  return { table }
}

const publicationTable = {
  tables: [{ name: 'publication_jobs', kind: 'r' }],
  columns: [
    ...['id', 'plan_id', 'owner', 'novel_id', 'chapter_id', 'state'].map(name => ({ name, type: 'text', required: true, defaultValue: null })),
    ...['due_at', 'updated_at'].map(name => ({ name, type: 'timestamp(3) without time zone', required: true, defaultValue: null })),
    { name: 'generation', type: 'integer', required: true, defaultValue: '1' },
    { name: 'details', type: 'jsonb', required: true, defaultValue: null },
    { name: 'receipt', type: 'jsonb', required: false, defaultValue: null },
  ],
  constraints: [{ name: 'publication_jobs_pkey', kind: 'p', definition: 'PRIMARY KEY (id)', valid: true }],
  indexes: [
    ['pkey', true, ['id']], ['plan_id_chapter_id_due_at_key', true, ['plan_id', 'chapter_id', 'due_at']],
    ['owner_novel_id_state_idx', false, ['owner', 'novel_id', 'state']], ['state_due_at_idx', false, ['state', 'due_at']],
  ].map(([suffix, unique, columns]) => {
    const name = 'publication_jobs_' + suffix
    return { name, unique, columns, valid: true, ready: true, partial: false, expression: false,
      definition: 'CREATE ' + (unique ? 'UNIQUE ' : '') + 'INDEX ' + name + ' ON public.publication_jobs USING btree (' + columns.join(', ') + ')' }
  }),
  rowCount: 0,
}

export async function verifyPublicationCatalog(tx, phase, before) {
  const jobs = await readAddedTableState(tx, phase, 'publication_jobs')
  assertAddedTableState(jobs, phase, before?.jobs, publicationTable, 'Publication jobs')
  const [chapter] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS tables,
    count(a.attname)::int AS fields,
    count(*) FILTER (WHERE a.atttypid='text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef AND a.attgenerated='')::int AS nullable
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='publication_scope' AND a.attnum>0 AND NOT a.attisdropped
    WHERE n.nspname=current_schema() AND c.relname='chapters' AND c.relkind='r'`)
  const expected = phase === 'before' ? 0 : 1
  if (chapter.tables !== 1 || chapter.fields !== expected || chapter.nullable !== expected ||
      (phase === 'after' && (before?.chapter?.tables !== 1 || before.chapter.fields !== 0 || before.chapter.nullable !== 0))) {
    throw Error('Unexpected chapter publication scope')
  }
  if (phase === 'after') {
    const [legacy] = await tx.$queryRawUnsafe('SELECT EXISTS (SELECT 1 FROM chapters WHERE publication_scope IS NOT NULL) AS changed')
    if (legacy.changed !== false) throw Error('Legacy chapter audience changed during migration')
  }
  return { jobs, chapter }
}

const appReleaseReadsState = {
  tables: [{ name: 'app_release_reads', kind: 'r' }],
  columns: [
    { name: 'user_id', type: 'character varying(64)', required: true, defaultValue: null },
    { name: 'activation_key', type: 'character varying(24)', required: true, defaultValue: null },
  ],
  indexes: [{ name:'app_release_reads_pkey', unique:true, columns:['user_id','activation_key'],
    definition:'CREATE UNIQUE INDEX app_release_reads_pkey ON public.app_release_reads USING btree (user_id, activation_key)',
    valid:true,ready:true,partial:false,expression:false }],
  constraints: [
    {name:'app_release_reads_pkey',kind:'p',definition:'PRIMARY KEY (user_id, activation_key)',valid:true},
    {name:'app_release_reads_user_id_fkey',kind:'f',definition:'FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE',valid:true},
  ],
  rowCount:0,
}
export function assertAppReleaseReadsState(state,phase,before) {
  assertAddedTableState(state,phase,before,appReleaseReadsState,'App release reads')
}
export function readAppReleaseReadsState(tx,phase) {
  return readAddedTableState(tx,phase,'app_release_reads')
}
function assertAddedTableState(state, phase, before, expected, label) {
  if (!['before', 'after'].includes(phase)) throw Error(`Invalid ${label.toLowerCase()} phase`)
  if (phase === 'before') {
    if (state.tables.length || state.columns.length || state.indexes.length || state.constraints.length || state.rowCount !== null) throw Error(`${label} objects already exist`)
    return
  }
  assertAddedTableState(before, 'before', undefined, expected, label)
  // PostgreSQL/Prisma object key insertion order is not DDL. Preserve every
  // field and value, index-column array order and duplicate catalog rows.
  const catalogRows = rows => rows.map(row => JSON.stringify(Object.fromEntries(Object.entries(row).sort(([left], [right]) => left.localeCompare(right))))).sort()
  const differences = {}
  for (const key of ['tables', 'columns', 'indexes', 'constraints']) {
    if (JSON.stringify(catalogRows(state[key])) !== JSON.stringify(catalogRows(expected[key]))) differences[key] = { actual: state[key], expected: expected[key] }
  }
  if (state.rowCount !== 0) differences.rowCount = { actual: state.rowCount, expected: 0 }
  // Only this new table's catalog definitions and count appear in diagnostics;
  // no claim rows, users, content, environment or connection strings are read.
  if (Object.keys(differences).length) throw Error(`${label} migration catalog or initial rows mismatch: ` + JSON.stringify(differences))
}
export function assertAppReleaseRetentionState(state, phase, before) {
  assertAddedTableState(state, phase, before, retentionState, 'Retention')
}
export function assertAnnouncementReadsState(state, phase, before) {
  assertAddedTableState(state, phase, before, announcementReadsState, 'Announcement reads')
}

export function assertUserNotificationsState(state, phase, before) {
  assertAddedTableState(state, phase, before, userNotificationsState, 'User notifications')
}

/** Only PostgreSQL metadata and a count of the new table are read.
 * table comes exclusively from the fixed, reviewed call sites below. */
async function readAddedTableState(tx, phase, table) {
  const tables = await tx.$queryRawUnsafe(`SELECT c.relname AS name, c.relkind::text AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname='${table}' ORDER BY c.relname`)
  const columns = await tx.$queryRawUnsafe(`SELECT a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type,
    a.attnotnull AS required, pg_get_expr(d.adbin,d.adrelid) AS "defaultValue"
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE n.nspname=current_schema() AND c.relname='${table}' AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`)
  const indexes = await tx.$queryRawUnsafe(`SELECT c.relname AS name, i.indisunique AS unique, pg_get_indexdef(i.indexrelid) AS definition,
    ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(num,ord)
      JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num ORDER BY k.ord) AS columns,
    i.indisvalid AS valid, i.indisready AS ready, i.indpred IS NOT NULL AS partial, i.indexprs IS NOT NULL AS expression
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname=current_schema() AND t.relname='${table}' ORDER BY c.relname`)
  const constraints = await tx.$queryRawUnsafe(`SELECT k.conname AS name, k.contype::text AS kind, pg_get_constraintdef(k.oid) AS definition, k.convalidated AS valid
    FROM pg_constraint k JOIN pg_class t ON t.oid=k.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname=current_schema() AND t.relname='${table}' ORDER BY k.conname`)
  const rowCount = phase === 'after' ? (await tx.$queryRawUnsafe(`SELECT count(*)::int AS count FROM ${table}`))[0].count : null
  return { tables, columns, indexes, constraints, rowCount }
}
export function readAppReleaseRetentionState(tx, phase) {
  return readAddedTableState(tx, phase, 'app_release_retirements')
}
export function readAnnouncementReadsState(tx, phase) {
  return readAddedTableState(tx, phase, announcementReadsTable)
}

export function readUserNotificationsState(tx, phase) {
  return readAddedTableState(tx, phase, userNotificationsTable)
}

const personalizationTable = 'agent_personalizations'
const memoriesTable = 'agent_personalization_memories'
const personalizationEnums = [
  { name: 'AgentPersonalizationDegree', labels: ['less', 'default', 'more'] },
  { name: 'AgentPersonalizationMemorySource', labels: ['manual', 'conversation'] },
  { name: 'AgentPersonalizationStyle', labels: ['natural', 'professional', 'direct', 'partner'] },
]
const personalizationTimestamp = 'timestamp(3) without time zone'
const personalizationDegree = '"AgentPersonalizationDegree"'

function expectedUserOwnedTable(table, columnSpecs, indexSpecs, primaryKey, foreignTable, foreignKey) {
  return {
    tables: [{ name: table, kind: 'r' }],
    columns: columnSpecs.map(([name, type, required = true, defaultValue = null]) => ({ name, type, required, defaultValue })),
    indexes: indexSpecs.map(([suffix, unique, columns, indexColumns = columns]) => ({
      name: `${table}_${suffix}`, unique, columns,
      definition: `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${table}_${suffix} ON public.${table} USING btree (${indexColumns.join(', ')})`,
      valid: true, ready: true, partial: false, expression: false,
    })),
    constraints: [
      { name: `${table}_pkey`, kind: 'p', definition: `PRIMARY KEY (${primaryKey})`, valid: true },
      { name: `${table}_user_id_fkey`, kind: 'f',
        definition: `FOREIGN KEY (user_id) REFERENCES ${foreignTable}(${foreignKey}) ON UPDATE CASCADE ON DELETE CASCADE`, valid: true },
    ],
    rowCount: 0,
  }
}

const deviceSessionsState = expectedUserOwnedTable(deviceSessionsTable, [
  ['id', 'character varying(64)'], ['user_id', 'character varying(64)'], ['token_version', 'integer'],
  ['device_name', 'text'], ['location', 'text', false],
  ['created_at', personalizationTimestamp, true, 'CURRENT_TIMESTAMP'], ['last_active_at', personalizationTimestamp, true, 'CURRENT_TIMESTAMP'],
  ['expires_at', personalizationTimestamp], ['revoked_at', personalizationTimestamp, false],
], [['pkey', true, ['id']], ['user_id_token_version_idx', false, ['user_id', 'token_version']]], 'id', 'users', 'id')

export async function readDeviceSessionsState(tx, phase) {
  if (phase === 'before') {
    const reserved = await tx.$queryRaw`SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=current_schema() AND c.relname IN ('account_device_sessions_pkey','account_device_sessions_user_id_token_version_idx')`
    if (reserved.length) throw Error('Account device sessions index names already exist')
  }
  return readAddedTableState(tx, phase, deviceSessionsTable)
}

export function assertDeviceSessionsState(state, phase, before) {
  // PG18 also exposes NOT NULL in pg_constraint. Earlier versions represent it in pg_attribute.
  let expected = deviceSessionsState
  if (phase === 'after' && state.constraints.some(row => row.kind === 'n')) {
    const notNull = expected.columns.filter(column => column.required).map(({ name }) => ({
      name: `${deviceSessionsTable}_${name}_not_null`, kind: 'n', definition: `NOT NULL ${name}`, valid: true,
    }))
    expected = { ...expected, constraints: [...expected.constraints, ...notNull] }
  }
  assertAddedTableState(state, phase, before, expected, 'Account device sessions')
}

const personalizationState = expectedUserOwnedTable(personalizationTable, [
  ['user_id', 'character varying(64)'],
  ['revision', 'integer', true, '0'],
  ['memory_revision', 'integer', true, '0'],
  ['memory_epoch', 'integer', true, '0'],
  ['memory_epoch_changed_at', personalizationTimestamp, false],
  ['memory_enabled', 'boolean', true, 'true'],
  ['preferred_name', 'character varying(80)', true, "''::character varying"],
  ['about_me', 'character varying(2000)', true, "''::character varying"],
  ['custom_instructions', 'character varying(2000)', true, "''::character varying"],
  ['style', '"AgentPersonalizationStyle"', true, `'natural'::"AgentPersonalizationStyle"`],
  ...['warmth', 'enthusiasm', 'detail', 'format'].map(name => [name, personalizationDegree, true, `'default'::${personalizationDegree}`]),
  ['emoji', personalizationDegree, true, `'less'::${personalizationDegree}`],
], [['pkey', true, ['user_id']]], 'user_id', 'users', 'id')

const memoriesState = expectedUserOwnedTable(memoriesTable, [
  ['id', 'character varying(64)'],
  ['user_id', 'character varying(64)'],
  ['text', 'character varying(500)'],
  ['text_digest', 'character varying(64)'],
  ['source', '"AgentPersonalizationMemorySource"'],
  ['revision', 'integer', true, '1'],
  ['created_at', personalizationTimestamp, true, 'CURRENT_TIMESTAMP'],
  ['updated_at', personalizationTimestamp],
], [
  ['pkey', true, ['id']],
  ['user_id_text_digest_key', true, ['user_id', 'text_digest']],
  ['user_id_updated_at_id_idx', false, ['user_id', 'updated_at', 'id'], ['user_id', 'updated_at DESC', 'id DESC']],
], 'id', personalizationTable, 'user_id')

export function assertAgentPersonalizationState(state, phase, before) {
  assertAddedTableState(state.profiles, phase, before?.profiles, personalizationState, 'Agent personalization profiles')
  assertAddedTableState(state.memories, phase, before?.memories, memoriesState, 'Agent personalization memories')
  const expectedEnums = phase === 'after' ? personalizationEnums : []
  if (!sameRows(state.enums.map(({ name, labels }) => [name, labels]), expectedEnums.map(({ name, labels }) => [name, labels]))
    || (phase === 'after' && before.enums.length)) throw Error('Agent personalization enum catalog mismatch')
}

export async function readAgentPersonalizationState(tx, phase, schema = 'public') {
  // This optional isolated-test schema is an identifier, never SQL input.
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw Error('Unexpected personalization schema')
  const [profiles, memories, enums] = await Promise.all([
    readAddedTableState(tx, phase, personalizationTable),
    readAddedTableState(tx, phase, memoriesTable),
    tx.$queryRaw`SELECT t.typname AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
      FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace LEFT JOIN pg_enum e ON e.enumtypid=t.oid
      WHERE n.nspname=current_schema() AND t.typname IN ('AgentPersonalizationDegree','AgentPersonalizationMemorySource','AgentPersonalizationStyle')
      GROUP BY t.typname ORDER BY t.typname`,
  ])
  if (schema !== 'public') {
    const indexSchema = ` ON ${schema}.`
    const normalizeIndexSchema = table => ({ ...table,
      indexes: table.indexes.map(index => ({ ...index, definition: index.definition.replace(indexSchema, ' ON public.') })) })
    return { profiles: normalizeIndexSchema(profiles), memories: normalizeIndexSchema(memories), enums }
  }
  return { profiles, memories, enums }
}

const smsPurposeBefore = ['login', 'register', 'reset_password', 'admin_login', 'admin_bind']
const emailPurposeAfter = ['register', 'login', 'bind', 'reset_password', 'change_password']
const verificationStates = ['pending', 'accepted', 'rejected', 'unknown', 'suppressed']
const emailUserColumns = [
  ['email_verified_at', 'timestamp(3) without time zone'],
  ['phone_verified_at', 'timestamp(3) without time zone'],
  ['account_setup_step', 'integer'],
  ['account_setup_skipped_steps', 'integer[]', true, 'ARRAY[]::integer[]'],
  ['account_setup_finished_at', 'timestamp(3) without time zone'],
]
const smsStateColumn = ['send_state', '"AccountVerificationSendState"']
const emailCodeTable = 'email_verification_codes'
const emailCodeCatalog = {
  tables: [{ name: emailCodeTable, kind: 'r' }],
  columns: [
    ['id', 'character varying(64)'], ['email', 'character varying(255)'],
    ['purpose', '"EmailVerificationPurpose"'], ['user_id', 'character varying(64)', false],
    ['requester_key', 'character varying(64)'], ['code_hash', 'character varying(64)'],
    ['expires_at', 'timestamp(3) without time zone'], ['consumed_at', 'timestamp(3) without time zone', false],
    ['attempts', 'integer', true, '0'], ['send_state', '"AccountVerificationSendState"', true, "'pending'::\"AccountVerificationSendState\""],
    ['provider_request_id', 'character varying(128)', false],
    ['created_at', 'timestamp(3) without time zone', true, 'CURRENT_TIMESTAMP'],
  ].map(([name, type, required = true, defaultValue = null]) => ({ name, type, required, defaultValue })),
  indexes: [
    ['pkey', true, ['id']], ['email_created_at_idx', false, ['email', 'created_at']],
    ['requester_key_created_at_idx', false, ['requester_key', 'created_at']],
    ['expires_at_idx', false, ['expires_at']], ['user_id_idx', false, ['user_id']],
  ].map(([suffix, unique, columns]) => ({
    name: `${emailCodeTable}_${suffix}`, unique, columns,
    definition: `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${emailCodeTable}_${suffix} ON public.${emailCodeTable} USING btree (${columns.join(', ')})`,
    valid: true, ready: true, partial: false, expression: false,
  })),
  constraints: [
    { name: 'email_verification_codes_pkey', kind: 'p', definition: 'PRIMARY KEY (id)', valid: true },
    { name: 'email_verification_codes_user_id_fkey', kind: 'f', definition: 'FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE', valid: true },
  ],
  rowCount: 0,
}
const emailIndexName = 'users_verified_email_ci_key'
const setupConstraintName = 'users_account_setup_step_check'
const columnTuples = columns => columns.map(({ name, type, required, defaultValue }) => [name, type, required, defaultValue])
const expectedColumns = tuples => tuples.map(([name, type, required = false, defaultValue = null]) => [name, type, required, defaultValue])
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

export function assertEmailAccountCatalog(state, phase, before) {
  if (!['before', 'after'].includes(phase)) throw Error('Invalid email account migration phase')
  const after = phase === 'after'
  const { codeTable, userColumns, smsColumns, emailIndexes, setupConstraints, enumLabels } = state
  if (after) assertEmailAccountCatalog(before, 'before')
  assertAddedTableState({ ...codeTable, rowCount: after ? 0 : null }, phase, before?.codeTable, emailCodeCatalog, 'Email verification')
  if (!same(columnTuples(userColumns), expectedColumns(after ? emailUserColumns : []))
    || !same(columnTuples(smsColumns), expectedColumns(after ? [smsStateColumn] : []))) {
    throw Error('Email account column catalog mismatch')
  }
  const labels = name => enumLabels.find(row => row.name === name)?.labels ?? null
  if (!same(labels('SmsVerificationPurpose'), after ? [...smsPurposeBefore, 'bind_phone', 'change_password'] : smsPurposeBefore)
    || !same(labels('EmailVerificationPurpose'), after ? emailPurposeAfter : null)
    || !same(labels('AccountVerificationSendState'), after ? verificationStates : null)
    || enumLabels.length !== (after ? 3 : 1)) throw Error('Email account enum catalog mismatch')
  if (!after) {
    if (emailIndexes.length || setupConstraints.length || codeTable.rowCount !== null) throw Error('Email account objects already exist')
    return
  }
  const [index] = emailIndexes, [constraint] = setupConstraints
  if (emailIndexes.length !== 1 || !index.valid || !index.ready || !index.unique || !index.expression || !index.partial
    || index.definition !== 'CREATE UNIQUE INDEX users_verified_email_ci_key ON public.users USING btree (lower((email)::text)) WHERE (email_verified_at IS NOT NULL)') {
    throw Error('Verified email index mismatch')
  }
  if (setupConstraints.length !== 1 || constraint.kind !== 'c' || !constraint.valid
    || constraint.definition.replace(/[()]/g, '').replace(/\s+/g, ' ').trim() !== 'CHECK account_setup_step >= 1 AND account_setup_step <= 3') {
    throw Error('Account setup constraint mismatch')
  }
}

export async function readEmailAccountCatalog(tx, phase) {
  const [codeTable, users, sms, enumLabels] = await Promise.all([
    readAddedTableState(tx, phase, emailCodeTable),
    readAddedTableState(tx, 'before', 'users'),
    readAddedTableState(tx, 'before', 'sms_verification_codes'),
    tx.$queryRaw`SELECT t.typname AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
      FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid
      WHERE n.nspname=current_schema() AND t.typname IN ('SmsVerificationPurpose','EmailVerificationPurpose','AccountVerificationSendState')
      GROUP BY t.typname ORDER BY t.typname`,
  ])
  return { codeTable, enumLabels,
    userColumns: users.columns.filter(row => emailUserColumns.some(([name]) => name === row.name)),
    smsColumns: sms.columns.filter(row => row.name === smsStateColumn[0]),
    emailIndexes: users.indexes.filter(row => row.name === emailIndexName),
    setupConstraints: users.constraints.filter(row => row.name === setupConstraintName),
  }
}

async function readEmailAccountMigrationState(tx, phase, before) {
  const catalog = await readEmailAccountCatalog(tx, phase)
  assertEmailAccountCatalog(catalog, phase, before?.catalog)
  if (phase === 'before') {
    const [{ proofCutoff }] = await tx.$queryRaw`SELECT statement_timestamp() AS "proofCutoff"`
    return { catalog, proofCutoff, verification: null }
  }
  const proofCutoff = new Date(before.proofCutoff)
  if (!Number.isFinite(+proofCutoff)) throw Error('Missing email migration proof cutoff')
  const [verification] = await tx.$queryRaw`WITH evidence AS (
    SELECT u.id,
      max(c.consumed_at) FILTER (WHERE c.consumed_at <= ${proofCutoff}::timestamptz AT TIME ZONE 'UTC') AS latest_before,
      bool_or(c.consumed_at = u.phone_verified_at) AS matches_mark
    FROM users u JOIN sms_verification_codes c ON c.phone=u.phone
    WHERE c.consumed_at IS NOT NULL AND (
      (c.user_id=u.id AND c.purpose IN ('login','admin_login','reset_password')) OR
      (c.user_id IS NULL AND c.purpose='register' AND c.consumed_at BETWEEN u.created_at AND u.created_at + interval '5 seconds')
    ) GROUP BY u.id
  )
  SELECT count(*) FILTER (WHERE u.phone_verified_at IS NOT NULL)::int AS "verifiedPhones",
    count(*) FILTER (WHERE u.email_verified_at IS NOT NULL OR u.account_setup_step IS NOT NULL
      OR cardinality(u.account_setup_skipped_steps) <> 0 OR u.account_setup_finished_at IS NOT NULL)::int AS "legacyAccountChanges",
    count(*) FILTER (WHERE u.phone_verified_at IS NOT NULL AND NOT coalesce(evidence.matches_mark, false))::int AS "unprovenPhones",
    count(*) FILTER (WHERE evidence.latest_before IS NOT NULL AND
      (u.phone_verified_at IS NULL OR u.phone_verified_at < evidence.latest_before))::int AS "missingPhoneProofs",
    (SELECT count(*)::int FROM sms_verification_codes WHERE send_state IS NOT NULL) AS "legacySmsStateChanges"
  FROM users u LEFT JOIN evidence ON evidence.id=u.id`
  if (catalog.codeTable.rowCount !== 0 || verification.legacyAccountChanges !== 0 || verification.unprovenPhones !== 0
    || verification.missingPhoneProofs !== 0 || verification.legacySmsStateChanges !== 0) {
    throw Error('Email account migration initial state or phone evidence mismatch')
  }
  return { catalog, proofCutoff, verification }
}

export function assertMigrationEnvironment(environment, shared) {
  if (environment.APP_ENV !== 'production' || shared.APP_ENV !== 'production'
    || !shared.DATABASE_URL || environment.DATABASE_URL !== shared.DATABASE_URL) throw Error('Production migration environment mismatch')
  const url = new URL(shared.DATABASE_URL)
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2) throw Error('Invalid production database identity')
  return { database: decodeURIComponent(url.pathname.slice(1)), schema: url.searchParams.get('schema') || 'public' }
}

export function assertDatabaseIdentity(actual, expected) {
  if (actual.database !== expected.database || actual.schema !== expected.schema) throw Error('Production database identity mismatch')
}

export function assertFindingIndex(rows, phase) {
  const name = phase === 'before' ? oldIndex : newIndex
  const columns = ['report_id', 'source', 'signal', ...(phase === 'before' ? [] : ['start_offset', 'end_offset']), 'evidence_hash']
  if (rows.length !== 1 || rows[0].name !== name || rows[0].table_name !== 'quality_findings'
    || !rows[0].is_unique || !rows[0].is_valid || !rows[0].is_ready || rows[0].has_predicate || rows[0].has_expression
    || JSON.stringify(rows[0].columns) !== JSON.stringify(columns)) throw Error('Quality finding index mismatch')
}

const storyChangeTable = 'story_profile_changes'
const profileIdentityIndex = 'project_memory_entries_novel_id_memory_type_identity_key_key'
const profileSequence = 'story_profile_changes_id_seq'
const previousMemoryKinds = ['novelSummary', 'worldbuilding', 'characterCard', 'chapterSummary', 'timelineEvent', 'foreshadowing',
  'stylePreference', 'continuityRule', 'volumeSummary', 'storyArc', 'sceneState', 'relationshipState', 'storyBible', 'authorProfile']
const profileEntryColumns = [
  ['identity_key', 'character varying(160)', false, null], ['aliases', 'text[]', true, "'{}'::text[]"], ['profile_tracked', 'boolean', true, 'false'],
]
const storyChangeCatalog = {
  tables: [{ name: storyChangeTable, kind: 'r' }],
  columns: [
    ['id', 'bigint', true, "nextval('story_profile_changes_id_seq'::regclass)"],
    ['memory_id', 'character varying(64)', true], ['chapter_id', 'character varying(64)', false],
    ['section', 'text', true], ['body', 'text', false], ['restricted', 'boolean', true, 'false'],
    ['manual', 'boolean', true, 'false'], ['known_by', 'text[]', true, "'{}'::text[]"],
  ].map(([name, type, required, defaultValue = null]) => ({ name, type, required, defaultValue })),
  indexes: [
    ['pkey', true, ['id']], ['memory_id_id_idx', false, ['memory_id', 'id']], ['chapter_id_idx', false, ['chapter_id']],
  ].map(([suffix, unique, columns]) => {
    const name = `${storyChangeTable}_${suffix}`
    return { name, unique, columns, valid: true, ready: true, partial: false, expression: false,
      definition: `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${name} ON public.${storyChangeTable} USING btree (${columns.join(', ')})` }
  }),
  constraints: [
    { name: 'story_profile_changes_pkey', kind: 'p', definition: 'PRIMARY KEY (id)', valid: true },
    ...[['chapter_id', 'chapters'], ['memory_id', 'project_memory_entries']].map(([column, target]) => ({
      name: `story_profile_changes_${column}_fkey`, kind: 'f', valid: true,
      definition: `FOREIGN KEY (${column}) REFERENCES ${target}(id) ON UPDATE CASCADE ON DELETE CASCADE`,
    })),
  ],
  rowCount: 0,
}

export function assertStoryProfilesState(state, phase, before) {
  assertAddedTableState(state.changes, phase, before?.changes, storyChangeCatalog, 'Story profile changes')
  if (phase === 'after') assertStoryProfilesState(before, 'before')
  const after = phase === 'after'
  const kinds = after ? [...previousMemoryKinds, 'itemCard', 'locationCard', 'sceneCard'] : previousMemoryKinds
  if (JSON.stringify(state.kinds) !== JSON.stringify(kinds)) throw Error('Story profile enum mismatch')
  if (!sameRows(state.columns.map(c => [c.name, c.type, c.required, c.defaultValue]), after ? profileEntryColumns : [])) throw Error('Story profile entry columns mismatch')
  if (!sameRows(state.objects.map(o => [o.name, o.kind]), after ? [
    ...storyChangeCatalog.indexes.map(i => [i.name, 'i']), [profileIdentityIndex, 'i'], [profileSequence, 'S'],
  ] : [])) throw Error('Story profile index or sequence mismatch')
  if (state.identityIndex !== after || state.ownedSequence !== after) throw Error('Story profile identity index or sequence ownership mismatch')
}

/** Catalog only, apart from the initial count of the new changes table. Do not inspect existing cards. */
export async function readStoryProfilesState(tx, phase) {
  const changes = await readAddedTableState(tx, phase, storyChangeTable)
  const enums = await tx.$queryRaw`SELECT e.enumlabel::text AS label FROM pg_enum e
    WHERE e.enumtypid = '"ProjectMemoryType"'::regtype ORDER BY e.enumsortorder`
  const columns = await tx.$queryRaw`SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required,
    pg_get_expr(d.adbin, d.adrelid) AS "defaultValue" FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid='project_memory_entries'::regclass AND NOT a.attisdropped AND a.attname IN ('identity_key','aliases','profile_tracked')`
  const objects = await tx.$queryRaw`SELECT c.relname AS name, c.relkind::text AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname IN ('story_profile_changes_id_seq','story_profile_changes_pkey',
      'story_profile_changes_memory_id_id_idx','story_profile_changes_chapter_id_idx','project_memory_entries_novel_id_memory_type_identity_key_key')`
  const [meta] = await tx.$queryRaw`SELECT current_schema() AS schema,
    EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid='project_memory_entries'::regclass
      AND i.indexrelid=to_regclass('project_memory_entries_novel_id_memory_type_identity_key_key') AND i.indisvalid AND i.indisready
      AND pg_get_indexdef(i.indexrelid) = format('CREATE UNIQUE INDEX project_memory_entries_novel_id_memory_type_identity_key_key ON %I.project_memory_entries USING btree (novel_id, memory_type, identity_key)', current_schema())) AS "identityIndex",
    EXISTS (SELECT 1 FROM pg_depend d JOIN pg_attribute a ON a.attrelid=d.refobjid AND a.attnum=d.refobjsubid
      JOIN pg_sequence s ON s.seqrelid=d.objid WHERE d.classid='pg_class'::regclass AND d.refclassid='pg_class'::regclass AND d.deptype='a'
      AND d.objid=to_regclass('story_profile_changes_id_seq') AND d.refobjid=to_regclass('story_profile_changes') AND a.attname='id'
      AND s.seqtypid='bigint'::regtype) AS "ownedSequence"`
  // pg_get_indexdef qualifies the table even when it is on the active search_path.
  for (const index of changes.indexes) index.definition = index.definition.replace(` ON ${meta.schema}.`, ' ON public.')
  return { changes, kinds: enums.map(e => e.label), columns, objects, identityIndex: meta.identityIndex, ownedSequence: meta.ownedSequence }
}

export async function readPersonalizationRulesMigrationState(tx, phase) {
  const [catalog] = await tx.$queryRaw`
    SELECT
      to_regclass('agent_personalization_memory_hits') IS NOT NULL AS hits,
      EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'agent_personalizations'::regclass
        AND attname = 'tool_rules' AND atttypid = 'jsonb'::regtype AND attnotnull AND NOT attisdropped) AS rules,
      EXISTS (SELECT 1 FROM pg_index WHERE indrelid = 'agent_personalization_memories'::regclass
        AND indexrelid = to_regclass('agent_personalization_memories_user_id_active_slot_key')
        AND indisunique AND indisvalid AND indisready AND indpred IS NULL
        AND pg_get_indexdef(indexrelid) LIKE '%(user_id, active_slot)') AS slots,
      EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'agent_personalization_memories'::regclass
        AND conname = 'agent_personalization_memories_slot_state' AND convalidated) AS "slotState",
      EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'agent_personalization_memories'::regclass
        AND tgname = 'agent_personalization_fill_active_slot' AND tgenabled = 'O') AS trigger,
      EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'agent_personalizations'::regclass
        AND conname = 'agent_personalizations_legacy_fields_retired' AND convalidated) AS "legacyRetired"`
  const expected = phase === 'after'
  if (!catalog || Object.values(catalog).some(value => value !== expected)) throw Error('Personalization memory and rules catalog mismatch')
  if (!expected) return catalog
  const [invariants] = await tx.$queryRaw`
    SELECT
      EXISTS (SELECT 1 FROM agent_personalizations WHERE preferred_name <> '' OR about_me <> ''
        OR jsonb_typeof(tool_rules) <> 'array') AS "invalidProfiles",
      EXISTS (SELECT 1 FROM agent_personalization_memories
        WHERE active_slot IS NOT NULL GROUP BY user_id HAVING count(*) > 50) AS "excessActive"`
  if (!invariants || Object.values(invariants).some(Boolean)) throw Error('Personalization memory migration invariants failed')
  return { ...catalog, ...invariants }
}

export async function readPersonalizationRuleTextsState(tx, phase) {
  const columns = await tx.$queryRaw`
    SELECT a.atttypid = 'jsonb'::regtype AND a.attnotnull AS "requiredJson",
      pg_get_expr(d.adbin, d.adrelid) AS "defaultValue"
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'agent_personalizations'::regclass AND a.attname = 'tool_rule_texts' AND NOT a.attisdropped`
  const constraints = await tx.$queryRaw`
    SELECT convalidated, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = 'agent_personalizations'::regclass AND conname = 'agent_personalizations_tool_rule_texts_object'`
  const triggers = await tx.$queryRaw`
    SELECT t.tgenabled AS enabled, p.prosecdef AS "definerRights", p.proname AS name
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'agent_personalizations'::regclass
      AND t.tgname = 'agent_personalization_prune_rule_texts'`
  if (phase === 'before' && columns.length === 0 && constraints.length === 0 && triggers.length === 0)
    return { column: false, constraint: false, trigger: false }
  if (phase === 'after' && columns.length === 1 && columns[0].requiredJson && columns[0].defaultValue === "'{}'::jsonb"
    && constraints.length === 1 && constraints[0].convalidated
    && constraints[0].definition.includes("jsonb_typeof(tool_rule_texts) = 'object'")
    && triggers.length === 1 && triggers[0].enabled === 'O' && !triggers[0].definerRights
    && triggers[0].name === 'agent_personalization_prune_rule_texts') return { column: true, constraint: true, trigger: true }
  throw Error('Personalization rule text catalog mismatch')
}

export async function readDirectedEmailCatalog(tx, phase) {
  const tables = ['admin_email_permissions', 'admin_email_batches', 'admin_email_recipients', 'admin_email_templates', 'admin_email_segments']
  const types = ['AdminEmailBatchState', 'AdminEmailMode', 'AdminEmailRecipientState', 'AdminEmailSuppression']
  const indexes = ['admin_email_recipients_attempt_id_key', 'admin_email_recipients_provider_message_id_key',
    'admin_email_recipients_batch_id_email_key', 'admin_email_recipients_user_id_state_attempted_at_idx', 'admin_email_segments_name_key']
  const objects = await tx.$queryRawUnsafe(`
    SELECT c.relname::text AS name, c.relkind::text AS kind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname::text=ANY($1::text[])
    UNION ALL
    SELECT t.typname::text, t.typtype::text
    FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname=current_schema() AND t.typname::text=ANY($2::text[])
  `, [...tables, ...indexes], types)
  if (phase === 'before') {
    if (objects.length) throw Error('Directed mail schema objects exist before migration')
    return { objects: 0 }
  }
  const expected = new Map([...tables.map(name => [name, 'r']), ...types.map(name => [name, 'e']), ...indexes.map(name => [name, 'i'])])
  if (objects.length !== expected.size || objects.some(({ name, kind }) => expected.get(name) !== kind)) {
    throw Error('Directed mail catalog mismatch')
  }
  const [constraints] = await tx.$queryRawUnsafe(`SELECT
    EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='admin_email_recipients_attempt_id_key'::regclass AND indisunique AND indisvalid) AS attempt,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='admin_email_recipients'::regclass AND confrelid='admin_email_batches'::regclass
      AND conname='admin_email_recipients_batch_id_fkey' AND convalidated AND confdeltype='c') AS parent
  `)
  if (!constraints.attempt || !constraints.parent) throw Error('Directed mail recipient constraints mismatch')
  for (const table of tables) {
    const [result] = await tx.$queryRawUnsafe(`SELECT EXISTS(SELECT 1 FROM "${table}") AS populated`)
    if (result.populated) throw Error('Unexpected directed mail data during migration: ' + table)
  }
  return { tables, types, indexes }
}

const creditIdentityTable = 'credit_phone_identities'
const creditKeyTable = 'credit_phone_keys'
const creditReferralIndex = 'referral_rewards_queue_idx'
const creditReferralConstraint = 'referral_reward_status_check'

export async function readVerifiedCreditCatalog(tx, phase) {
  const columns = await tx.$queryRaw`SELECT c.relname::text AS "table", a.attname::text AS name, format_type(a.atttypid,a.atttypmod) AS type,
    a.attnotnull AS required, pg_get_expr(d.adbin,d.adrelid) AS "defaultValue"
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE n.nspname=current_schema() AND a.attnum>0 AND NOT a.attisdropped
      AND ((c.relname='credit_accounts' AND a.attname='free_daily_withheld')
        OR (c.relname='referral_redemptions' AND a.attname='reward_status'))`
  const referralIndexes = await tx.$queryRaw`SELECT c.relname::text AS name, c.relkind::text AS kind, t.relname::text AS "table",
    pg_get_indexdef(c.oid) AS definition, i.indisvalid AS valid, i.indisready AS ready
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_index i ON i.indexrelid=c.oid
    LEFT JOIN pg_class t ON t.oid=i.indrelid
    WHERE n.nspname=current_schema() AND c.relname=${creditReferralIndex}`
  const referralConstraints = await tx.$queryRaw`SELECT k.conname::text AS name, k.contype::text AS kind,
    pg_get_constraintdef(k.oid) AS definition, k.convalidated AS valid
    FROM pg_constraint k JOIN pg_class t ON t.oid=k.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname=current_schema() AND t.relname='referral_redemptions' AND k.conname=${creditReferralConstraint}`
  if (phase === 'before') {
    const reserved = await tx.$queryRaw`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=current_schema() AND c.relname IN ('credit_phone_identities_pkey', 'credit_phone_keys_pkey')`
    if (reserved.length) throw Error('Verified credit identity index names already exist')
  }
  const identities = await readAddedTableState(tx, phase, creditIdentityTable)
  const key = await readAddedTableState(tx, phase, creditKeyTable)
  return { columns, referralIndexes, referralConstraints, identities, key }
}

export function assertVerifiedCreditCatalog(state, phase, before, schema = 'public') {
  const table = (name, key, columns, state) => ({
    tables: [{ name, kind: 'r' }],
    columns: columns.map(([name, type]) => ({ name, type, required: true, defaultValue: null })),
    indexes: [{
      name: `${name}_pkey`, unique: true, columns: [key],
      definition: `CREATE UNIQUE INDEX ${name}_pkey ON ${schema}.${name} USING btree (${key})`,
      valid: true, ready: true, partial: false, expression: false,
    }],
    constraints: [
      { name: `${name}_pkey`, kind: 'p', definition: `PRIMARY KEY (${key})`, valid: true },
      // PG18 materializes NOT NULL in pg_constraint as well as pg_attribute.
      ...(state.constraints.some(row => row.kind === 'n') ? columns.map(([column]) => ({
        name: `${name}_${column}_not_null`, kind: 'n', definition: `NOT NULL ${column}`, valid: true,
      })) : []),
    ],
    rowCount: 0,
  })
  assertAddedTableState(state.identities, phase, before?.identities,
    table(creditIdentityTable, 'phone_digest', [['phone_digest', 'character(64)'], ['owner_user_id', 'character varying(64)']], state.identities),
    'Verified credit identities')
  assertAddedTableState(state.key, phase, before?.key,
    table(creditKeyTable, 'id', [['id', 'character varying(16)'], ['ciphertext', 'text']], state.key), 'Verified credit key')
  if (phase === 'before') {
    if (state.columns.length || state.referralIndexes.length || state.referralConstraints.length) throw Error('Verified credit catalog objects already exist')
    return
  }
  assertVerifiedCreditCatalog(before, 'before', undefined, schema)
  const columns = [
    { table: 'credit_accounts', name: 'free_daily_withheld', type: 'boolean', required: true, defaultValue: 'false' },
    { table: 'referral_redemptions', name: 'reward_status', type: 'character varying(16)', required: true, defaultValue: "'credited'::character varying" },
  ]
  const indexes = [{
    name: creditReferralIndex, kind: 'i', table: 'referral_redemptions',
    definition: `CREATE INDEX ${creditReferralIndex} ON ${schema}.referral_redemptions USING btree (reward_status, created_at, id)`,
    valid: true, ready: true,
  }]
  const constraints = [{
    name: creditReferralConstraint, kind: 'c',
    definition: "CHECK (((reward_status)::text = ANY ((ARRAY['pending'::character varying, 'credited'::character varying, 'ineligible'::character varying])::text[])))",
    valid: true,
  }]
  if (!sameRows(state.columns, columns) || !sameRows(state.referralIndexes, indexes) || !sameRows(state.referralConstraints, constraints)) {
    throw Error('Verified credit catalog additions mismatch')
  }
}

// Expected catalog from the four reviewed migrations. Signatures contain column name,
// SQL type, required flag and database default in ordinal order.
const governanceTables = {
  account_restrictions: {
    columns: [
      "legacy_ban|boolean|1|false",
      "id|character varying(64)|1|",
      "user_id|character varying(64)|1|",
      "scope|character varying(80)|1|",
      "reason|text|1|",
      "clause|text|1|",
      "source_id|character varying(64)|0|",
      "created_at|timestamp(3) without time zone|1|CURRENT_TIMESTAMP",
      "expires_at|timestamp(3) without time zone|0|",
      "revoked_at|timestamp(3) without time zone|0|",
    ],
    indexes: [
      "account_restrictions_pkey|unique|id",
      "account_restrictions_user_id_scope_revoked_at_expires_at_idx|index|user_id,scope,revoked_at,expires_at",
    ],
    constraints: [
      "PRIMARY KEY (id)",
      "FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE",
    ],
  },
  agent_safety_events: {
    columns: [
      "id|character varying(64)|1|",
      "user_id|character varying(64)|1|",
      "action_key|character varying(180)|1|",
      "source|character varying(80)|1|",
      "policy_version|character varying(80)|1|",
      "category|character varying(80)|1|",
      "status|character varying(80)|1|",
      "evasion|character varying(80)|1|",
      "evidence_ref|text|0|",
      "review_reason|text|0|",
      "reviewer_id|character varying(64)|0|",
      "reviewed_at|timestamp(3) without time zone|0|",
      "created_at|timestamp(3) without time zone|1|CURRENT_TIMESTAMP",
    ],
    indexes: [
      "agent_safety_events_pkey|unique|id",
      "agent_safety_events_user_id_status_created_at_idx|index|user_id,status,created_at",
      "agent_safety_events_user_id_action_key_key|unique|user_id,action_key",
    ],
    constraints: [
      "PRIMARY KEY (id)",
      "FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE",
    ],
  },
  agent_safety_escalations: {
    columns: [
      "window_days|integer|1|",
      "event_ids|text[]|1|",
      "id|character varying(64)|1|",
      "user_id|character varying(64)|1|",
      "event_id|character varying(64)|1|",
      "level|character varying(80)|1|",
      "restriction_id|character varying(64)|0|",
      "corrected_at|timestamp(3) without time zone|0|",
      "created_at|timestamp(3) without time zone|1|CURRENT_TIMESTAMP",
    ],
    indexes: [
      "agent_safety_escalations_pkey|unique|id",
      "agent_safety_escalations_user_id_level_created_at_idx|index|user_id,level,created_at",
      "agent_safety_escalations_event_id_level_key|unique|event_id,level|corrected_at IS NULL",
    ],
    constraints: [
      "PRIMARY KEY (id)",
      "FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE",
    ],
  },
  agent_safety_policy: {
    columns: [
      "id|character varying(64)|1|",
      "mode|character varying(80)|1|",
      "window_days|integer|1|",
      "ban_days|integer|1|",
      "updated_at|timestamp(3) without time zone|1|CURRENT_TIMESTAMP",
    ],
    indexes: [
      "agent_safety_policy_pkey|unique|id",
    ],
    constraints: [
      "PRIMARY KEY (id)",
    ],
  },
  GovernanceCase: {
    columns: [
      "id|text|1|",
      "requestKey|text|1|",
      "kind|text|1|",
      "targetKind|text|1|",
      "targetId|text|1|",
      "subjectId|text|0|",
      "reporterId|text|0|",
      "requesterKey|text|1|",
      "category|text|1|",
      "statement|text|0|",
      "snapshot|text|0|",
      "status|text|1|'pending'::text",
      "relatedId|text|0|",
      "conclusion|text|0|",
      "createdAt|timestamp(3) without time zone|1|CURRENT_TIMESTAMP",
      "updatedAt|timestamp(3) without time zone|1|",
      "acknowledgeBy|timestamp(3) without time zone|1|",
      "feedbackBy|timestamp(3) without time zone|0|",
      "materialsAt|timestamp(3) without time zone|0|",
      "acknowledgedAt|timestamp(3) without time zone|0|",
      "publicProgress|text|0|",
      "evidenceUntil|timestamp(3) without time zone|0|",
    ],
    indexes: [
      "GovernanceCase_pkey|unique|id",
      "GovernanceCase_requestKey_key|unique|requestKey",
      "GovernanceCase_status_acknowledgeBy_idx|index|status,acknowledgeBy",
      "GovernanceCase_reporterId_createdAt_idx|index|reporterId,createdAt",
      "GovernanceCase_requesterKey_createdAt_idx|index|requesterKey,createdAt",
      "GovernanceCase_targetKind_targetId_idx|index|targetKind,targetId",
      "GovernanceCase_evidenceUntil_idx|index|evidenceUntil",
    ],
    constraints: [
      "PRIMARY KEY (id)",
      "UNIQUE (requestKey)",
    ],
  },
  GovernanceCaseEvent: {
    columns: [
      "id|text|1|",
      "caseId|text|1|",
      "actorId|text|0|",
      "action|text|1|",
      "prior|text|0|",
      "result|text|0|",
      "reason|text|0|",
      "createdAt|timestamp(3) without time zone|1|CURRENT_TIMESTAMP",
    ],
    indexes: [
      "GovernanceCaseEvent_pkey|unique|id",
      "GovernanceCaseEvent_caseId_createdAt_idx|index|caseId,createdAt",
    ],
    constraints: [
      "PRIMARY KEY (id)",
      "FOREIGN KEY (caseId) REFERENCES GovernanceCase(id) ON UPDATE CASCADE ON DELETE RESTRICT",
    ],
  },
  governance_mail: {
    columns: [
      "id|text|1|",
      "eventId|text|1|",
      "userId|text|1|",
      "kind|text|1|",
      "reason|text|1|",
      "measure|text|0|",
      "recipient|text|0|",
      "state|text|1|'pending'::text",
      "mode|text|0|",
      "attemptedAt|timestamp(3) without time zone|0|",
      "requestId|text|0|",
      "messageId|text|0|",
      "detail|text|0|",
      "nextCheckAt|timestamp(3) without time zone|0|",
      "createdAt|timestamp(3) without time zone|1|CURRENT_TIMESTAMP",
      "updatedAt|timestamp(3) without time zone|1|",
    ],
    indexes: [
      "governance_mail_pkey|unique|id",
      "governance_mail_eventId_kind_userId_key|unique|eventId,kind,userId",
      "governance_mail_state_nextCheckAt_createdAt_idx|index|state,nextCheckAt,createdAt",
    ],
    constraints: [
      "PRIMARY KEY (id)",
    ],
  },
  yunshu_request_links: {
    columns: [
      "kind|character varying(12)|1|",
      "localId|character varying(64)|1|",
      "requestId|character varying(64)|1|",
      "createdAt|timestamp(3) without time zone|1|CURRENT_TIMESTAMP",
    ],
    indexes: [
      "yunshu_request_links_pkey|unique|kind,localId,requestId",
      "yunshu_request_links_requestId_idx|index|requestId",
    ],
    constraints: [
      "PRIMARY KEY (kind, localId, requestId)",
    ],
  },
}
const governanceMirrorBody = 'a57e2b0453b9ab8bf79f4ac80a5f2965'

const governanceEnum = ['register', 'login', 'bind', 'reset_password', 'change_password']
const expectedNames = Object.entries(governanceTables).flatMap(([name, table]) => [
  [name, 'r'], ...table.indexes.map(index => [index.split('|')[0], 'i']),
])
const namesAndKinds = rows => rows.map(row => row.name + '|' + row.kind).sort()

/** Catalog evidence contains no user IDs, messages, addresses, or live account data. */
export async function readGovernanceCatalog(tx, phase) {
  const tables = Object.keys(governanceTables)
  const objects = await tx.$queryRawUnsafe(`SELECT c.relname AS name, c.relkind::text AS kind FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND c.relname::text=ANY($1::text[])`,
    expectedNames.map(([name]) => name))
  const labels = await tx.$queryRawUnsafe(`SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid
    JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=current_schema() AND t.typname='EmailVerificationPurpose' ORDER BY e.enumsortorder`)
  const functions = await tx.$queryRawUnsafe(`SELECT md5(p.prosrc) AS body, l.lanname AS language, p.prosecdef AS definer,
    p.proconfig AS config, p.pronargs::int AS args, p.prorettype='trigger'::regtype AS "returnsTrigger"
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname='mirror_legacy_governance_ban'`)
  const triggers = await tx.$queryRawUnsafe(`SELECT t.tgenabled::text AS enabled, t.tgtype::int AS type, p.proname AS function,
    n.nspname=current_schema() AS local, t.tgnargs::int AS args, t.tgqual IS NOT NULL AS filtered,
    ARRAY(SELECT a.attname::text FROM unnest(t.tgattr) k(num) JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=k.num) AS columns
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE t.tgrelid='users'::regclass AND t.tgname='mirror_legacy_ban'`)
  const [bans] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS count,
    md5(coalesce(string_agg(md5(jsonb_build_array(id,banned_at,token_version)::text),'' ORDER BY id),''))
      AS fingerprint FROM users WHERE banned_at IS NOT NULL`)
  const evidence = { objects, labels: labels.map(row => row.label), functions, triggers, bans }
  if (phase === 'before') return evidence
  const [identity] = await tx.$queryRawUnsafe('SELECT current_schema() AS schema')
  const catalog = {}
  for (const table of tables) {
    // Table names come exclusively from the frozen list, including mixed-case identifiers.
    catalog[table] = await readAddedTableState(tx, 'before', table)
    const [row] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS count FROM "${table}"`)
    catalog[table].rowCount = row.count
  }
  const policy = await tx.$queryRawUnsafe(`SELECT id,mode,window_days AS "windowDays",ban_days AS "banDays" FROM agent_safety_policy`)
  const [mirror] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS matched FROM users u JOIN account_restrictions r
    ON r.user_id=u.id AND r.id='legacy-' || md5(u.id || u.banned_at::text)
    WHERE u.banned_at IS NOT NULL AND r.created_at=u.banned_at AND r.legacy_ban AND r.scope='platform'
      AND r.reason='历史账号封禁' AND r.clause='历史处置记录' AND r.source_id='legacy-ban' AND r.expires_at IS NULL AND r.revoked_at IS NULL`)
  return { ...evidence, schema: identity.schema, catalog, policy, mirror }
}

export function assertGovernanceCatalog(state, phase, before) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const fail = label => { throw Error('Governance migration mismatch: ' + label) }
  if (!state || !Number.isInteger(state.bans.count) || !/^[a-f0-9]{32}$/.test(state.bans.fingerprint)) fail('historical bans')
  if (phase === 'before') {
    if (state.objects.length || state.triggers.length || state.functions.length || !same(state.labels, governanceEnum)) fail('pre-existing objects or unexpected email purposes')
    return
  }
  if (phase !== 'after') fail('unknown phase')
  assertGovernanceCatalog(before, 'before')
  if (!same(state.labels, [...governanceEnum, 'appeal']) ||
    !same(namesAndKinds(state.objects), expectedNames.map(pair => pair.join('|')).sort())) fail('objects or email purposes')
  const fn = state.functions[0], trigger = state.triggers[0]
  if (state.functions.length !== 1 || fn.body !== governanceMirrorBody || fn.language !== 'plpgsql' || fn.definer ||
    fn.config !== null || fn.args !== 0 || !fn.returnsTrigger ||
    state.triggers.length !== 1 || trigger.enabled !== 'O' || trigger.type !== 17 || !trigger.local ||
    trigger.function !== 'mirror_legacy_governance_ban' || trigger.args !== 0 || trigger.filtered ||
    !same(trigger.columns, ['banned_at'])) fail('legacy mirror trigger')
  if (state.bans.count !== before.bans.count || state.bans.fingerprint !== before.bans.fingerprint || state.mirror.matched !== before.bans.count) fail('historical ban backfill')
  const seed = state.policy[0]
  if (state.policy.length !== 1 || seed.id !== 'active' || seed.mode !== 'observe' || seed.windowDays !== 30 || seed.banDays !== 7) fail('initial observation policy')
  for (const [name, expected] of Object.entries(governanceTables)) {
    const actual = state.catalog[name]
    const count = name === 'account_restrictions' ? state.bans.count : name === 'agent_safety_policy' ? 1 : 0
    if (actual.rowCount !== count || actual.tables.length !== 1 || actual.tables[0].name !== name || actual.tables[0].kind !== 'r') fail(name + ' rows')
    const columns = actual.columns.map(c => [c.name, c.type, Number(c.required), c.defaultValue ?? ''].join('|'))
    if (!same(columns, expected.columns)) fail(name + ' columns or defaults')
    const constraints = actual.constraints.filter(c => c.kind !== 'n').map(c => c.definition.replaceAll('"', '')).sort()
    if (actual.constraints.some(c => !c.valid) || !same(constraints, [...expected.constraints].sort())) fail(name + ' constraints')
    if (actual.indexes.length !== expected.indexes.length) fail(name + ' indexes')
    for (const signature of expected.indexes) {
      const [index, kind, keys, predicate] = signature.split('|')
      const row = actual.indexes.find(i => i.name === index)
      const unique = kind === 'unique'
      const definition = 'CREATE ' + (unique ? 'UNIQUE ' : '') + 'INDEX ' + index + ' ON ' + state.schema + '.' + name +
        ' USING btree (' + keys.split(',').join(', ') + ')' + (predicate ? ' WHERE (' + predicate + ')' : '')
      if (!row || row.definition.replaceAll('"', '') !== definition || row.unique !== unique || !row.valid || !row.ready || row.expression ||
        row.partial !== Boolean(predicate) || !same(row.columns, keys.split(','))) fail(name + ' index ' + index)
    }
  }
}

export function assertNextPromptColumn(rows, phase) {
  if (!['before', 'after'].includes(phase)) throw Error('Invalid next prompt migration phase')
  const [row] = rows
  if (rows.length !== 1 || row.kind !== 'r'
    || (phase === 'before' ? row.type !== null
      : row.type !== 'jsonb' || row.required !== false || row.defaultValue !== null || row.generated !== '')) {
    throw Error('Agent run next prompt column does not match the reviewed migration')
  }
}

const membershipExistingColumns = {
  agent_provider_attempts: ['membership_window_id', 'membership_reserved_milli', 'membership_reservation_expires_at'],
  ai_usage_logs: ['membership_window_id', 'membership_booked_at'],
  credit_accounts: ['membership_plan', 'subscription_ends_at', 'subscription_started_at', 'pending_membership_plan',
    'pending_subscription_ends_at', 'subscription_anchor_day', 'membership_revision', 'pack_balance_milli'],
  credit_ledger_entries: ['pack_delta_milli'],
  credit_system_settings: ['formal_membership_at'],
}
const membershipNewTables = ['billing_payment_refunds', 'billing_payments', 'membership_orders',
  'membership_payment_attempts', 'membership_windows']
const membershipTypes = ['BillingPaymentChannel', 'BillingPaymentProviderRefundStatus', 'BillingPaymentRefundStatus',
  'BillingPaymentStatus', 'MembershipOrderStatus', 'MembershipPaymentMode', 'MembershipPlan', 'MembershipProduct']
const membershipExistingConstraints = ['agent_provider_attempts_membership_reserved_milli_check',
  'credit_accounts_pack_balance_milli_check', 'credit_accounts_pending_membership_check', 'credit_accounts_subscription_anchor_day_check']
const membershipIndexes = ['agent_provider_membership_reservation_idx', 'credit_accounts_membership_plan_subscription_ends_at_idx',
  'billing_payment_refunds_pkey', 'billing_payment_refunds_payment_id_key', 'billing_payment_refunds_refund_no_key',
  'billing_payment_refunds_provider_refund_id_key', 'billing_payment_refunds_created_at_id_idx', 'billing_payment_refunds_status_created_at_id_idx',
  'billing_payments_pkey', 'billing_payments_user_id_paid_at_idx', 'billing_payments_order_id_key',
  'membership_orders_pkey', 'membership_orders_user_id_status_created_at_idx', 'membership_orders_one_pending',
  'membership_orders_one_paid_wechat_test', 'membership_orders_created_at_id_idx', 'membership_orders_status_created_at_id_idx',
  'membership_payment_attempts_pkey', 'membership_payment_attempts_order_id_idx', 'membership_payment_attempts_one_open',
  'membership_payment_attempts_verified_transaction_id_key', 'membership_windows_pkey',
  'membership_windows_user_id_started_at_plan_key', 'membership_windows_user_id_ends_at_idx']
const membershipJsapiIndex = 'membership_orders_one_paid_wechat_jsapi_test'

/** Read only catalog metadata and whether any of the newly created tables is populated. */
export async function readMembershipCatalog(tx, phase, plan = membershipPlan) {
  const indexes = plan === membershipJsapiMigrationName ? [...membershipIndexes, membershipJsapiIndex] : membershipIndexes
  const rows = await tx.$queryRawUnsafe(`WITH local_relations AS (
      SELECT c.oid, c.relname, c.relkind FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema()
    ), scoped AS (
      SELECT oid, relname, relkind, relname::text = ANY($1::text[]) AS added FROM local_relations
      WHERE relname::text = ANY($1::text[]) OR $2::jsonb ? relname::text
    ), objects AS (
      SELECT 'relations' AS kind, jsonb_build_array(relname, relkind) AS fields FROM scoped
      UNION ALL
      SELECT 'columns', jsonb_build_array(c.relname, a.attname, format_type(a.atttypid,a.atttypmod),
        a.attnotnull, pg_get_expr(d.adbin,d.adrelid), a.attgenerated, a.attidentity)
      FROM scoped c JOIN pg_attribute a ON a.attrelid=c.oid
      LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attnum>0 AND NOT a.attisdropped AND (c.added OR ($2::jsonb -> c.relname::text) ? a.attname::text)
      UNION ALL
      SELECT 'constraints', jsonb_build_array(c.relname, k.conname, k.contype, k.convalidated, pg_get_constraintdef(k.oid))
      FROM scoped c JOIN pg_constraint k ON k.conrelid=c.oid
      WHERE k.contype <> 'n' AND (c.added OR k.conname::text = ANY($3::text[]))
      UNION ALL
      SELECT 'indexes', jsonb_build_array(i.relname, t.relname, x.indisunique, x.indisvalid, x.indisready,
        replace(pg_get_indexdef(i.oid), ' ON ' || quote_ident(current_schema()) || '.', ' ON '))
      FROM local_relations i LEFT JOIN pg_index x ON x.indexrelid=i.oid
      LEFT JOIN local_relations t ON t.oid=x.indrelid
      WHERE i.relname::text = ANY($4::text[]) OR t.relname::text = ANY($1::text[])
      UNION ALL
      SELECT 'types', jsonb_build_array(t.typname, t.typtype,
        ARRAY(SELECT e.enumlabel FROM pg_enum e WHERE e.enumtypid=t.oid ORDER BY e.enumsortorder))
      FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
      WHERE n.nspname=current_schema() AND t.typname::text = ANY($5::text[])
    ) SELECT kind, fields FROM objects ORDER BY kind COLLATE "C", fields::text COLLATE "C"`,
  membershipNewTables, JSON.stringify(membershipExistingColumns), membershipExistingConstraints, indexes, membershipTypes)
  const catalog = { relations: [], columns: [], constraints: [], indexes: [], types: [], populated: [] }
  for (const { kind, fields } of rows) catalog[kind].push(fields)
  if (phase === 'after' && plan === membershipPlan) {
    for (const table of membershipNewTables) {
      if (!catalog.relations.some(([name, kind]) => name === table && kind === 'r')) continue
      const [result] = await tx.$queryRawUnsafe(`SELECT EXISTS (SELECT 1 FROM "${table}") AS populated`)
      if (result.populated) catalog.populated.push(table)
    }
  }
  return catalog
}

// Reviewed PostgreSQL 16 catalog after the four pinned migrations. This binds
// nullable, default-free activation timestamps and the partial order indexes.
const membershipCatalogHashes = {
  columns: '6e73fad24b5db87cf32782b8a0c27ef7d2d6c90a54ece3012cb6e63b5a2ac839',
  constraints: 'e8e27508b16802cce38d4eec78eceb478ddbd564a8296f4ef2c8271dee622cfc',
  indexes: '9058691b7ff88c7fa57125f5710c521169a81b44fc57ba6068b69b135a5f9724',
  types: 'dfbe9f9afcf873ccf1e564dbf4d77823176bd9834eed10cde13dfd265d8415c9',
}
const membershipJsapiCatalogHashes = {
  ...membershipCatalogHashes,
  indexes: 'c13f5b5fbf5ae214c1fad803b21c80be0435069916d6b70efafd3b006f9c7f40',
  types: '8789eb99e4e5883a673a1948a9f4e9f7c9f13a8b892d8937cdddf90aec9a8cab',
}

export function assertMembershipCatalog(catalog, phase, plan = membershipPlan) {
  if (phase !== 'before' && phase !== 'after') throw Error('Invalid membership migration phase')
  const jsapi = plan === membershipJsapiMigrationName
  const installed = phase === 'after' || jsapi
  const relations = [...Object.keys(membershipExistingColumns), ...(installed ? membershipNewTables : [])].sort()
    .map(name => [name, 'r'])
  if (JSON.stringify(catalog.relations) !== JSON.stringify(relations) || catalog.populated.length) {
    throw Error('Membership migration relations or initial rows mismatch')
  }
  const hashes = jsapi && phase === 'after' ? membershipJsapiCatalogHashes : membershipCatalogHashes
  for (const [kind, expected] of Object.entries(hashes)) {
    const matches = installed ? digest(JSON.stringify(catalog[kind])) === expected : catalog[kind].length === 0
    if (!matches) throw Error('Membership migration catalog mismatch: ' + kind)
  }
}

const agentDeviceColumns = [
  ['agent_run_leases', 'device_effect_active', 'boolean', true, 'false', ''],
  ['agent_run_leases', 'device_effect_sequence', 'integer', true, '0', ''],
  ['agent_run_leases', 'last_device_effect_state', 'character varying(16)', false, null, ''],
  ['agent_task_roots', 'execution_location', 'character varying(16)', false, null, ''],
  ['agent_task_roots', 'placement_protocol_version', 'integer', false, null, ''],
]
const agentPlacementConstraint = "CHECK ((((execution_location IS NULL) AND (placement_protocol_version IS NULL)) OR ((execution_location IS NOT NULL) AND (placement_protocol_version IS NOT NULL) AND ((execution_location)::text = ANY ((ARRAY['cloud'::character varying, 'device'::character varying])::text[])) AND (placement_protocol_version = 1))))"

export function assertAgentDeviceExecutionCatalog(catalog, phase) {
  if (!['before', 'after'].includes(phase)) throw Error('Invalid Agent device migration phase')
  const after = phase === 'after'
  if (!sameRows(catalog.tables.map(row => [row.name, row.kind]), [['agent_run_leases', 'r'], ['agent_task_roots', 'r']])
    || !sameRows(catalog.columns.map(row => [row.table, row.name, row.type, row.required, row.defaultValue, row.generated]), after ? agentDeviceColumns : [])
    || !sameRows(catalog.constraints.map(row => [row.table, row.kind, row.definition, row.valid]), after ? [['agent_task_roots', 'c', agentPlacementConstraint, true]] : [])) {
    throw Error('Agent device execution catalog does not match the reviewed migration')
  }
}

export async function readAgentDeviceExecutionCatalog(tx) {
  const tables = await tx.$queryRaw`SELECT relname AS name, relkind::text AS kind FROM pg_class
    WHERE relnamespace = current_schema()::regnamespace AND relname IN ('agent_run_leases', 'agent_task_roots')`
  const columns = await tx.$queryRaw`SELECT c.relname AS "table", a.attname AS name,
    format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required, a.attgenerated::text AS generated,
    pg_get_expr(d.adbin, d.adrelid) AS "defaultValue"
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = current_schema()::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    AND ((c.relname = 'agent_task_roots' AND a.attname IN ('execution_location', 'placement_protocol_version'))
      OR (c.relname = 'agent_run_leases' AND a.attname IN ('device_effect_active', 'device_effect_sequence', 'last_device_effect_state')))`
  const constraints = await tx.$queryRaw`SELECT c.relname AS "table", k.contype::text AS kind,
    pg_get_constraintdef(k.oid) AS definition, k.convalidated AS valid
    FROM pg_class c JOIN pg_constraint k ON k.conrelid = c.oid
    WHERE c.relnamespace = current_schema()::regnamespace AND c.relname = 'agent_task_roots'
    AND k.conname = 'agent_task_roots_execution_placement_check'`
  return { tables, columns, constraints }
}

async function main() {
  const [phase, candidate, baseline, receipt] = process.argv.slice(2)
  const plan = releaseMigrationPlan(candidate, baseline)
  if (phase === 'plan') { process.stdout.write(`${plan}\n`); return }
  if (!['before', 'after'].includes(phase) || !reviewed.has(plan) || !receipt) throw Error('No authorized migration verification')
  const sharedPath = '/opt/chevoink/shared/app.env'
  if (realpathSync(path.join(candidate, '.env')) !== sharedPath) throw Error('Shared production environment path mismatch')
  const { parse } = await import('dotenv')
  const shared = parse(readFileSync(sharedPath))
  const expectedDatabase = assertMigrationEnvironment(process.env, shared)
  const emailAuthOff = value => value == null || /^(?:false|0|off|no)?$/i.test(value.trim())
  if (plan === emailAccountMigrationName
    && (!emailAuthOff(shared.ACCOUNT_EMAIL_AUTH_ENABLED) || !emailAuthOff(process.env.ACCOUNT_EMAIL_AUTH_ENABLED))) {
    throw Error('The shared email auth switch must be off for this migration')
  }
  const { PrismaClient } = await import('@prisma/client')
  const db = new PrismaClient()
  try {
    const evidence = await db.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
      const [database] = await tx.$queryRawUnsafe('SELECT current_database() AS database, current_schema() AS schema')
      assertDatabaseIdentity(database, expectedDatabase)
      const rows = await tx.$queryRawUnsafe(`SELECT migration_name, checksum, finished_at, rolled_back_at, applied_steps_count
        ${fullHistoryPlans.has(plan) ? ', md5(to_jsonb(m)::text) AS "historyHash"' : ''}
        FROM "_prisma_migrations" m ORDER BY migration_name`)
      const checksums = files(path.join(candidate, 'prisma/migrations')).filter(([name]) => name.endsWith('/migration.sql'))
        .map(([name, hash]) => [name.slice(0, -'/migration.sql'.length), hash])
      const before = phase === 'after' ? JSON.parse(readFileSync(path.join(candidate, '.release-migration-before.json'), 'utf8')) : null
      if (before && (before.migration !== plan || before.checksum !== reviewed.get(plan) || before.phase !== 'before')) throw Error('Migration preflight receipt mismatch')
      if (before) assertDatabaseIdentity(database, before.database)
      assertMigrationState(rows, checksums, phase, before?.migrations, plan)
      if (plan === agentDeviceExecutionPlan) {
        const catalog = await readAgentDeviceExecutionCatalog(tx)
        assertAgentDeviceExecutionCatalog(catalog, phase)
        if (before) assertAgentDeviceExecutionCatalog(before.catalog, 'before')
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === membershipPlan || plan === membershipJsapiMigrationName) {
        const catalog = await readMembershipCatalog(tx, phase, plan)
        assertMembershipCatalog(catalog, phase, plan)
        if (before) assertMembershipCatalog(before.catalog, 'before', plan)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === emailTemplateSettingsMigrationName) {
        const columns = await tx.$queryRawUnsafe(`SELECT table_name, column_name, data_type, is_nullable, column_default
          FROM information_schema.columns WHERE table_schema = current_schema() AND
          ((table_name = 'admin_email_templates' AND column_name IN ('library_settings','event_key'))
          OR (table_name = 'governance_mail' AND column_name = 'template_snapshot'))
          ORDER BY table_name, column_name`)
        const indexes = await tx.$queryRawUnsafe(`SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema()
          AND tablename = 'admin_email_templates' AND indexname = 'admin_email_templates_event_key_key'`)
        const expected = phase === 'before' ? [] : [
          ['admin_email_templates', 'event_key', 'text'], ['admin_email_templates', 'library_settings', 'jsonb'], ['governance_mail', 'template_snapshot', 'jsonb'],
        ]
        if (columns.length !== expected.length || columns.some((row, i) => row.table_name !== expected[i][0] ||
          row.column_name !== expected[i][1] || row.data_type !== expected[i][2] || row.is_nullable !== 'YES' || row.column_default !== null)
          || (phase === 'before' ? indexes.length !== 0 : indexes.length !== 1 ||
            !/^CREATE UNIQUE INDEX admin_email_templates_event_key_key ON \S+\.admin_email_templates USING btree \(event_key\)$/.test(indexes[0].indexdef))) {
          throw Error('Email template settings do not match the reviewed migration')
        }
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, columns, indexes }
      }
      if (plan === workbench) {
        const [catalog] = await tx.$queryRawUnsafe(`SELECT
          to_regclass('"AdminShortcuts"') IS NOT NULL AS shortcuts,
          to_regclass('"CreationFailure"') IS NOT NULL AS failures,
          (SELECT count(*)::int FROM information_schema.columns WHERE table_schema=current_schema()
            AND table_name IN ('AdminShortcuts','CreationFailure')) AS columns,
          (SELECT count(*)::int FROM pg_index i JOIN pg_class c ON i.indexrelid=c.oid
            WHERE i.indrelid IN (to_regclass('"AdminShortcuts"'),to_regclass('"CreationFailure"'))
            AND i.indisvalid AND i.indisready AND (i.indisprimary
              OR (c.relname='CreationFailure_source_operationId_key' AND i.indisunique)
              OR c.relname='CreationFailure_reviewedAt_createdAt_id_idx')) AS indexes`)
        const applied = phase === 'after'
        if (catalog.shortcuts !== applied || catalog.failures !== applied ||
            catalog.columns !== (applied ? 13 : 0) || catalog.indexes !== (applied ? 4 : 0)) {
          throw Error('Admin workbench catalog does not match the reviewed migration')
        }
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === resetCardsMigrationName) {
        const [catalog] = await tx.$queryRawUnsafe(`SELECT
          to_regclass('credit_reset_cards') IS NOT NULL AS "cardsExist",
          (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = current_schema()
            AND table_name = 'credit_reset_cards') AS "cardColumns",
          (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = current_schema()
            AND table_name = 'credit_accounts' AND column_name = 'agent_credit_reset_cards_enabled') AS "preferenceColumns",
          EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
            AND table_name = 'credit_accounts' AND column_name = 'agent_credit_reset_cards_enabled'
            AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false') AS "preferenceValid",
          (SELECT count(*)::int FROM pg_constraint WHERE conrelid = to_regclass('credit_reset_cards') AND convalidated
            AND conname IN ('credit_reset_cards_pkey','credit_reset_cards_owner_fkey',
              'credit_reset_cards_grant_check','credit_reset_cards_use_check')) AS "constraints",
          (SELECT count(*)::int FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE i.indrelid = to_regclass('credit_reset_cards') AND i.indisvalid AND i.indisready
            AND ((c.relname IN ('credit_reset_cards_grant_key','credit_reset_cards_use_key') AND i.indisunique)
              OR c.relname IN ('credit_reset_cards_available_idx','credit_reset_cards_history_idx'))) AS "indexes"`)
        const beforeMatches = !catalog.cardsExist && catalog.preferenceColumns === 0
        const afterMatches = catalog.cardsExist && catalog.cardColumns === 13 && catalog.preferenceValid
          && catalog.constraints === 4 && catalog.indexes === 4
        if (phase === 'before' ? !beforeMatches : !afterMatches) throw Error('Quota reset card schema does not match the reviewed migration')
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === nextPromptMigrationName) {
        const catalog = await tx.$queryRawUnsafe(`SELECT c.relkind::text AS kind,
          pg_catalog.format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required,
          pg_get_expr(d.adbin, d.adrelid) AS "defaultValue", a.attgenerated::text AS generated
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'next_prompt_supplement' AND a.attnum > 0 AND NOT a.attisdropped
          LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
          WHERE n.nspname = current_schema() AND c.relname = 'agent_runs'`)
        assertNextPromptColumn(catalog, phase)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === governancePlan) {
        const catalog = await readGovernanceCatalog(tx, phase)
        assertGovernanceCatalog(catalog, phase, before?.catalog)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === directedEmailPlan) {
        const catalog = await readDirectedEmailCatalog(tx, phase)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === verifiedCreditMigrationName) {
        const catalog = await readVerifiedCreditCatalog(tx, phase)
        assertVerifiedCreditCatalog(catalog, phase, before?.catalog)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === deviceSessionsMigrationName) {
        const devices = await readDeviceSessionsState(tx, phase)
        assertDeviceSessionsState(devices, phase, before?.devices)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, devices }
      }
      if (plan === storyProfilesMigrationName) {
        const profiles = await readStoryProfilesState(tx, phase)
        assertStoryProfilesState(profiles, phase, before?.profiles)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, profiles }
      }
      if (plan === personalizationRuleTextsMigrationName) {
        const personalization = await readPersonalizationRuleTextsState(tx, phase)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, personalization }
      }
      if (plan === personalizationRulesMigrationName) {
        const personalization = await readPersonalizationRulesMigrationState(tx, phase)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, personalization }
      }
      if (plan === agentPersonalizationMigrationName) {
        const personalization = await readAgentPersonalizationState(tx, phase)
        assertAgentPersonalizationState(personalization, phase, before?.personalization)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, personalization }
      }
      if (plan === emailAccountMigrationName) {
        const emailAccounts = await readEmailAccountMigrationState(tx, phase, before?.emailAccounts)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, emailAccounts }
      }
      if (plan === savesMigration) {
        const saves = await verifySavesCatalog(tx, phase, before?.saves)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, saves }
      }
      if (plan === publicationMigration) {
        const publication = await verifyPublicationCatalog(tx, phase, before?.publication)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, publication }
      }
      if (plan === inkMigration) {
        const ink = await verifyInkCatalog(tx, phase, before?.ink)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, ink }
      }
      if (plan === appReleaseReadsMigrationName) {
        const appReleaseReads = await readAppReleaseReadsState(tx, phase)
        assertAppReleaseReadsState(appReleaseReads, phase, before?.appReleaseReads)
        return { migration:plan, checksum:reviewed.get(plan), phase, checkedAt:new Date().toISOString(), database, migrations:rows, appReleaseReads }
      }
      if (plan === userNotificationsMigrationName) {
        const userNotifications = await readUserNotificationsState(tx, phase)
        assertUserNotificationsState(userNotifications, phase, before?.userNotifications)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, userNotifications }
      }
      if (plan === announcementReadsMigrationName) {
        const announcementReads = await readAnnouncementReadsState(tx, phase)
        assertAnnouncementReadsState(announcementReads, phase, before?.announcementReads)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, announcementReads }
      }
      if (plan === appReleaseRetentionMigrationName) {
        const retention = await readAppReleaseRetentionState(tx, phase)
        assertAppReleaseRetentionState(retention, phase, before?.retention)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, retention }
      }
      if (plan === adminExperiencePlan) {
        const catalog = await readAdminExperienceState(tx)
        assertAdminExperienceState(catalog, phase, before?.catalog)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      if (plan === adminModelLifecycleMigrationName) {
        const lifecycle = await readAdminModelLifecycleState(tx, phase)
        assertAdminModelLifecycleState(lifecycle, phase, before?.lifecycle)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, lifecycle }
      }
      if (plan === fetchMigrationName) {
        const seed = fetchSeedEvidence(await tx.aiModelConfig.findUnique({ where: { key: 'tool:web-fetch' } }))
        if (phase === 'after') assertFetchSeed(seed, before.seed)
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, seed }
      }
      if (plan === webToolBillingMigrationName) {
        const targets = await tx.$queryRawUnsafe(`SELECT c.key, c.multiplier_bps AS "multiplierBps", c.updated_at AS "updatedAt",
          md5((to_jsonb(c) - 'multiplier_bps' - 'updated_at')::text) AS "protectedHash"
          FROM ai_model_configs c WHERE c.owner_user_id IS NULL AND c.key IN ('tool:web-search','tool:web-fetch') ORDER BY c.key`)
        const [others] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS count,
          md5(coalesce(string_agg(md5(to_jsonb(c)::text), '' ORDER BY c.id), '')) AS hash FROM ai_model_configs c
          WHERE NOT (c.owner_user_id IS NULL AND c.key IN ('tool:web-search','tool:web-fetch'))`)
        let catalog = { targets, others }
        if (phase === 'before') {
          const [tables] = await tx.$queryRawUnsafe("SELECT to_regclass('web_tool_calls')::text AS calls, to_regclass('web_tool_price_migration_20261020')::text AS audit")
          if (targets.length !== 2 || tables.calls || tables.audit) throw Error('Web tool migration baseline mismatch')
        } else {
          const audit = await tx.$queryRawUnsafe('SELECT key, previous_multiplier AS "previousMultiplier", previous_updated_at AS "previousUpdatedAt", applied_at AS "appliedAt" FROM web_tool_price_migration_20261020 ORDER BY key')
          const [count] = await tx.$queryRawUnsafe('SELECT count(*)::int AS calls FROM web_tool_calls')
          catalog = { ...catalog, audit, calls: count.calls }
          assertWebToolBillingState(catalog, before.catalog)
        }
        return { migration: plan, checksum: reviewed.get(plan), phase, checkedAt: new Date().toISOString(), database, migrations: rows, catalog }
      }
      const indexes = await tx.$queryRawUnsafe(`SELECT c.relname AS name, t.relname AS table_name, i.indisunique AS is_unique,
        i.indisvalid AS is_valid, i.indisready AS is_ready, i.indpred IS NOT NULL AS has_predicate, i.indexprs IS NOT NULL AS has_expression,
        ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
        FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid
        JOIN pg_namespace n ON n.oid=t.relnamespace
        WHERE n.nspname=current_schema() AND c.relname IN ('${oldIndex}', '${newIndex}')`)
      assertFindingIndex(indexes, phase)
      return { migration: migrationName, checksum: migrationChecksum, phase, checkedAt: new Date().toISOString(), database, migrations: rows, indexes }
    })
    writeFileSync(receipt, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    process.stdout.write(`[chevoink] migration ${phase} verified\n`)
  } finally { await db.$disconnect() }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
