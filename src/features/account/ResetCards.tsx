import { useEffect, useId, useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Gem, Plus, X } from 'lucide-react'
import { requestJson } from '@/app/api-client'
import Modal from '@/components/ui/Modal'
import { useStudioPresence } from '@/features/studio/components/use-studio-presence'
import type {
  CreditAccountSummary,
  CreditResetCardHistory as History,
  CreditResetCardUse,
} from '../../../shared/contracts/credits'
import AccountDestinationLink from './AccountDestinationLink'
import { formatCreditAmount } from './credit-format'
import { membershipQuota } from './membership-usage'
import './reset-cards.css'

type Inventory = NonNullable<CreditAccountSummary['resetCards']>
const endpoint = '/api/credits/reset-cards'
const summaryKey = ['credits', 'summary']
const eventName = 'chevoink:open-reset-card'
const date = (s: string) =>
  new Date(s).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
const message = (e: unknown) => (e instanceof Error ? e.message : '暂时无法连接，请稍后重试。')

export function ResetCardButton({ wide = false, cardId }: { wide?: boolean; cardId?: string }) {
  return (
    <button
      type="button"
      className={'reset-white' + (wide ? ' reset-wide' : '')}
      onClick={() => window.dispatchEvent(new CustomEvent(eventName, { detail: cardId }))}
    >
      使用重置卡
    </button>
  )
}

function CardHistory() {
  const history = useInfiniteQuery({
    queryKey: ['credits', 'card-history'],
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      requestJson<History>(endpoint + '/history' + (pageParam ? '?cursor=' + encodeURIComponent(pageParam) : ''), {
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor,
  })
  const items = history.data?.pages.flatMap((page) => page.items)
  return (
    <>
      {history.isPending && <p>正在读取记录…</p>}
      {history.isError && (
        <button type="button" onClick={() => void history.refetch()}>
          读取失败，点击重试
        </button>
      )}
      {items?.length === 0 && <p>暂无记录</p>}
      {items?.map((card) => (
        <div className="reset-row" key={card.cardId}>
          <div>
            <strong>
              {card.usedAt ? '已使用重置卡' : card.status === 'expired' ? '重置卡已过期' : '已获得重置卡'}
            </strong>
            <small>{date(card.grantedAt)} 获得</small>
          </div>
          <span>
            {date(card.usedAt || card.expiresAt)} {card.usedAt ? '使用' : '到期'}
          </span>
        </div>
      ))}
      {history.hasNextPage && (
        <button type="button" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
          查看更多
        </button>
      )}
    </>
  )
}

export function ResetCardSection({ cards }: { cards: Inventory }) {
  const client = useQueryClient()
  const [history, setHistory] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function toggle() {
    setSaving(true)
    setError('')
    try {
      const resetCards = await requestJson<Inventory>(endpoint + '/preference', {
        method: 'PATCH',
        body: JSON.stringify({ agentEnabled: !cards.agentEnabled }),
      })
      await client.cancelQueries({ queryKey: summaryKey })
      client.setQueryData<CreditAccountSummary>(summaryKey, (old) => old && { ...old, resetCards })
    } catch (e) {
      setError(message(e))
    } finally {
      setSaving(false)
      void client.invalidateQueries({ queryKey: summaryKey })
    }
  }
  return (
    <section aria-label="重置卡" className="membership-usage-section reset-section">
      <div className="reset-permission">
        <div>
          <strong>允许墨域写作助手使用重置卡</strong>
          <p>
            仅当套餐额度剩余低于
            10%，且你明确要求使用或设置了用卡的定时任务时，墨域写作助手才会使用。不会自行用卡。你可以说「使用一张重置卡」。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="允许墨域写作助手使用重置卡"
          className="reset-switch"
          aria-checked={cards.agentEnabled}
          disabled={saving}
          onClick={() => void toggle()}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      <h2>使用重置卡</h2>
      <p>每次使用 1 张，恢复当前套餐的全部额度，并从使用时重新计算周期。</p>
      <div className="reset-tabs">
        <button type="button" aria-pressed={!history} onClick={() => setHistory(false)}>
          可用 {cards.availableCount}
        </button>
        <button type="button" aria-pressed={history} onClick={() => setHistory(true)}>
          历史记录
        </button>
      </div>
      {history ? (
        <CardHistory />
      ) : cards.availableCount ? (
        cards.availableCards.map((card) => (
          <div className="reset-row" key={card.id}>
            <div>
              <strong>额度重置卡</strong>
              <small>{date(card.expiresAt)} 到期</small>
            </div>
            <ResetCardButton cardId={card.id} />
          </div>
        ))
      ) : (
        <p>暂无可用重置卡</p>
      )}
    </section>
  )
}

function RefillMeter({ start, done, label }: { start: number; done: boolean; label: string }) {
  const [value, setValue] = useState(start)
  useEffect(() => {
    if (!done) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setValue(100)
      return
    }
    const begin = performance.now()
    let frame = requestAnimationFrame(function tick(time) {
      const t = Math.min(1, Math.max(0, (time - begin) / 1150))
      setValue(100 - (100 - start) * (1 - t) ** 3)
      if (t < 1) frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [done, start])
  return (
    <div
      className="reset-meter"
      role="meter"
      aria-label={label + '剩余'}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(value)}
    >
      <div className="reset-track">
        <div style={{ transform: 'scaleX(' + value / 100 + ')' }} />
      </div>
      <div className="reset-meter-label">
        <span aria-hidden="true">
          剩余{' '}
          {[100, 10, 1].map((place) => {
            const digit = Math.floor(value / place) % 10
            const offset = Math.max(0, (value % place) - place + 1)
            return value < place - 1 && place > 1 ? null : (
              <span key={place} className="reset-digit">
                <span style={{ transform: 'translateY(-' + offset + 'em)' }}>
                  {value < place && place > 1 ? ' ' : digit}
                  <br />
                  {(digit + 1) % 10}
                </span>
              </span>
            )
          })}
          %
        </span>
      </div>
    </div>
  )
}

type AvailableCard = Inventory['availableCards'][number]
type CardAttempt = { cardId: string; requestKey: string }

function ResetDialog({
  open,
  account,
  selectedCardId,
  close,
}: {
  open: boolean
  account: CreditAccountSummary
  selectedCardId?: string
  close: () => void
}) {
  const listId = useId()
  const client = useQueryClient()
  const quota = membershipQuota(account)
  const extra =
    account.formalMembership?.extraRemaining ?? account.formalMembership?.bonusRemaining ?? account.bonusRemaining
  const [expanded, setExpanded] = useState(false)
  const [attempt, setAttempt] = useState<CardAttempt>()
  const [used, setUsed] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [reset, setReset] = useState('')
  const [error, setError] = useState('')
  const cards = (account.resetCards?.availableCards ?? []).filter((card) => !used.includes(card.id))


  async function confirm(current: CardAttempt) {
    setBusy(true)
    setError('')
    try {
      const receipt = await requestJson<CreditResetCardUse>(endpoint + '/use', {
        method: 'POST',
        body: JSON.stringify({ requestKey: current.requestKey, expectedCardId: current.cardId }),
      })
      setReset(receipt.resetsAt)
      setUsed((previous) => [...previous, current.cardId])
      setAttempt(undefined)
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
      void client.invalidateQueries({ queryKey: ['credits'] })
    }
  }

  function choose(card: AvailableCard, detail: number) {
    if (busy) return
    if (attempt?.cardId === card.id) {
      if (detail < 2) void confirm(attempt)
    } else {
      setError('')
      setAttempt({ cardId: card.id, requestKey: crypto.randomUUID() })
    }
  }

  const resetLabel = reset
    ? '将于 ' + date(reset) + ' 重置'
    : quota.resetLabel
      ? '将于 ' + quota.resetLabel + ' 重置'
      : quota.startsOnUse
        ? '首次用量产生后起算'
        : undefined

  return (
    <Modal
      open={open}
      className="reset-dialog studio-popover-glass"
      aria-labelledby="reset-heading"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
    >
      <header className="reset-dialog-header">
        <h2 id="reset-heading">使用重置卡</h2>
        <button type="button" className="reset-close" aria-label="关闭" autoFocus disabled={busy} onClick={close}>
          <X size={16} aria-hidden />
        </button>
      </header>
      <div className="reset-overview">
        <div className="reset-overview-row">
          <div>
            <strong>{quota.label}</strong>
            {resetLabel && <small>{resetLabel}</small>}
          </div>
          {quota.percent !== null && <RefillMeter start={quota.percent} done={!!reset} label={quota.label} />}
        </div>
        <div className="reset-overview-row">
          <strong>额度</strong>
          <span>{formatCreditAmount(extra ?? 0)} Credits</span>
        </div>
      </div>
      <section className="reset-inventory" aria-label="重置卡">
        <button
          type="button"
          className="reset-inventory-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          disabled={busy}
          onClick={() => setExpanded((value) => !value)}
        >
          <strong>使用重置卡</strong>
          <span className="reset-count">可用 {cards.length} 张</span>
          <ChevronDown size={15} aria-hidden />
        </button>
        <div id={listId} className="reset-disclosure" aria-hidden={!expanded}>
          <div className="reset-disclosure-content">
            {cards.map((card) => {
              const armed = attempt?.cardId === card.id
              return (
                <div className="reset-ticket" key={card.id} data-selected={selectedCardId === card.id || undefined}>
                  <div>
                    <strong>额度重置卡</strong>
                    <small>将于 {date(card.expiresAt)} 到期</small>
                  </div>
                  <button
                    type="button"
                    tabIndex={expanded ? undefined : -1}
                    disabled={busy || !expanded}
                    onKeyDown={(event) => {
                      if (event.repeat) event.preventDefault()
                    }}
                    onClick={(event) => choose(card, event.detail)}
                  >
                    <span className="reset-label" key={armed ? 'confirm' : 'use'}>
                      {armed ? (busy ? '重置中…' : '确认重置') : '使用重置卡'}
                    </span>
                  </button>
                </div>
              )
            })}
            {cards.length === 0 && <p className="reset-empty">暂无可用重置卡</p>}
          </div>
        </div>
      </section>
      {error && (
        <p className="reset-feedback" role="alert">
          {error}
        </p>
      )}
      <div className="reset-more-label">获取更多额度</div>
      <div className="reset-more-actions" data-single={quota.addCredits || undefined}>
        {!quota.addCredits && (
          <AccountDestinationLink href="/plan" onClick={close}>
            <Gem size={20} aria-hidden />
            升级套餐
          </AccountDestinationLink>
        )}
        <AccountDestinationLink href="/packs" onClick={close}>
          <Plus size={21} aria-hidden />
          {quota.addCredits ? '添加额度' : '购买额度'}
        </AccountDestinationLink>
      </div>
    </Modal>
  )
}

export function ResetCardHost() {
  const client = useQueryClient()
  const [opening, setOpening] = useState<{ account: CreditAccountSummary; selectedCardId?: string }>()
  useEffect(() => {
    const open = (event: Event) => {
      const account = client.getQueryData<CreditAccountSummary>(summaryKey)
      if (!account?.resetCards?.availableCount) return
      setOpening({ account, selectedCardId: (event as CustomEvent<string | undefined>).detail })
    }
    window.addEventListener(eventName, open)
    return () => window.removeEventListener(eventName, open)
  }, [client])
  const { rendered: shown } = useStudioPresence(opening ?? null)
  return shown ? <ResetDialog open={Boolean(opening)} {...shown} close={() => setOpening(undefined)} /> : null
}
