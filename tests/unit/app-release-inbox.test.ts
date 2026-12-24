import { beforeEach,expect,it,vi } from 'vitest'
import type { Request } from 'express'
import { markReleaseInboxRead, readReleaseInbox } from '../../api/lib/app-release-inbox'
const db=vi.hoisted(()=>({user:{findUnique:vi.fn()},appReleaseRead:{findMany:vi.fn(),createMany:vi.fn()}}))
const changelog=vi.hoisted(()=>vi.fn())
const session=vi.hoisted(()=>vi.fn())
vi.mock('../../api/lib/auth-session.js',()=>({getSessionUserId:session}))
vi.mock('../../api/lib/app-releases.js',()=>({readAppReleaseChangelog:changelog}))
vi.mock('../../api/lib/prisma.js',()=>({prisma:db,DataAccessError:class extends Error {constructor(public status:number,public code:string,message:string){super(message)}}}))
const req={} as Request
const activation=(revision:number,releasedAt:string)=>({revision,releasedAt,action:'full_release',releaseId:'stable-'+revision,label:'公开版本',notes:{features:[],fixes:[],changes:['更新']}})
beforeEach(()=>{
  vi.resetAllMocks()
  session.mockReturnValue('author')
  db.user.findUnique.mockResolvedValue({createdAt:new Date('2026-12-01')})
  db.appReleaseRead.findMany.mockResolvedValue([{activationKey:'stable-2'}])
  changelog.mockResolvedValue({stable:[activation(3,'2026-12-24'),activation(2,'2026-12-23'),activation(1,'2026-11-20')],test:null})
})
it('only counts published visible releases after account creation which are not read',async()=>{
  expect((await readReleaseInbox(req)).unreadKeys).toEqual(['stable-3'])
})
it('marks only visible unread requested releases and never writes another account or hidden test',async()=>{
  expect(await markReleaseInboxRead(req,{viewerId:'author',keys:['stable-3','stable-3','stable-1','test-1','stable-2']})).toEqual({readKeys:['stable-3']})
  expect(db.appReleaseRead.createMany).toHaveBeenCalledExactlyOnceWith({data:[{userId:'author',activationKey:'stable-3'}],skipDuplicates:true})
  await expect(markReleaseInboxRead(req,{viewerId:'other',keys:['stable-3']})).rejects.toMatchObject({status:409})
  session.mockReturnValue(null)
  await expect(readReleaseInbox(req)).rejects.toMatchObject({status:401})
})
