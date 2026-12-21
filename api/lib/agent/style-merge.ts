import { createHash } from 'node:crypto'
import type { Prisma, StyleLearningJob } from '@prisma/client'
import { type StartStyleMerge, type PublishedStyle, type StyleRule, type MergeView, styleRuleSchema } from '../../../shared/contracts/style-learning.js'
import { resolveStyleChoices } from '../../../shared/style-merge.js'
import { DataAccessError } from '../prisma.js'
import { personalLibrary, styleTitle } from './style-access.js'
import { checkPrivateText, readPublishedRules } from './style-publication.js'
import { type WritingRule, type Comparison, styleQuestions, comparisonWindows } from './style-merge-analysis.js'

type PublicRef = { publicationId:string; index:number }
type Reference = { source:number; value: WritingRule | PublicRef }
type Plan = { names:string[]; publications:string[]; direct:(string|null)[]; refs:Reference[] }
type Part = { merge?:Plan; indexes:number[] }
type Catalog = Map<string, PublishedStyle>
type Snapshot = Pick<StyleLearningJob,'chunks'|'reports'|'rules'|'status'>

export function mergePlan(job:Pick<StyleLearningJob,'chunks'>) {
  return (job.chunks as unknown as Part[])?.[0]?.merge
}
export const mergeIndexes = (job:StyleLearningJob) => (job.chunks as unknown as Part[])[job.processed].indexes
export const missingMerge = () => new DataAccessError(409,'STYLE_MERGE_MISSING','有公开文笔已撤回，请重新选择文笔。')
const changed = () => new DataAccessError(409,'STYLE_MERGE_CHANGED','文笔已更新，请重新选择。')
export const mergeFingerprint = (input:StartStyleMerge) => createHash('sha256')
  .update(JSON.stringify([input.sources,input.useDefaultName ? null : input.title])).digest('hex')

export function mergeCatalog(tx:Prisma.TransactionClient,userId:string,jobs:Snapshot[],extra:string[]=[],lock=false) {
  const ids=new Set(extra)
  for (const job of jobs) for (const id of mergePlan(job)?.publications??[]) ids.add(id)
  return readPublishedRules(tx,userId,[...ids],lock)
}

// Published rules remain live references, including when a blend is merged again.
// No excerpts, author manuscripts or model reports are copied from the sources.
function readPlan(plan:Plan, catalog:Catalog) {
  if (plan.publications.some(id=>!catalog.has(id))) return null
  const sources:MergeView['sources']=plan.names.map((name,i)=>{
    const id=plan.direct[i]
    const pub=id && catalog.get(id)
    return pub ? {name:pub.title,author:pub.author} : {name}
  })
  const rows:WritingRule[]=[]
  for (const {value} of plan.refs) {
    if ('publicationId' in value) {
      const item=catalog.get(value.publicationId)
      if (!item?.rules[value.index]) return null
      rows.push(item.rules[value.index])
    } else rows.push(value)
  }
  const titles=plan.refs.map(({source})=>sources[source].name)
  return {sources,rows,titles}
}

export function readMerge(job:Snapshot,catalog:Catalog) {
  const plan=mergePlan(job)!
  const data=readPlan(plan,catalog)
  const questions=data && job.status==='choosing'
    ? styleQuestions(data.rows,data.titles,job.reports as unknown as Comparison[]) : []
  const merge:MergeView={sources:data?.sources??[],questions,unavailable:!data}
  const rules:StyleRule[]=data && job.status==='ready'
    ? (job.rules as number[]).map(index=>({...data.rows[index],evidence:data.titles[index]})) : []
  return { merge, rules, rows:data?.rows }
}

export function finishMerge(job:StyleLearningJob,catalog:Catalog,answers:(number|null)[]) {
  const {merge,rows}=readMerge(job,catalog)
  if (!rows) throw missingMerge()
  const {pending,removed}=resolveStyleChoices(merge.questions,answers)
  if (job.status!=='choosing' || pending!==-1 || !merge.questions.length || answers.length>merge.questions.length) {
    throw new DataAccessError(400,'STYLE_MERGE_INCOMPLETE','请选择每处冲突要保留的写法。')
  }
  return rows.flatMap((_,id)=>removed.has(id)?[]:[id])
}

export async function createMergeProfile(tx:Prisma.TransactionClient,userId:string,novelId:string,input:StartStyleMerge) {
  const ids=input.sources.filter(s=>s.kind!=='public').map(s=>s.id)
  const jobs=await tx.styleLearningJob.findMany({where:{id:{in:ids},profile:personalLibrary(userId),status:'ready',error:null},
    include:{profile:{select:{name:true,novelId:true}}}})
  if (new Set(jobs.map(job=>job.profileId)).size!==ids.length) throw changed()
  const catalog=await mergeCatalog(tx,userId,jobs,input.sources.filter(s=>s.kind==='public').map(s=>s.id),true)
  const direct=input.sources.map(item=>item.kind==='public'?item.id:null)
  const publications=new Set(direct.filter((id):id is string=>!!id))
  for (const job of jobs) for (const id of mergePlan(job)?.publications??[]) {
    if (!catalog.has(id)) throw missingMerge()
    publications.add(id)
  }
  const refs:Reference[]=[]
  const names:string[]=[]
  const seen=new Set<string>()
  for (const [source,item] of input.sources.entries()) {
    const add=(value:Reference['value'])=>{
      const row='publicationId' in value ? catalog.get(value.publicationId)?.rules[value.index] : value
      if (!row) throw missingMerge()
      const key=row.dimension+'|'+row.rule.normalize('NFKC').replace(/[\s。！!.]+$/gu,'')
      if (!seen.has(key)) { refs.push({source,value}); seen.add(key) }
    }
    if (item.kind==='public') {
      const pub=catalog.get(item.id)
      if (!pub) throw missingMerge()
      names.push('')
      pub.rules.forEach((_,index)=>add({publicationId:item.id,index}))
    } else {
      const job=jobs.find(j=>j.id===item.id)
      if (!job || (item.kind==='mine') !== (job.profile.novelId===novelId) ||
        job.revision!==item.revision || !(job.rules as unknown[]).length) throw changed()
      names.push(job.profile.name)
      const plan=mergePlan(job)
      if (plan) for (const index of job.rules as number[]) add(plan.refs[index].value)
      else {
        const rules=styleRuleSchema.array().parse(job.rules)
        const evidence=(job.reports as unknown as {rules:StyleRule[]}[]).flatMap(report=>report.rules)
        checkPrivateText('',rules,job.chunks as unknown as {name:string;content:string}[],
          [...rules,...evidence].map(r=>r.evidence),'「'+job.profile.name+'」的写法含有原文，请先修改规则再整合。')
        for (const {dimension,rule} of rules) add({dimension,rule})
      }
    }
  }
  const plan:Plan={names,refs,direct,publications:[...publications]}
  const {rows}=readPlan(plan,catalog)!
  const windows=comparisonWindows(rows)
  if (windows.length>28) throw new DataAccessError(400,'STYLE_MERGE_SIZE','规则较多，请减少本次选择的文笔。')
  const name=await styleTitle(tx,userId,novelId,input.useDefaultName?'':input.title)
  const source=await tx.corpusSource.create({data:{userId,novelId,name,scope:'novel',sourceClass:'author_private',
    rightsHolder:userId,license:'Private-Style-Combination',rightsStatus:'approved',
    rightsEvidence:'仅在当前作品使用所选写作规则。公开来源可由作者撤回。',auditedAt:new Date()}})
  const profile=await tx.styleProfile.create({data:{userId,novelId,name,kind:'author',sourceId:source.id,
    stats:{type:'style-merge.v1'},sampleChars:0,sampleCount:0,contentHash:mergeFingerprint(input)}})
  const chunks:Part[]=windows.map((indexes,i)=>i===0?{merge:plan,indexes}:{indexes})
  return {profileId:profile.id,chunks}
}
