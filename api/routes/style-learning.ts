import { Router } from 'express'
import { browseStyles, changePublication } from '../lib/agent/style-publication.js'
import { personalStyleSchema, startStyleMergeSchema, publicationSchema, startStyleLearningSchema, changeStyleLearningSchema } from '../../shared/contracts/style-learning.js'
import { changePersonalStyle, readPersonalRules } from '../lib/agent/personal-styles.js'
import { requireSessionUserId } from '../lib/auth-session.js'
import { buildSuccess, createRequestId } from '../lib/http.js'
import { parseBody } from '../lib/parse-body.js'
import { sendRouteError } from '../lib/route-error.js'
import { changeStyleLearning, getStyleLearningWorkspace, previewStyleSamples, startStyleLearning, startStyleMerge } from '../lib/agent/style-learning.js'

const router = Router()
router.get('/novels/:novelId/style-learning', async (req, res) => {
  const requestId = createRequestId()
  try { res.json(buildSuccess(requestId, await getStyleLearningWorkspace(requireSessionUserId(req), req.params.novelId))) }
  catch (error) { sendRouteError(res, requestId, error) }
})
router.get('/novels/:novelId/style-learning/samples/:id', async (req, res) => {
  const requestId = createRequestId()
  try { res.json(buildSuccess(requestId, await previewStyleSamples(requireSessionUserId(req), req.params.novelId, req.params.id))) }
  catch (error) { sendRouteError(res, requestId, error) }
})
router.post('/novels/:novelId/style-learning', async (req, res) => {
  const requestId = createRequestId()
  try { res.status(202).json(buildSuccess(requestId, await startStyleLearning(requireSessionUserId(req), req.params.novelId, parseBody(startStyleLearningSchema, req.body, '请确认模型和样章发送授权。')))) }
  catch (error) { sendRouteError(res, requestId, error) }
})
router.get('/novels/:novelId/style-learning/personal/:jobId', async (req, res) => {
  const requestId = createRequestId()
  try { res.json(buildSuccess(requestId, await readPersonalRules(requireSessionUserId(req), req.params.novelId, req.params.jobId))) }
  catch (error) { sendRouteError(res, requestId, error) }
})
router.post('/novels/:novelId/style-learning/personal', async (req, res) => {
  const requestId = createRequestId()
  try {
    await changePersonalStyle(requireSessionUserId(req), req.params.novelId, parseBody(personalStyleSchema, req.body, '请选择要使用的文笔。'))
    res.json(buildSuccess(requestId, { ok: true }))
  } catch (error) { sendRouteError(res, requestId, error) }
})
router.post('/novels/:novelId/style-learning/merge', async (req,res) => {
  const requestId=createRequestId()
  try {
    const result=await startStyleMerge(requireSessionUserId(req),req.params.novelId,
      parseBody(startStyleMergeSchema,req.body,'请核对名称、模型和要整合的文笔。'))
    res.status(202).json(buildSuccess(requestId,result))
  } catch(error) { sendRouteError(res,requestId,error) }
})
router.patch('/novels/:novelId/style-learning/:id', async (req, res) => {
  const requestId = createRequestId()
  try { res.json(buildSuccess(requestId, await changeStyleLearning(requireSessionUserId(req), req.params.novelId, req.params.id, parseBody(changeStyleLearningSchema, req.body, '学习操作参数无效。')))) }
  catch (error) { sendRouteError(res, requestId, error) }
})
router.get('/novels/:novelId/style-learning/public', async (req, res) => {
  const requestId = createRequestId()
  try {
    const cursor = typeof req.query.after === 'string' ? req.query.after : undefined
    res.json(buildSuccess(requestId, await browseStyles(requireSessionUserId(req), req.params.novelId, cursor)))
  } catch (error) { sendRouteError(res, requestId, error) }
})
router.post('/novels/:novelId/style-learning/public', async (req, res) => {
  const requestId = createRequestId()
  try {
    const action = parseBody(publicationSchema, req.body, '请重新核对要公开或使用的文笔。')
    res.json(buildSuccess(requestId, { style: await changePublication(requireSessionUserId(req), req.params.novelId, action) }))
  } catch (error) { sendRouteError(res, requestId, error) }
})
export default router
