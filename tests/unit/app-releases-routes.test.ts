import express from 'express'
import request from 'supertest'
import { beforeEach, expect, it, vi } from 'vitest'
import router,{ publicAppReleaseRouter } from '../../api/routes/app-releases.js'
import { env } from '../../api/config/env.js'
const mocks=vi.hoisted(()=>({admin:vi.fn(),select:vi.fn(),import:vi.fn(),preview:vi.fn(),execute:vi.fn(),reconcile:vi.fn(),session:vi.fn(),clearSession:vi.fn(),installed:vi.fn(),file:vi.fn(),previewLaunch:vi.fn(),changelog:vi.fn()}))
vi.mock('../../api/lib/admin-auth.js',()=>({requireAdmin:mocks.admin,getRequestIp:()=>null}))
vi.mock('../../api/lib/auth-session.js',()=>({getSessionUserId:()=>null,bridgeSessionCookies:mocks.session,clearSession:mocks.clearSession}))
vi.mock('../../api/lib/app-releases.js',()=>({importAppRelease:mocks.import,previewAppRelease:mocks.preview,executeAppRelease:mocks.execute,reconcileAppRelease:mocks.reconcile,selectAppRelease:mocks.select,listAppReleases:vi.fn(),readAppReleaseChangelog:mocks.changelog,verifyEmailAuthPreviewLaunch:mocks.previewLaunch}))
vi.mock('../../api/lib/app-release-artifacts.js',async(importOriginal)=>({
 ...await importOriginal<typeof import('../../api/lib/app-release-artifacts.js')>(),
 readInstalledAppRelease:mocks.installed,readAppReleaseFile:mocks.file,
}))
const app=express();app.set('trust proxy',1);app.use(express.json());app.use('/public',publicAppReleaseRouter);app.use('/admin',router)
beforeEach(()=>{vi.clearAllMocks();mocks.admin.mockResolvedValue({id:'admin',isSuperAdmin:true});mocks.select.mockResolvedValue({mode:'artifact',channel:'stable',release:{id:'stable-version',label:'Stable',notes:{features:['Feature'],fixes:[],changes:[]},capabilities:[],entryUrl:'/public/artifacts/stable-version/index.html'}});mocks.installed.mockResolvedValue({manifest:{}});mocks.file.mockResolvedValue(Buffer.from('synthetic-module'))})
it('issues the browser preview only through the exact same-origin HTTPS cookie-session action',async()=>{
 const previous={webUrl:env.webUrl,authSessionSecret:env.authSessionSecret}
 Object.assign(env,{webUrl:'https://app.example.test',authSessionSecret:'synthetic-test-key'})
 const body={releaseId:'test-version',revision:7}
 const launch=()=>request(app).post('/admin/email-auth-preview').set('Host','app.example.test').set('X-Forwarded-Proto','https')
 try{
  expect((await launch().set('Origin','https://other.example.test').send(body)).status).toBe(403)
  expect((await launch().set('Origin',env.webUrl).set('Authorization','Bearer fixture').send(body)).status).toBe(403)
  expect(mocks.previewLaunch).not.toHaveBeenCalled()
  mocks.previewLaunch.mockResolvedValue('approved@example.test')
  const result=await launch().set('Origin',env.webUrl).send(body)
  expect(result.status).toBe(200)
  expect(result.headers['cache-control']).toBe('private, no-store')
  expect(result.headers['set-cookie']?.[0]).toMatch(/^__Host-chevoink_email_auth_preview=/)
  expect(JSON.stringify(result.body)).not.toContain('approved@example.test')
  expect(mocks.previewLaunch).toHaveBeenCalledWith('admin','test-version',7)
  expect(mocks.clearSession).toHaveBeenCalledTimes(1)
 }finally{Object.assign(env,previous)}
})
it('serves only the server-assigned artifact with private no-store and no manifest exposure',async()=>{let response=await request(app).get('/public/artifacts/stable-version/assets/app.js');expect(response.status).toBe(200);expect(response.headers['cache-control']).toBe('private, no-store');expect(response.headers.vary).toBe('Cookie, Authorization');expect(mocks.file).toHaveBeenCalledWith(expect.anything(),'assets/app.js');response=await request(app).get('/public/artifacts/test-version/assets/app.js').set('x-release-channel','test');expect(response.status).toBe(403);expect(response.body.error.code).toBe('APP_RELEASE_NOT_ASSIGNED')})
it('returns public selection without leaking exact SHA, CI, diagnostics or upstream configuration',async()=>{const response=await request(app).get('/public/bootstrap');expect(response.status).toBe(200);expect(response.body.data.release.label).toBe('Stable');expect(JSON.stringify(response.body)).not.toMatch(/sourceSha|ciRunId|artifactSha256|provider|baseUrl/)})
it('serves the changelog without shared caching or changing bootstrap', async () => {
 const data = { stable: [], test: null }
 mocks.changelog.mockResolvedValue(data)
 const response = await request(app).get('/public/changelog').expect(200)
 expect(response.headers['cache-control']).toBe('private, no-store')
 expect(response.headers.vary).toBe('Cookie, Authorization')
 expect(response.body.data).toEqual(data)
 expect(mocks.select).not.toHaveBeenCalled()
})
it.each(['mp4', 'webm'])('serves only the requested bytes of an assigned and verified %s clip', async extension => {
 const url = '/public/artifacts/stable-version/assets/clip.' + extension
 const clip = Buffer.from('0123456789')
 mocks.file.mockResolvedValue(clip)
 for (const [range, start, end] of [
  ['0-1', 0, 1], ['4-6', 4, 6], ['7-', 7, 9], ['8-20', 8, 9], ['-3', 7, 9], ['-12', 0, 9],
 ] as const) {
  const response = await request(app).get(url).set('Range', 'bytes=' + range).buffer(true)
   .expect(206).expect('Accept-Ranges', 'bytes').expect('Content-Range', `bytes ${start}-${end}/10`)
   .expect('Content-Length', String(end - start + 1)).expect('Content-Type', 'video/' + extension)
   .expect('Cache-Control', 'private, no-store')
  expect(response.body).toEqual(clip.subarray(start, end + 1))
 }
 for (const range of ['10-', '-0', '7-6']) {
  await request(app).get(url).set('Range', 'bytes=' + range).expect(416).expect('Content-Range', 'bytes */10')
 }
 await request(app).get(url).expect(200).expect('Content-Length', '10')
 await request(app).get(url).set('Range', 'bytes=0-1').set('If-Range', '"unknown"').expect(200)
 await request(app).get(url).set('Range', 'bytes=0-1,5-6').expect(200)
 await request(app).get(url.replace('clip.' + extension, 'app.js')).set('Range', 'bytes=0-1').expect(200)
 const reads = mocks.file.mock.calls.length
 await request(app).get(url.replace('stable-version', 'other-version')).set('Range', 'bytes=0-1').expect(403)
 expect(mocks.file).toHaveBeenCalledTimes(reads)
})
it('attaches the foreground listener only to delivered old HTML, preserving its verified source',async()=>{
 const source=Buffer.from('<html><head><script src="release-entry.js"></script></head><body></body></html>')
 mocks.file.mockResolvedValue(source)
 const old=await request(app).get('/public/artifacts/stable-version/index.html').expect(200)
 expect(old.text).toContain('<head><script src="/api/app-releases/legacy-foreground.js"></script>')
 expect(old.headers['cache-control']).toBe('private, no-store')
 expect(source.toString()).not.toContain('legacy-foreground.js')
 const modern=source.toString().replace('<html>','<html data-session-activity="native">')
 mocks.file.mockResolvedValue(Buffer.from(modern))
 expect((await request(app).get('/public/artifacts/stable-version/index.html').expect(200)).text).toBe(modern)
 const listener=await request(app).get('/public/legacy-foreground.js').expect(200)
 expect(listener.headers['content-type']).toContain('javascript')
 expect(listener.text).toContain("document.addEventListener('visibilitychange'")
})
it('rejects client file paths and verification booleans as import evidence',async()=>{const response=await request(app).post('/admin/import').send({releaseId:'candidate',path:'/tmp/forged',verified:true,sourceSha:'a'.repeat(40)});expect(response.status).toBe(400);expect(mocks.import).not.toHaveBeenCalled()})
it('passes only release ID to the protected manifest importer',async()=>{mocks.import.mockResolvedValue({id:'candidate'});const response=await request(app).post('/admin/import').send({releaseId:'candidate'});expect(response.status).toBe(201);expect(mocks.import).toHaveBeenCalledWith('admin','candidate',null)})
it('preserves operation ID and expected revision when executing an explicitly previewed request',async()=>{mocks.execute.mockResolvedValue({status:'applied'});const body={action:'full_release',releaseId:'candidate',operationId:'00000000-0000-4000-8000-000000000001',previewHash:'b'.repeat(64),expectedRevision:3};const response=await request(app).post('/admin/execute').send(body);expect(response.status).toBe(200);expect(mocks.execute).toHaveBeenCalledWith('admin',body,null)})
