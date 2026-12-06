import { useEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { RotateCcw, Check } from 'lucide-react'
import { requestJson } from '@/app/api-client'
import type {
  CreditAccountSummary,
  CreditResetCardHistory as History,
  CreditResetCardUse,
} from '../../../shared/contracts/credits'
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
          <strong>允许小墨使用重置卡</strong>
          <p>
            仅当套餐额度剩余低于
            10%，且你明确要求使用或设置了用卡的定时任务时，小墨才会使用。不会自行用卡。你可以说「使用一张重置卡」。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="允许小墨使用重置卡"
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
      role="meter"
      aria-label={label + '剩余'}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(value)}
    >
      <div className="reset-meter-label">
        {label}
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
      <div className="reset-track">
        <div style={{ transform: 'scaleX(' + value / 100 + ')' }} />
      </div>
    </div>
  )
}

function ResetDialog({ account, card, close }: { account: CreditAccountSummary; card: Inventory["availableCards"][number]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const client = useQueryClient()
  const quota = membershipQuota(account)
  const [key] = useState(() => crypto.randomUUID())
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reset, setReset] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  async function confirm() {
    setBusy(true)
    setError('')
    try {
      const receipt = await requestJson<CreditResetCardUse>(endpoint + '/use', {
        method: 'POST',
        body: JSON.stringify({ requestKey: key, expectedCardId: card.id }),
      })
      setReset(receipt.resetsAt)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
      void client.invalidateQueries({ queryKey: ['credits'] })
    }
  }
  return (
    <dialog
      ref={dialog}
      className="reset-dialog studio-popover-glass"
      aria-labelledby="reset-heading"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <h2 id="reset-heading">{reset ? '套餐额度已重置' : '是否使用 1 张重置卡重置当前额度？'}</h2>
      <p role="status">
        {reset
          ? '下次重置时间为 ' + date(reset) + '。'
          : quota.percent === 100
            ? '当前额度已满。继续会消耗 1 张卡，重新计算周期，额度不会叠加。'
            : '用量周期将从现在重新计算，奖励与已购额度不变。'}
      </p>
      <div className="reset-ticket">
        <RotateCcw size={21} aria-hidden="true" />
        <div>
          <strong>额度重置卡</strong>
          <small>{date(card.expiresAt) + ' 到期'}</small>
        </div>
        <button
          type="button"
          disabled={busy || !!reset}
          onKeyDown={(event) => {
            if (event.repeat) event.preventDefault()
          }}
          onClick={(event) => {
            if (!armed) setArmed(true)
            else if (event.detail < 2) void confirm()
          }}
        >
          <span aria-live="polite">
            <span className="reset-label" key={reset ? 'done' : busy ? 'busy' : armed ? 'confirm' : 'use'}>
              {reset && <Check size={15} aria-hidden="true" />}
              {reset ? '已重置' : busy ? '重置中…' : armed ? '确认重置' : '使用重置卡'}
            </span>
          </span>
        </button>
      </div>
      <RefillMeter start={quota.percent ?? 0} done={!!reset} label={quota.planLabel + ' · ' + quota.label} />
      {error && <p role="alert">{error}</p>}
      <button autoFocus type="button" disabled={busy} className="reset-white" onClick={close}>
        取消
      </button>
    </dialog>
  )
}

export function ResetCardHost() {
  const client = useQueryClient()
  const [account, setAccount] = useState<{account: CreditAccountSummary; card: Inventory["availableCards"][number]}>()
  useEffect(() => {
    const open = (event: Event) => {
      const current = client.getQueryData<CreditAccountSummary>(summaryKey)
      const cardId = (event as CustomEvent<string | undefined>).detail
      const cards = current?.resetCards?.availableCards
      const card = cardId ? cards?.find(item => item.id === cardId) : cards?.[0]
      if (current && card) setAccount({ account: current, card })
    }
    window.addEventListener(eventName, open)
    return () => window.removeEventListener(eventName, open)
  }, [client])
  return account ? <ResetDialog {...account} close={() => setAccount(undefined)} /> : null
}
