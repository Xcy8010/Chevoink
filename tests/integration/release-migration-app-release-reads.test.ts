import { afterAll, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { assertAppReleaseReadsState, readAppReleaseReadsState } from '../../scripts/verify-release-migration.mjs'
import { verifyTestDatabase } from '../support/database-preflight.js'
await verifyTestDatabase(true)
afterAll(async()=>{await prisma.$disconnect()})
it('verifies the exact PostgreSQL release read table and initially empty receipt catalog', async()=>{
  const state=await prisma.$transaction(async tx=>{
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
    return readAppReleaseReadsState(tx,'after')
  })
  assertAppReleaseReadsState(state,'after',{tables:[],columns:[],indexes:[],constraints:[],rowCount:null})
})
