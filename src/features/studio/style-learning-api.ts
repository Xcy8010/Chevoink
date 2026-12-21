import type { PersonalStyleAction, StartStyleMerge, PublicationAction, PublishedStyle, StyleCatalog, ChangeStyleLearning, StartStyleLearning, StyleLearningView, StyleLearningWorkspace } from '../../../shared/contracts/style-learning'
import { requestData } from './api'

const path = (novelId: string) => `/api/agent/novels/${encodeURIComponent(novelId)}/style-learning`
export const getStyleWorkspace = (novelId: string) => requestData<StyleLearningWorkspace>(path(novelId))
export const getPersonalStyleRules = (novelId: string, jobId: string) =>
  requestData<{ revision: number; rules: PublishedStyle['rules'] }>(path(novelId) + '/personal/' + encodeURIComponent(jobId))
export const changePersonalStyleApi = (novelId: string, input: PersonalStyleAction) =>
  requestData<{ ok: true }>(path(novelId) + '/personal', { method: 'POST', body: JSON.stringify(input) })
export const getStyleSamples = (novelId: string, id: string) => requestData<{ exact: boolean; files: { name: string; content: string }[] }>(`${path(novelId)}/samples/${encodeURIComponent(id)}`)
export const startStyleLearningApi = (novelId: string, input: StartStyleLearning) => requestData<StyleLearningView>(path(novelId), { method: 'POST', body: JSON.stringify(input) })
export const changeStyleLearningApi = (novelId: string, id: string, input: ChangeStyleLearning) => requestData<StyleLearningView>(`${path(novelId)}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) })

export const getPublicStyles = (novelId: string, cursor: string | null) =>
  requestData<StyleCatalog>(path(novelId) + '/public' + (cursor ? '?after=' + encodeURIComponent(cursor) : ''))
export const changePublicationApi = (novelId: string, input: PublicationAction) =>
  requestData<{ style: PublishedStyle | null }>(path(novelId) + '/public', { method: 'POST', body: JSON.stringify(input) })

export const startStyleMergeApi = (novelId:string,input:StartStyleMerge) =>
  requestData<{profileId:string}>(path(novelId)+'/merge',{method:'POST',body:JSON.stringify(input)})
