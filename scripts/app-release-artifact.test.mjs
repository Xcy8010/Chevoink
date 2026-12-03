import { mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { prepareAppRelease } from './prepare-app-release.mjs'
import { checkedAndroidEntry } from './prepare-android-public-entry.mjs'
import { preparePublicLauncherTheme } from './prepare-public-launcher-theme.mjs'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { sealAppArtifact, verifyPreparedAppArtifact, installPreparedAppArtifact, releaseEntryScript } from './app-release-artifact.mjs'
const temporary=await mkdtemp(path.join(os.tmpdir(),'chevoink-release-fixture-'))
test('public Android launcher permits only moving safe-area setup past release selection',()=>{
  const old='import boot\nsetupSafeAreaFallback()\nsetupKeyboardInsetWatcher()\nasync function start(){\n  if(!await bootstrapAppRelease())return\n  render()\n}'
  const next='import boot\nsetupKeyboardInsetWatcher()\nasync function start(){\n  if(!await bootstrapAppRelease())return\n  setupSafeAreaFallback()\n  render()\n}'
  assert.equal(checkedAndroidEntry(old.replaceAll('\n','\r\n'),next),next)
  assert.throws(()=>checkedAndroidEntry(old,next.replace('render()','otherApp()')),/differs/)
  assert.throws(()=>checkedAndroidEntry(old,old),/differs/)
})

const bootTheme = Buffer.from('document.documentElement.classList.add("dark")')
const bootFingerprint = createHash('sha256').update(bootTheme).digest('hex').slice(0, 16)
const themeMeta = '<meta name="theme-color" content="#ffffff" />'
const systemThemeMeta = [
  '<meta name="color-scheme" content="light dark" />',
  '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0e0e0e" />',
  '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />',
].join('\n    ')
const bootStyle = '<style>:root { --boot-mark-image: url(data:image/webp;base64,WA==); }</style>'
const darkBootStyle = bootStyle.replace('</style>', '@media (prefers-color-scheme: dark) { html { background: #0e0e0e; } }</style>')
const publicLauncher = `<!doctype html>
<html lang="zh-CN" data-session-activity="native">
  <head>
    ${themeMeta}
    <title>Current public launcher</title>
    <style>body { margin: 0; }</style>
    ${bootStyle}
    <script src="/boot-theme.js?v=0123456789abcdef"></script>
    <script type="module" crossorigin src="/assets/index-public.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-public.js">
    <link rel="stylesheet" crossorigin href="/assets/index-public.css">
  </head>
  <body><div id="app-loading"></div><div id="root"></div></body>
</html>`
const builtLauncher = publicLauncher
  .replace(themeMeta, systemThemeMeta)
  .replace(bootStyle, darkBootStyle)
  .replace('0123456789abcdef', bootFingerprint)
  .replaceAll('-public.', '-build.')

test('prepares only the public theme metadata, stylesheet and fingerprinted script', () => {
  const observed = publicLauncher.replaceAll('\n', '\r\n')
  const result = preparePublicLauncherTheme(observed, builtLauncher, bootTheme)
  assert.equal(result.scriptPath, `assets/boot-theme-${bootFingerprint}.js`)
  assert.equal(result.index, observed
    .replace(themeMeta, systemThemeMeta.replaceAll('\n', '\r\n'))
    .replace(bootStyle, darkBootStyle)
    .replace('/boot-theme.js?v=0123456789abcdef', `/${result.scriptPath}`))
  assert.equal(result.oldIndexSha256, createHash('sha256').update(observed).digest('hex'))
  assert.equal(result.newIndexSha256, createHash('sha256').update(result.index).digest('hex'))
})

test('refuses ambiguous startup markup and a theme script from a different build', () => {
  assert.throws(() => preparePublicLauncherTheme(publicLauncher.replace(bootStyle, `${bootStyle}\n${bootStyle}`), builtLauncher, bootTheme), /one startup stylesheet/)
  assert.throws(() => preparePublicLauncherTheme(publicLauncher, builtLauncher, Buffer.from('other boot theme')), /fingerprints differ/)
})

after(async()=>{if(!path.resolve(temporary).startsWith(path.resolve(os.tmpdir())+path.sep))throw Error('Unsafe fixture cleanup');await rm(temporary,{recursive:true,force:true})})
async function fixture(id){const directory=path.join(temporary,id);await mkdir(path.join(directory,'assets'),{recursive:true});await writeFile(path.join(directory,'index.html'),`<!doctype html><html><head><script type="module" src="/api/app-releases/artifacts/${id}/assets/app.js"></script></head><body><div id="root"></div></body></html>`);await writeFile(path.join(directory,'assets/app.js'),'document.body.dataset.fixture="synthetic";');return directory}
function metadata(id){return{id,label:'Synthetic version',sourceSha:'a'.repeat(40),compatibility:{api:1,schema:1,task:1,legalConsentUi:true},capabilities:['siteContent'],publicNotes:{features:['Synthetic feature'],fixes:[],changes:[]},validation:{status:'draft'}}}
test('seals immutable exact-byte file identity and leaves missing CI honestly draft',async()=>{const directory=await fixture('draft-fixture');const sealed=await sealAppArtifact(directory,metadata('draft-fixture'));assert.equal(sealed.manifest.validation.status,'draft');assert.match(await readFile(path.join(directory,'index.html'),'utf8'),/<head>\s*<script defer src="\/api\/app-releases\/artifacts\/draft-fixture\/release-entry\.js"><\/script>\s*<script type="module"/);assert.equal((await verifyPreparedAppArtifact(directory)).artifactSha256,sealed.artifactSha256);await writeFile(path.join(directory,'assets/app.js'),'changed');await assert.rejects(verifyPreparedAppArtifact(directory),/differ/)})
test('installs once by manifest ID and refuses overwriting historical artifacts',async()=>{const directory=await fixture('install-fixture');await sealAppArtifact(directory,metadata('install-fixture'));const root=path.join(temporary,'installed');const installed=await installPreparedAppArtifact(directory,root);assert.equal(installed.releaseId,'install-fixture');assert.equal((await verifyPreparedAppArtifact(path.join(root,'install-fixture'))).artifactSha256,installed.artifactSha256);await assert.rejects(installPreparedAppArtifact(directory,root),/EEXIST/)})
test('rejects unexpected files and a build using another entry/base path',async()=>{const directory=await fixture('extra-fixture');await sealAppArtifact(directory,metadata('extra-fixture'));await writeFile(path.join(directory,'unexpected.log'),'synthetic');await assert.rejects(verifyPreparedAppArtifact(directory),/differ/);const bad=await fixture('bad-base');await assert.rejects(sealAppArtifact(bad,metadata('other-id')),/base path/)})
test('restores canonical SPA paths with an external CSP-compatible entry script',()=>{let route;const context={document:{documentElement:{dataset:{}}},location:{search:'?route='+encodeURIComponent('/studio?draft=fixture#part')},history:{replaceState:(_state,_title,value)=>{route=value}},URL,URLSearchParams,window:{addEventListener:()=>{}},setInterval:()=>{}};vm.runInNewContext(releaseEntryScript('version-a'),context);assert.equal(route,'/studio?draft=fixture#part');assert.equal(context.document.documentElement.dataset.appRelease,'version-a');context.location.search='?route='+encodeURIComponent('//evil.example/path');vm.runInNewContext(releaseEntryScript('version-a'),context);assert.equal(route,'/')})
function ciEvidence(sha){return{ciRunId:'123',ci:{headSha:sha,workflowName:'CI',status:'completed',conclusion:'success',jobs:['plan test shards','check / lint / build / audit','merge coverage / test report','check / lint / test / build / audit','test shard 1/1'].map(name=>({name,status:'completed',conclusion:'success'}))}}}
function preparation(id,{dirty=false,attempt=1,ciSha='a'.repeat(40)}={}){
 const revision='a'.repeat(40),out=path.join(temporary,id),calls=[]
 const options={root:temporary,revision,id,label:'Synthetic preparation',notes:{features:['Synthetic'],fixes:[],changes:[]},capabilities:[],out}
 const dependencies={execute:(program,args)=>{calls.push({program,args});if(program==='git'){if(args[0]==='rev-parse')return revision;if(args[0]==='status')return dirty?' M src/example.ts':'';if(args[0]==='show')return 'legalConsent: { termsVersionId, privacyVersionId }';throw Error('Unexpected git operation')}assert.equal(program,process.execPath);assert.ok(args.includes('build'));mkdirSync(path.join(out,'assets'));writeFileSync(path.join(out,'assets/app.js'),'synthetic');writeFileSync(path.join(out,'index.html'),`<html><head><script type="module" src="/api/app-releases/artifacts/${id}/assets/app.js"></script></head></html>`);return ''},readCi:async()=>ciEvidence(ciSha),request:async()=>({run_attempt:attempt,head_sha:revision})}
 return{options,dependencies,calls}
}
test('preparation refuses dirty candidates before building or reading CI',async()=>{const test=preparation('dirty-preparation',{dirty:true});let read=false;test.dependencies.readCi=async()=>{read=true;return ciEvidence(test.options.revision)};await assert.rejects(prepareAppRelease(test.options,test.dependencies),/clean exact/);assert.equal(read,false);assert.ok(test.calls.every(call=>call.program==='git'))})
test('preparation accepts original same-SHA evidence but refuses reruns and unrelated SHA evidence',async()=>{const original=preparation('original-preparation');const result=await prepareAppRelease(original.options,original.dependencies);assert.equal(result.manifest.validation.status,'verified');assert.equal(result.manifest.validation.originalAttempt,1);const rerun=preparation('rerun-preparation',{attempt:2});await assert.rejects(prepareAppRelease(rerun.options,rerun.dependencies),/original same-SHA/);assert.ok(rerun.calls.every(call=>call.program==='git'));const unrelated=preparation('wrong-ci-preparation',{ciSha:'b'.repeat(40)});await assert.rejects(prepareAppRelease(unrelated.options,unrelated.dependencies),/Incomplete original same-SHA/)})
test('draft preparation performs no CI lookup and remains activation-ineligible',async()=>{const draft=preparation('honest-draft-preparation');draft.options.draft=true;draft.dependencies.readCi=async()=>{throw Error('Draft must not assert CI')};const result=await prepareAppRelease(draft.options,draft.dependencies);assert.equal(result.manifest.validation.status,'draft')})
test('preparation includes legacy email binding once by default',async()=>{
 for(const [suffix,capabilities] of [['default',[]],['explicit',['legacyEmailBinding']]]){
  const fixture=preparation(`legacy-email-${suffix}`)
  fixture.options.capabilities=capabilities
  const result=await prepareAppRelease(fixture.options,fixture.dependencies)
  assert.deepEqual(result.manifest.capabilities,['legacyEmailBinding'])
 }
})
