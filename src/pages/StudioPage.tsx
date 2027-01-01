import '@/features/studio/mobile/tools.css'
import '@/features/studio/mobile/motion.css'
import '@/features/studio/mobile/navigation.css'
import '@/features/studio/mobile/more-tools.css'
import '@/features/studio/mobile/touch-chat.css'
import '@/features/studio/mobile/extra-touch.css'
import '@/features/studio/mobile/memory-follow.css'
import '@/features/studio/mobile/fold.css'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Suspense, useEffect, useMemo, useRef } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'

import { StudioSkeleton } from '@/components/ui/Skeleton'
import { getMe } from '@/features/community/api'
import { createNovelWorkspace, getStudioPayload } from '@/features/studio/api'
import { fetchAgentSessions } from '@/features/studio/agent/agentApi'
import StudioOpenError from '@/features/studio/components/StudioOpenError'
import { isBootstrapNovel, shouldDisplayListedAgentSession } from '@/features/studio/lib/agent-session'
import { readStoredAgentWorkspace } from '@/features/studio/lib/agent-persistence'
import { hasComposerDraft } from '@/features/studio/agent/composer-drafts'
import { lazyPage } from '@/app/lazy-page'
import { loadWithNetworkRetry } from '@/app/resource-load'
import { useShellStore } from '@/store/useShellStore'
import { studioDestination } from '@/features/ink-assistant/ink-destinations'
import type { Novel, UserMePayload } from '../../shared/contracts/index.js'

const loadWorkspace = () => import('@/features/studio/StudioWorkspace')
const StudioWorkspace = lazyPage(loadWorkspace)
const InkSettingsEntry = lazyPage(() => import('@/features/ink-assistant/InkSettingsEntry'))

const INITIAL_NOVEL_TITLE = '未命名作品'
const INITIAL_NOVEL_SUMMARY = '先创建一部作品，再继续完善简介、章节和封面。'
const STUDIO_LAST_NOVEL_STORAGE_KEY = 'studio-last-novel-id'

export default function StudioPage() {
  const { novelId } = useParams()
  const { search,state } = useLocation()
  const params = new URLSearchParams(search)
  const settings = !novelId && !params.has('session') ? studioDestination(params.get('settings')) : undefined
  // The global conversation shares the Studio shell, but has no selected
  // work. Keep that distinction in the URL across reload and sign-in.
  const globalInk = !novelId && !params.has('session') && !settings && params.get('assistant') === 'ink'
  const studioStart=!search && state?.studioStart===true
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const bootstrapRequestedRef = useRef(false)
  const viewerId = useShellStore(state => state.sessionUser?.id)

  const meQuery = useQuery({
    queryKey: ['community', 'me'],
    queryFn: getMe,
    enabled: !novelId,
    refetchOnMount: (query) => query.state.data?.authoredNovels?.length ? true : 'always',
    refetchOnWindowFocus: false,
  })

  const me = meQuery.data?.user?.id === viewerId ? meQuery.data : undefined

  // Start fetching the editor while the entry route resolves the author's work.
  // Direct links can fetch their data and code together.
  useEffect(() => {
    if (novelId) {
      void queryClient.prefetchQuery({
        queryKey: ['studio', novelId],
        queryFn: () => getStudioPayload(novelId),
      })
    } else {
      void loadWithNetworkRetry(loadWorkspace).catch(() => undefined)
    }
  }, [novelId, queryClient])

  const createNovelMutation = useMutation({
    mutationFn: () =>
      createNovelWorkspace({
        title: INITIAL_NOVEL_TITLE,
        summary: INITIAL_NOVEL_SUMMARY,
        tags: [],
        visibility: 'private',
        status: 'draft',
      }),
    onSuccess: (novel) => {
      window.localStorage.setItem(STUDIO_LAST_NOVEL_STORAGE_KEY, novel.id)
      queryClient.setQueryData<UserMePayload>(['community', 'me'], (current) => {
        if (!current) {
          return current
        }

        const currentAuthoredNovels = Array.isArray(current.authoredNovels) ? current.authoredNovels : []
        return {
          ...current,
          authoredNovels: [novel as Novel, ...currentAuthoredNovels.filter((item) => item.id !== novel.id)],
        }
      })
      void queryClient.invalidateQueries({ queryKey: ['community', 'me'] })
      if (!globalInk) navigate(`/studio/novel/${novel.id}${search}`, { replace: true })
    },
  })

  const entry = useMemo(() => {
    const allNovels = me?.authoredNovels ?? []
    const archivedNovelIds = new Set(allNovels.filter(novel => novel.status === 'archived').map(novel => novel.id))
    const authoredNovels = allNovels.filter(novel => !archivedNovelIds.has(novel.id)).sort(
      (left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime(),
    )
    const draftNovelId = me?.drafts?.find(draft => !archivedNovelIds.has(draft.novelId))?.novelId ?? null
    const draftNovel = authoredNovels.find((item) => item.id === draftNovelId) ?? null
    const lastNovelId =
      typeof window !== 'undefined' ? window.localStorage.getItem(STUDIO_LAST_NOVEL_STORAGE_KEY) : null
    const lastNovel =
      lastNovelId ? authoredNovels.find((item) => item.id === lastNovelId) ?? null : null

    const lastWorkspaceHasDraft = lastNovel && viewerId && readStoredAgentWorkspace(lastNovel.id)?.tasks.some(task =>
      hasComposerDraft(viewerId + ':' + lastNovel.id + ':' + task.id))
    const preferRecentSession = authoredNovels.length > 0 && (!lastNovel ||
      (isBootstrapNovel(lastNovel) && !lastWorkspaceHasDraft && authoredNovels.length > 1))
    return { authoredNovels, preferRecentSession, novelId: lastNovel?.id ?? draftNovel?.id ?? authoredNovels[0]?.id ?? draftNovelId }
  }, [me, viewerId])

  const settingsOnly = Boolean(settings)
  const shouldRestoreSession = !globalInk && !studioStart && !novelId && !params.has('session') && !settingsOnly && entry.preferRecentSession
  const recentSessionsQuery = useQuery({
    queryKey: ['agent', 'sessions', 'workspace-navigation'],
    queryFn: () => fetchAgentSessions(),
    enabled: shouldRestoreSession,
    staleTime: 15_000,
    retry: false,
  })
  const recentSession = shouldRestoreSession ? recentSessionsQuery.data?.items.find(session =>
    session.userId === viewerId && session.status !== 'archived' && shouldDisplayListedAgentSession(session, false)
      && entry.authoredNovels.some(novel => novel.id === session.novelId)) : undefined
  const studioEntryNovelId = recentSession?.novelId ?? entry.novelId
  const entrySearch = recentSession ? new URLSearchParams(search) : null
  if (entrySearch && recentSession) entrySearch.set('session', recentSession.id)
  const studioEntrySearch = entrySearch ? '?' + entrySearch.toString() : search

  useEffect(() => {
    if (novelId || globalInk) {
      return
    }

    if (!meQuery.isSuccess || !me || !studioEntryNovelId || (shouldRestoreSession && recentSessionsQuery.isPending && recentSessionsQuery.isFetching)) {
      return
    }

    navigate(`/studio/novel/${studioEntryNovelId}${studioEntrySearch}`, { replace: true, state:studioStart?{studioStart:true}:undefined })
  }, [me, meQuery.isSuccess, navigate, novelId, recentSessionsQuery.isFetching, recentSessionsQuery.isPending,
    globalInk, studioStart, shouldRestoreSession, studioEntryNovelId, studioEntrySearch])

  // 零作品用户直接进入完整 Agent 工作台。占位作品不会出现在公开作品列表中，
  // 首次真正发送后由 Agent 按提示补齐书名、简介与标签；示例点击本身不会创建额外作品。
  useEffect(() => {
    if (novelId || settingsOnly || !meQuery.isSuccess || !meQuery.isFetchedAfterMount || meQuery.isFetching || !Array.isArray(me?.authoredNovels) || studioEntryNovelId
      || createNovelMutation.isPending || createNovelMutation.isSuccess || bootstrapRequestedRef.current) {
      return
    }
    bootstrapRequestedRef.current = true
    createNovelMutation.mutate()
  }, [createNovelMutation, me, meQuery.isFetchedAfterMount, meQuery.isFetching, meQuery.isSuccess, novelId, studioEntryNovelId, settingsOnly])

  const inkHostNovelId = globalInk ? studioEntryNovelId ?? undefined : undefined
  if (novelId || inkHostNovelId) {
    return <Suspense fallback={<StudioSkeleton />}><StudioWorkspace inkHostNovelId={inkHostNovelId} /></Suspense>
  }

  if (!me && (meQuery.isPending || meQuery.isFetching)) {
    return <StudioSkeleton />
  }

  if (meQuery.isError || !me) {
    return (
      <StudioOpenError error={meQuery.error} retry={() => meQuery.refetch()} />
    )
  }

  if (settings && !studioEntryNovelId && meQuery.isFetchedAfterMount) {
    return <Suspense fallback={<StudioSkeleton />}><InkSettingsEntry key={viewerId + search}
      destination={settings} novels={me.authoredNovels ?? []} /></Suspense>
  }

  if (createNovelMutation.isError) {
    return (
      <StudioOpenError
        error={createNovelMutation.error}
        title="新建作品暂时失败"
        retryLabel="重新创建"
        retry={() => {
          createNovelMutation.reset()
          return createNovelMutation.mutateAsync()
        }}
      />
    )
  }

  return <StudioSkeleton />
}
