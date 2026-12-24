import type { Request } from 'express'
import { getSessionUserId } from './auth-session.js'
import { readAppReleaseChangelog } from './app-releases.js'
import { DataAccessError, prisma } from './prisma.js'
import { releaseActivationKey, type ReleaseInbox, type ReleaseInboxRead } from '../../shared/contracts/app-release.js'

export async function readReleaseInbox(req: Request):Promise<ReleaseInbox> {
  const viewerId=getSessionUserId(req)
  if(!viewerId) throw new DataAccessError(401,'AUTH_REQUIRED','请先登录。')
  const [changelog,viewer,reads]=await Promise.all([
    readAppReleaseChangelog(req),
    prisma.user.findUnique({where:{id:viewerId},select:{createdAt:true}}),
    prisma.appReleaseRead.findMany({where:{userId:viewerId},select:{activationKey:true}}),
  ])
  if(!viewer) throw new DataAccessError(401,'AUTH_REQUIRED','请先登录。')
  const seen=new Set(reads.map(row=>row.activationKey))
  const entries=[...(changelog.test?[changelog.test]:[]),...changelog.stable]
  return {...changelog,viewerId,unreadKeys:entries.filter(release=>Date.parse(release.releasedAt)>=viewer.createdAt.getTime()&&!seen.has(releaseActivationKey(release))).map(releaseActivationKey)}
}
export async function markReleaseInboxRead(req:Request,input:ReleaseInboxRead) {
  const viewerId=getSessionUserId(req)
  if(!viewerId) throw new DataAccessError(401,'AUTH_REQUIRED','请先登录。')
  if(viewerId!==input.viewerId) throw new DataAccessError(409,'RELEASE_VIEWER_CHANGED','登录账号已变化，请刷新后重试。')
  const inbox=await readReleaseInbox(req)
  const visible=new Set(inbox.unreadKeys)
  const readKeys=[...new Set(input.keys)].filter(key=>visible.has(key))
  if(readKeys.length) await prisma.appReleaseRead.createMany({data:readKeys.map(activationKey=>({userId:viewerId,activationKey})),skipDuplicates:true})
  return {readKeys}
}
