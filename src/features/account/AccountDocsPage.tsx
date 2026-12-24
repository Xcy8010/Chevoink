import WebPageLink from './WebPageLink'
import ChoiceMenu from '@/components/ui/ChoiceMenu'
import { usePublicSiteContent } from '@/features/site-content/public-api'
import { useQuery } from '@tanstack/react-query'
import { fetchPublicCreditPolicy } from './credits-api'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, Search } from 'lucide-react'
import { SiteLink as Link } from '@/components/EmbeddedRouteLink'
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom'

import { isNativeApp } from '@/lib/native-app'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import './account-docs.css'
import { cn } from '@/lib/utils'
import AccountLayout from './AccountLayout'
import { getAccountDocs, DOC_GROUPS, type DocEntry } from './docs-content'
import { requestJson } from '@/app/api-client'
import { useShellStore } from '@/store/useShellStore'
import { formatAppReleaseTime } from '../../../shared/app-release-periods'
import { releaseActivationKey, type PublicAppReleaseActivation, type PublicAppReleaseChangelog } from '../../../shared/contracts/app-release'

type PageSection = DocEntry['sections'][number] & { release?: PublicAppReleaseActivation; earlyUpdates?: true }
type PageDoc = Omit<DocEntry, 'sections'> & { sections: PageSection[] }

function PageContents({ docKey, sidebar, children }: { docKey: string; sidebar?: boolean; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false)
  const collapsible = docKey === 'changelog'
  return (
    <nav aria-label="本页目录" className={sidebar ? 'sticky top-20 py-1 text-xs' : 'help-sections'}>
      {collapsible ? (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(open => !open)}
          className="flex min-h-11 w-full items-center justify-between gap-2 font-semibold">
          本页目录
          <ChevronDown aria-hidden="true" className={cn('h-4 w-4 motion-safe:transition-transform', expanded && 'rotate-180')} />
        </button>
      ) : <p className="font-medium">本页目录</p>}
      {(!collapsible || expanded) && children}
    </nav>
  )
}

function changelogSection(release: PublicAppReleaseActivation): PageSection {
  const test = release.action === 'assign_test'
  const heading = test ? `${release.label} · 测试版`
    : release.action === 'rollback' ? `${release.label} · 恢复稳定版` : release.label
  return { id: releaseActivationKey(release), heading, release }
}

const releaseNoteGroups = [['features', '新增功能'], ['fixes', '修复'], ['changes', '改进']] as const

function ReleaseDetails({ release }: { release: PublicAppReleaseActivation }) {
  return <>
    <p className="mt-2 text-xs text-[var(--text-tertiary)]">
      <time dateTime={release.releasedAt}>{formatAppReleaseTime(release.releasedAt)}</time> 北京时间 · {release.action === 'assign_test' ? '测试版' : '稳定版'}修订 {release.revision}
    </p>
    {releaseNoteGroups.map(([kind, label]) => release.notes[kind].length ? <div key={kind} className="mt-4 text-sm">
      <h3 className="font-medium">{label}</h3>
      <ul className="mt-2 list-disc space-y-2 pl-5 text-[var(--text-secondary)]">
        {release.notes[kind].map((note, index) => <li key={index}>{note}</li>)}
      </ul>
    </div> : null)}
  </>
}

export default function AccountDocsPage() {
  const content = usePublicSiteContent()
  const policy = useQuery({ queryKey: ['credits', 'public-policy'], queryFn: fetchPublicCreditPolicy, staleTime: 20_000, refetchInterval: 60_000 })
  const docs = useMemo(() => getAccountDocs(policy.data?.publicBetaEnabled, content.data?.help, policy.data?.formalMembershipEnabled), [policy.data?.formalMembershipEnabled, policy.data?.publicBetaEnabled, content.data?.help])
  const [searchParams, setSearchParams] = useSearchParams()
  const navigation = useNavigationType()
  const { hash, key: locationKey } = useLocation()
  const [keyword, setKeyword] = useState('')
  const requested = docs.find((doc) => doc.key === searchParams.get('doc'))
  const sessionUserId = useShellStore(state => state.sessionUser?.id ?? null)
  const changelog = useQuery({
    queryKey: ['app-release', 'changelog', sessionUserId, document.documentElement.dataset.appRelease],
    queryFn: ({ signal }) => requestJson<PublicAppReleaseChangelog>('/api/app-releases/changelog', { signal }),
    enabled: requested?.key === 'changelog',
    staleTime: 0,
    refetchInterval: 60_000,
    refetchOnWindowFocus: 'always',
  })
  const currentTest = changelog.isSuccess ? changelog.data.test : null
  const stable = changelog.data?.stable
  const requestedDoc: PageDoc | undefined = requested?.key === 'changelog' ? {
    ...requested,
    sections: [
      ...(currentTest ? [changelogSection(currentTest)] : []),
      ...(stable ?? []).map(changelogSection),
      ...requested.sections.map((section, index): PageSection => index ? section : { ...section, earlyUpdates: true }),
    ],
  } : requested
  const activeDoc: PageDoc = requestedDoc ?? docs[0]
  const changelogNotice = requestedDoc?.key === 'changelog' && (changelog.isPending
    ? <p className="mt-3 text-sm text-[var(--text-secondary)]" role="status">正在读取发布记录…</p>
    : changelog.isError ? <p className="mt-3 text-sm text-[var(--text-secondary)]" role="status">
        暂时无法同步发布记录。 <button type="button" className="underline" onClick={() => void changelog.refetch()}>重试</button>
      </p>
      : !stable?.length && !currentTest ? <p className="mt-3 text-sm text-[var(--text-secondary)]" role="status">暂无已登记的发布记录。</p> : null)
  const activeSectionId = activeDoc.sections.find(section => hash === `#doc-${section.id}`)?.id

  useEffect(() => {
    if (!activeSectionId) return
    const heading = document.getElementById(`doc-${activeSectionId}`)
    heading?.scrollIntoView?.({ block: 'start', behavior: navigation === 'PUSH' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' })
    if (heading?.tabIndex === -1 && heading.hasAttribute('tabindex')) heading.focus({ preventScroll: true })
  }, [activeDoc.key, activeSectionId, locationKey, navigation])

  const filteredDocs = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return docs
    return docs.filter(
      (doc) =>
        doc.title.toLowerCase().includes(kw) ||
        doc.summary.toLowerCase().includes(kw) ||
        doc.sections.some((section) => section.heading.toLowerCase().includes(kw)),
    )
  }, [keyword, docs])

  function selectDoc(key: string) {
    setSearchParams({ doc: key })
  }

  function jumpTo(sectionId: string) {
    document.getElementById(`doc-${sectionId}`)?.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' })
  }

  if (!isNativeApp() && !isWindowsDesktopApp()) {
    return <AccountLayout withSidebar={false}>
      <WebDocs docs={docs} active={requestedDoc} sectionId={activeSectionId} selectDoc={selectDoc} loadingPolicy={policy.isLoading} changelogNotice={changelogNotice} />
    </AccountLayout>
  }

  return (
    <AccountLayout withSidebar={false}>
      <div className="flex items-stretch">
        <aside className="hidden w-[248px] shrink-0 border-r border-[#e8e8e5] md:block dark:border-[var(--border-subtle)]">
          <div className="sticky top-14 max-h-[calc(100vh-3.5rem)] overflow-y-auto px-4 py-7 [scrollbar-gutter:stable]">
            <label className="flex h-9 items-center gap-2 rounded-[10px] border border-[#e4e4e1] bg-white px-3 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-default)]">
              <Search className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" />
              <input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜索文档"
                className="min-w-0 flex-1 bg-transparent text-xs outline-none"
              />
            </label>
            <nav className="mt-6 space-y-6">
              {DOC_GROUPS.map((group) => {
                const docs = filteredDocs.filter((doc) => doc.group === group)
                if (docs.length === 0) return null
                return (
                  <div key={group}>
                    <p className="px-3 text-xs text-[var(--text-tertiary)]">{group}</p>
                    <div className="mt-2 space-y-0.5">
                      {docs.map((doc) => (
                        <button
                          key={doc.key}
                          type="button"
                          onClick={() => selectDoc(doc.key)}
                          className={cn(
                            'block w-full rounded-[9px] px-3 py-2 text-left text-sm transition-colors',
                            doc.key === activeDoc.key
                              ? 'bg-[var(--surface-muted)] font-medium text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          {doc.title}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
              {filteredDocs.length === 0 ? <p className="px-3 text-xs text-[var(--text-tertiary)]">没有匹配的文档。</p> : null}
            </nav>
          </div>
        </aside>
        <article className="min-w-0 flex-1 px-5 py-9 sm:px-8 lg:px-12 lg:py-11">
          <div className="mx-auto grid max-w-[1020px] grid-cols-1 xl:grid-cols-[minmax(0,1fr)_176px] xl:gap-x-10">
            <div className="min-w-0">
              <ChoiceMenu label="选择文档" value={activeDoc.key} onChange={selectDoc}
                options={docs.map(doc => ({ value: doc.key, label: doc.group + ' · ' + doc.title }))}
                className="w-full [&>button]:w-full md:hidden" />
              <p className="mt-4 text-xs font-medium text-[var(--text-secondary)] md:mt-0">{activeDoc.group}</p>
              <h1 className="mt-2 text-3xl font-semibold tracking-[-.03em]">{activeDoc.title}</h1>
              <p className="mt-3 text-sm leading-6 text-[var(--text-secondary)]">{activeDoc.summary}</p>
              {changelogNotice}
              {activeDoc.sections.length === 0 && <p role="status" className="mt-3 text-sm text-[var(--text-secondary)]">
                {policy.isLoading ? '正在读取当前套餐政策…' : '暂时无法读取当前套餐政策。'}
              </p>}
            </div>
            <div className={cn('xl:col-start-2 xl:row-start-1 xl:row-span-2',
              activeDoc.key === 'changelog' ? 'mt-5 border-y border-[var(--border-subtle)] xl:mt-0 xl:border-0' : 'hidden xl:block')}>
              <PageContents key={activeDoc.key} docKey={activeDoc.key} sidebar>
                <ul className="mt-3 space-y-2.5 border-l border-[#e4e4e1] dark:border-[var(--border-subtle)]">
                  {activeDoc.sections.map((section) => (
                    <li key={section.id}>
                      <button
                        type="button"
                        onClick={() => jumpTo(section.id)}
                        className="-ml-px block border-l border-transparent pl-3 text-left text-xs leading-5 text-[var(--text-tertiary)] transition-colors hover:border-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                      >
                        {section.heading}
                      </button>
                    </li>
                  ))}
                </ul>
              </PageContents>
            </div>
            <div className="min-w-0">
              {activeDoc.sections.map((section) => (
                <section key={section.id} className="mt-10">
                  {section.earlyUpdates && <p className="mb-2 text-xs font-medium text-[var(--text-tertiary)]">早期更新</p>}
                  <h2 id={`doc-${section.id}`} tabIndex={-1} className="scroll-mt-20 text-xl font-semibold tracking-[-.02em]">{section.heading}</h2>
                  {section.release && <ReleaseDetails release={section.release} />}
                  {section.paragraphs?.map((paragraph) => (
                    <p key={paragraph.slice(0, 24)} className="mt-3 text-sm leading-7 text-[var(--text-secondary)]">{paragraph}</p>
                  ))}
                  {section.bullets ? (
                    <ul className="mt-3 space-y-2.5">
                      {section.bullets.map((bullet) => (
                        <li key={bullet.slice(0, 24)} className="flex items-start gap-2.5 text-sm leading-6 text-[var(--text-secondary)]">
                          <span className="mt-2.5 h-1 w-1 shrink-0 rounded-full bg-[var(--text-tertiary)]" />
                          {bullet}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              ))}
            </div>
          </div>
        </article>
      </div>
    </AccountLayout>
  )
}


const entryLinks: Partial<Record<string, { to: string; label: string }>> = {
  'what-is': { to: '/studio', label: '进入创作中心' },
  'quick-start': { to: '/studio', label: '进入创作中心' },
  reader: { to: '/discover', label: '去发现作品' },
  community: { to: '/community', label: '打开社区' },
  discover: { to: '/search', label: '搜索作品' },
  credits: { to: '/account/usage', label: '查看用量明细' },
  plan: { to: '/account/plan', label: '查看当前套餐' },
  settings: { to: '/settings', label: '打开设置' },
  privacy: { to: '/settings', label: '打开设置' },
  faq: { to: '/settings', label: '打开设置' },
  changelog: { to: '/version', label: '查看当前版本' },
}

function docHref(key: string, section?: string) {
  return `/account/docs?doc=${encodeURIComponent(key)}${section ? '#doc-' + section : ''}`
}

const featuredGuides = [
  { key: 'quick-start', section: 'first-novel', image: 'writing' },
  { key: 'reader', section: 'tts', image: 'reading' },
  { key: 'faq', section: 'security', image: 'privacy' },
]

function WebDocs({ docs, active, sectionId, selectDoc, loadingPolicy, changelogNotice }: {
  docs: DocEntry[]; active?: PageDoc; sectionId?: string; selectDoc: (key: string) => void; loadingPolicy: boolean
  changelogNotice?: ReactNode
}) {
  const pageTop = useRef<HTMLDivElement>(null)
  const position = [active?.key, sectionId].join('/')
  const previousPosition = useRef(position)
  useEffect(() => {
    if (previousPosition.current !== position && !sectionId) pageTop.current?.scrollIntoView?.({ block: 'start' })
    previousPosition.current = position
  }, [position, sectionId])
  const entry = active && entryLinks[active.key]
  return <div className="account-help" ref={pageTop}>
    {active ? <>
      <nav className="help-reading-nav" aria-label="指南导航">
        <WebPageLink to="/account/docs"><ArrowLeft size={16} aria-hidden="true" />返回使用指南</WebPageLink>
        <ChoiceMenu label="选择文档" value={active.key} onChange={selectDoc}
          options={DOC_GROUPS.flatMap(group => docs.filter(doc => doc.group === group))
            .map(doc => ({ value: doc.key, label: doc.title }))}
          className="help-document-choice" />
      </nav>
      <div className="help-reader">
        <article key={active.key} className="help-article">
          <header><p className="help-group">{active.group}</p><h1>{active.title}</h1><p className="help-summary">{active.summary}</p></header>
          {changelogNotice}
          {active.sections.length ? <PageContents docKey={active.key}>
            {active.sections.map(section => <Link key={section.id} to={docHref(active.key, section.id)}
              aria-current={sectionId === section.id ? 'location' : undefined}>{section.heading}</Link>)}
          </PageContents> : <p role="status">{loadingPolicy ? '正在读取当前套餐政策…' : '暂时无法读取当前套餐政策。'}</p>}
          {active.sections.map(section => <section key={section.id}>
            {section.earlyUpdates && <p className="mb-2 text-xs font-medium text-[var(--text-tertiary)]">早期更新</p>}
            <h2 id={`doc-${section.id}`} tabIndex={-1}>{section.heading}</h2>
            {section.release && <ReleaseDetails release={section.release} />}
            {section.paragraphs?.map((p, i) => <p key={i}>{p}</p>)}
            {section.bullets?.length ? <ul>{section.bullets.map((item, i) => <li key={i}>{item}</li>)}</ul> : null}
          </section>)}
          {entry && <footer><WebPageLink to={entry.to}>{entry.label}<ArrowUpRight size={16} aria-hidden="true" /></WebPageLink></footer>}
        </article>
      </div>
    </> : <GuideIndex docs={docs} />}
  </div>
}

function GuideIndex({ docs }: { docs: DocEntry[] }) {
  const [params, setParams] = useSearchParams()
  const search = params.get('q') ?? ''
  const topic = DOC_GROUPS.find(group => group === params.get('topic')) ?? ''
  const query = search.trim().toLowerCase()
  function filter(key: 'q' | 'topic', value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true, preventScrollReset: true })
  }
  const results = docs.filter(doc => !topic || doc.group === topic).flatMap(doc => {
    const section = query ? doc.sections.find(item => [item.heading, ...(item.paragraphs ?? []), ...(item.bullets ?? [])]
      .some(text => text.toLowerCase().includes(query))) : undefined
    return !query || section || (doc.title + doc.summary).toLowerCase().includes(query) ? [{ doc, section }] : []
  })
  return <>
    <header className="help-hero">
      <h1>使用指南</h1>
      <label className="help-search"><Search size={20} aria-hidden="true" />
        <input type="search" aria-label="搜索帮助文档" placeholder="搜索创作、阅读与账号问题" value={search}
          onChange={event => filter('q', event.target.value)} onKeyDown={event => { if (event.key === 'Escape') filter('q', '') }} />
      </label>
    </header>
    {!query && <section className="help-featured" aria-label="常用指南">
      {featuredGuides.map(({ key, section, image }) => {
        const doc = docs.find(item => item.key === key)
        if (!doc) return null
        const target = doc.sections.find(item => item.id === section)
        return <WebPageLink key={key} to={docHref(key, target?.id)}>
          <div className={`help-illustration help-illustration-${image}`}><img src={`/chevoink-agent-${image}.webp`} alt="" /></div>
          <span className="help-feature-label">{doc.group}</span>
          <strong>{target?.heading ?? doc.title}<ArrowUpRight size={19} aria-hidden="true" /></strong>
        </WebPageLink>
      })}
    </section>}
    <section className="help-catalog" aria-label={query ? '文档搜索结果' : '文档目录'}>
      <h2>{query ? '搜索结果' : '全部指南'}</h2>
      <div className="help-topics" role="group" aria-label="按主题筛选">
        {['', ...DOC_GROUPS].map(group => <button key={group} type="button" aria-pressed={topic === group}
          onClick={() => filter('topic', group)}>{group || '全部'}</button>)}
      </div>
      {query && <p role="status">{results.length ? `找到 ${results.length} 篇相关文档` : '没有找到匹配的文档，试试更短的关键词。'}</p>}
      <div key={topic} className="help-guide-list">{results.map(({doc, section}) =>
        <WebPageLink key={doc.key} to={docHref(doc.key, section?.id)}>
          <span><small>{doc.group}</small><strong>{doc.title}{section && ` · ${section.heading}`}</strong>
            <span className="help-description">{doc.summary}</span></span><ArrowRight size={17} aria-hidden="true" />
        </WebPageLink>)}</div>
    </section>
  </>
}
