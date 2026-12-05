import OfferLink from './OfferLink'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  BookOpen,
  Feather,
  FilePenLine,
  MessagesSquare,
  CalendarDays,
  ChevronLeft,
  ChevronDown,
  Layers,
  LockKeyhole,
  Plus,
  Sparkle,
  Cloud,
  Gauge,
  Check,
  ExternalLink,
  X,
} from 'lucide-react'
import { useShellStore } from '@/store/useShellStore'
import { isPlan, packOrder, packs, plans, type PlanId, type PackId } from '../../../shared/membership'
import AccountLayout from './AccountLayout'
import { fetchCreditSummary } from './credits-api'
import { planOptions } from './plan-options'
import CommerceSkeleton from './CommerceSkeleton'
import AccountExternalLink from './AccountExternalLink'
import { usePurchase } from './purchase-orders'
import OrderBill from './OrderBill'
import { BillDialog, SupportButton } from './BillComponents'
import { PaymentLoading } from './PaymentLoading'
import { isWechatTestProduct, wechatJsapiTestProduct, wechatTestProducts } from '../../../shared/contracts/order'
import wechatPay from './payment-assets/wechat-pay.svg'
import alipay from './payment-assets/alipay.svg'
import './commerce.css'

function Benefits({ id }: { id: PlanId | PackId }) {
  const free = id === 'free'
  const plus = id === 'plus'
  const ratio = { pro69: 3, pro149: 6, pro299: 12, ultra: 20 }
  const project = {
    pro69: '长篇连载与多轮章节修订',
    pro149: '并行推进多部连载作品',
    pro299: '密集创作与整卷打磨',
    ultra: '最高用量，适合多项目持续创作',
  }
  const lines = !isPlan(id)
    ? ['一次购买，不自动续费', '适用于所有套餐', '独立于套餐周期使用']
    : free
      ? [
          '每月重置基础额度',
          '与小墨讨论灵感与情节',
          '规划大纲、撰写与修订章节',
          '管理作品、角色与世界观',
          '阅读、发布与社区交流',
          '支持自定义模型',
        ]
      : plus
        ? [
            '约 5 倍 Free 用量¹',
            '每周重置额度',
            '支持更频繁的章节更新',
            '适合反复润色与续写',
            '包含 Free 的全部功能',
          ]
        : [
            ratio[id] + ' 倍 Plus 用量',
            '每周重置额度',
            '支持 Agent 云端运行（即将开放）',
            project[id],
            id === 'ultra' ? '包含 Pro 的全部功能' : '包含 Plus 的全部功能',
          ]
  const icons = !isPlan(id)
    ? [CalendarDays, Check, Layers]
    : free
      ? [CalendarDays, MessagesSquare, FilePenLine, Layers, BookOpen, Feather]
      : plus
        ? [Gauge, CalendarDays, FilePenLine, Feather, Check]
        : [Gauge, CalendarDays, Cloud, Layers, Check]
  return (
    <ul>
      {lines.map((line, i) => {
        const Icon = icons[i]
        return (
          <li key={line}>
            <Icon aria-hidden size={18} />
            {line}
          </li>
        )
      })}
      {plus && <li className="offer-basis">¹ 按 Plus 连续使用四周与 Free 一个月比较。</li>}
      {id === 'pro69' || id === 'pro149' ? <li className="offer-basis">用量倍数按周比较，取近似整数。</li> : null}
    </ul>
  )
}

function PlanCard({
  ids,
  current,
  next,
  focus,
  origin,
}: {
  ids: PlanId[]
  current: PlanId
  next?: PlanId
  focus: string | null
  origin: string
}) {
  const [choice, setChoice] = useState<PlanId>()
  const defaultTier = next && ids.includes(next) ? next : ids.includes(current) ? current : ids[0]
  const id = choice && ids.includes(choice) ? choice : (ids.find(tier => tier === focus) ?? defaultTier)
  const element = useRef<HTMLElement>(null)
  const previousTier = useRef(id)
  useLayoutEffect(() => {
    const changed = previousTier.current !== id
    previousTier.current = id
    if (!changed || !element.current || !allowOfferMotion()) return
    const animations = Array.from(element.current.children)
      .filter(child => !child.classList.contains('offer-top'))
      .map(child => child.animate(
        [{ opacity: 0.5, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
        { duration: 210, easing: 'ease-out' },
      ))
    return () => animations.forEach(animation => animation.cancel())
  }, [id])
  useEffect(() => {
    if (focus === id && !choice) element.current?.scrollIntoView?.({ block: 'nearest' })
  }, [id, focus, choice])
  const plan = plans[id]
  const recommended = id === next
  const downgrading = current && plan.price < plans[current].price
  return (
    <article
      ref={element}
      className={'offer' + (recommended ? ' recommended' : '')}
      data-product={id}
      aria-label={recommended ? '推荐 · ' + plan.name : plan.name}
    >
      <div className="offer-top">
        <strong>{ids.length > 1 ? 'Pro' : plan.name}</strong>
        {ids.length > 1 && (
          <div role="group" aria-label="Pro 月费" className="pro-options" data-tier={id}>
            {[...ids]
              .sort((a, b) => plans[a].price - plans[b].price)
              .map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-label={plans[t].name}
                  aria-pressed={id === t}
                  data-recommended={t === next || undefined}
                  aria-description={t === current ? '当前档位，选择后可续费' : t === next ? '推荐升级' : undefined}
                  title={t === next ? '推荐升级' : t === current ? '当前档位' : undefined}
                  onClick={() => setChoice(t)}
                >
                  {plans[t].price}
                </button>
              ))}
          </div>
        )}
      </div>
      <h2>{plan.title}</h2>
      <p>{plan.description}</p>
      {current === id && id !== 'free' ? (
        <OfferLink product={plan.name} className="offer-action" to={'/checkout?product=' + id} state={{ origin }}>
          续费当前套餐
        </OfferLink>
      ) : current === id ? (
        <button className="offer-action" disabled>
          你当前的套餐
        </button>
      ) : id === 'free' ? (
        <button className="offer-action" disabled>订阅到期后可用</button>
      ) : (
        <OfferLink product={` ${plan.name} 套餐`} className="offer-action" to={'/checkout?product=' + id} state={{ origin }}>
          {recommended && <Sparkle size={15} fill="currentColor" strokeWidth={1} aria-hidden />}获取 {plan.name}
        </OfferLink>
      )}
      <div className="offer-price">
        ¥<b>{plan.price}</b> / 月
      </div>
      <Benefits id={id} />
      <small>
        {downgrading
          ? '降低档位将在下个订阅周期生效。'
          : id === 'free'
            ? '无需绑定付款方式。'
            : '按月订阅，每周额度不结转。'}
      </small>
    </article>
  )
}

function allowOfferMotion() {
  return typeof Element.prototype.animate === 'function' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function Offers({ account }: { account: boolean }) {
  const [query] = useSearchParams()
  const focus = query.get('select')
  const [more, setExpanded] = useState(false)
  const grid = useRef<HTMLDivElement>(null)
  const before = useRef<Map<Element, DOMRect> | undefined>(undefined)
  const toggle = () => {
    if (grid.current && allowOfferMotion()) {
      before.current = new Map(Array.from(grid.current.children, card => [card, card.getBoundingClientRect()]))
    }
    setExpanded(value => !value)
  }
  useLayoutEffect(() => {
    const positions = before.current
    before.current = undefined
    if (!grid.current || !positions || !allowOfferMotion()) return
    const animations = Array.from(grid.current.children, card => {
      const old = positions.get(card)
      const rect = card.getBoundingClientRect()
      // Slide within a row. On stacked layouts fade in place instead of flying across rows.
      const from = old && Math.abs(old.top - rect.top) < 48
        ? { transform: `translateX(${old.left - rect.left + (old.width - rect.width) / 2}px)`, opacity: 1 }
        : { transform: 'translateY(10px)', opacity: 0 }
      return card.animate([from, { transform: 'none', opacity: 1 }],
        { duration: 310, easing: 'cubic-bezier(.2,.8,.2,1)' })
    })
    return () => animations.forEach(animation => animation.cancel())
  }, [more])
  useEffect(() => {
    const collapse = () => setExpanded(false)
    window.addEventListener('pageshow', collapse)
    window.addEventListener('popstate', collapse)
    window.addEventListener('chevoink:reopen-plans', collapse)
    return () => {
      window.removeEventListener('pageshow', collapse)
      window.removeEventListener('popstate', collapse)
      window.removeEventListener('chevoink:reopen-plans', collapse)
    }
  }, [])
  const user = useShellStore((s) => s.sessionUser)
  const status = useShellStore((s) => s.authStatus)
  const summary = useQuery({
    queryKey: ['credits', 'summary', user?.id],
    queryFn: fetchCreditSummary,
    enabled: !!user,
    staleTime: 15_000,
  })
  if (status === 'checking' || (user && summary.isLoading)) return <CommerceSkeleton />
  if (status === 'unavailable' || (user && !summary.data))
    return (
      <div className="offers-header">
        暂时无法确认当前套餐{' '}
        <button onClick={() => (status === 'unavailable' ? window.location.reload() : void summary.refetch())}>
          重试
        </button>
      </div>
    )
  const current = user && isPlan(summary.data?.plan) ? summary.data.plan : 'free'
  const { next, groups } = planOptions(current, more, isPlan(focus) ? focus : undefined)
  return (
    <>
      <header className="offers-header">
        <h1>{account ? '套餐定价' : current === 'ultra' ? '你的订阅套餐' : '升级你的套餐'}</h1>
        {user && summary.data?.plan === 'public_beta' && <p>以下为正式版套餐预览，当前权益以使用情况为准。</p>}
        <button type="button" aria-expanded={more} onClick={toggle}>
          {more ? '收起更多套餐' : '查看更多套餐'}
        </button>
      </header>
      <div ref={grid} className="offers-grid" data-count={groups.length}>
        {groups.map((ids) => (
          <PlanCard
            key={ids[0]}
            ids={ids}
            current={current}
            next={next}
            focus={focus}
            origin={account ? '/account/plan' : '/plan'}
          />
        ))}
      </div>
      <footer role="navigation" aria-label="套餐相关页面">
        <Link to="/packs">购买额度</Link>
        <AccountExternalLink href="/account/docs?doc=credits#doc-billing">
          计费规则 <ExternalLink size={13} aria-hidden />
        </AccountExternalLink>
      </footer>
    </>
  )
}

function PackOffers() {
  return (
    <>
      <header className="offers-header">
        <h1>购买额度</h1>
        <p>为临时增加的创作需求补充额度，无需更换套餐。</p>
      </header>
      <div className="offers-grid" data-count="3">
        {packOrder.map((id) => (
          <article className="offer pack" key={id}>
            <strong>{packs[id].name}</strong>
            <h2>{packs[id].amount.toLocaleString('en-US')} Credits</h2>
            <div className="offer-price">
              ¥<b>{packs[id].price}</b> / 次
            </div>
            <Benefits id={id} />
            <OfferLink product={packs[id].name} className="offer-action" to={'/checkout?product=' + id} state={{ origin: '/packs' }}>
              <Plus size={16} />
              获取额度包
            </OfferLink>
          </article>
        ))}
      </div>
      <footer role="navigation" aria-label="套餐相关页面">
        <Link to="/plan">查看订阅套餐</Link>
      </footer>
    </>
  )
}

function Checkout() {
  const [expanded, setExpanded] = useState(true)
  const [query] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const item = query.get('product')
  const id = isWechatTestProduct(item) || isPlan(item) ? item : packOrder.find((p) => p === item)
  const user = useShellStore(s => s.sessionUser)
  const purchase = usePurchase(user?.id, id === 'free' ? undefined : id)
  const paid = location.state?.paidCheckout
  const completedId: string | undefined = user && paid?.owner === user.id && paid.product === id ? paid.orderId : undefined
  const summary = useQuery({
    queryKey: ['credits', 'summary', user?.id], queryFn: fetchCreditSummary,
    enabled: !!user && isPlan(id), staleTime: 15_000,
  })
  const current = user ? summary.data?.plan : undefined
  const renewal = isPlan(id) && current === id
  const term = summary.data?.formalMembership
  const renewalDays = term?.subscriptionEndsAt && term.renewalEndsAt
    ? Math.round((Date.parse(term.renewalEndsAt) - Date.parse(term.subscriptionEndsAt)) / 86_400_000)
    : null
  const date = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  if (!id || id === 'free')
    return (
      <div className="offers-header">
        该商品不可购买。<Link to="/plan">返回套餐</Link>
      </div>
    )
  const testPayment = isWechatTestProduct(id)
  const jsapiOnly = id === wechatJsapiTestProduct.id
  const product = testPayment ? { name: wechatTestProducts[id].name, price: wechatTestProducts[id].amountFen / 100 } : isPlan(id) ? plans[id] : packs[id]
  const currentPrice = isPlan(current) ? plans[current].price : undefined
  const downgrade = isPlan(id) && currentPrice !== undefined && product.price < currentPrice
  const upgrade = isPlan(id) && currentPrice !== undefined && currentPrice > 0 && product.price > currentPrice
  const newTermEstimate = isPlan(id) && !renewal && !downgrade ? term?.newTermEstimate : undefined
  const requiresTermReview = !!(upgrade && newTermEstimate && term?.subscriptionEndsAt
    && Date.parse(newTermEstimate.endsAt) < Date.parse(term.subscriptionEndsAt))
  const back = () =>
    location.key !== 'default' && location.state?.origin
      ? navigate(-1)
      : navigate(isPlan(id) ? '/plan?select=' + id : '/packs')
  return (
    <div className="checkout-inner">
      <header>
        <button type="button" aria-label="返回选择" onClick={back}>
          <ChevronLeft />
        </button>
        <h1>付款详情</h1>
        <Link className="bill-link checkout-bills" to="/account/billing">我的账单</Link>
        <SupportButton />
      </header>
      <div className="checkout-columns">
        <section className="checkout-methods">
          <h2>付款方式</h2>
          <button disabled={!purchase.enabled} aria-pressed={purchase.enabled}>
            <img src={wechatPay} width={26} height={26} alt="" />
            微信支付
            {purchase.enabled && <Check size={18} aria-hidden />}
          </button>
          <button disabled aria-label="支付宝支付">
            <img src={alipay} width={23} height={23} alt="" />
            支付宝支付
            <small className="checkout-mobile">暂未开放</small>
          </button>
          <p>
            <LockKeyhole size={16} />
            {purchase.enabled ? '下单后请在 15 分钟内付款，也可在「我的账单」继续付款。'
              : jsapiOnly ? '请在手机微信内打开此页，并使用获准实测的账号登录。' : '支付暂未开放，不会创建订单或扣款。'}
          </p>
        </section>
        <section className="checkout-summary">
          <h2>启创墨域 {product.name}</h2>
          {testPayment ? <p>此订单会实际扣款 ¥0.01，用于核验微信到账和账单。付款后套餐与额度维持原状。</p> : <>
          <p>{isPlan(id) ? plans[id].description : packs[id].amount.toLocaleString('en-US') + ' Credits'}</p>
          <button type="button" className="checkout-more" aria-expanded={expanded} aria-controls="checkout-benefits"
            onClick={() => setExpanded(!expanded)}>
            {isPlan(id) ? '套餐权益' : '额度包说明'}<ChevronDown size={16} aria-hidden />
          </button>
          <section id="checkout-benefits" data-expanded={expanded}><section><Benefits id={id} /></section></section>
          <div className="checkout-price">
            {renewal ? '套餐续费' : upgrade ? '升级套餐' : isPlan(id) ? '月度订阅' : '一次性购买'}
            {renewal && renewalDays !== null && ` · 延长 ${renewalDays} 天`}
            <span>¥{product.price.toFixed(2)}</span>
          </div>
          </>}
          <div className="checkout-price">
            {testPayment ? '实测金额' : upgrade ? '升级全款' : isPlan(id) ? '套餐月费' : '商品合计'}
            <strong>¥{product.price.toFixed(2)}</strong>
          </div>
          {renewal ? <>
            {term?.subscriptionEndsAt && <div>当前到期时间<span>{date(term.subscriptionEndsAt)}</span></div>}
            {term?.renewalEndsAt && <div>续费后到期<span>{date(term.renewalEndsAt)}</span></div>}
            <small>以上日期按到期前付款估算。到期前付，从原到期时间顺延，本周用量和重置时间保持不变。到期时或之后付，从实际付款时间重新开通。每期一个自然月，至少 30 天，按北京时间计算。</small>
          </> : isPlan(id) && (
            downgrade ? (
              term?.scheduledPlanChange ? <small>下期已安排套餐变更，请先核对原订单。</small> : <>
                {term?.subscriptionEndsAt && <div>当前套餐到期<span>{date(term.subscriptionEndsAt)}</span></div>}
                {term?.subscriptionEndsAt && <div>{product.name} 生效时间<span>{date(term.subscriptionEndsAt)}</span></div>}
                {term?.renewalEndsAt && <div>{product.name} 到期时间<span>{date(term.renewalEndsAt)}</span></div>}
                <small>当前套餐可用至原到期时间。新套餐从该时刻起算一个自然月，至少 30 天。日期按北京时间显示。</small>
              </>
            )
            : requiresTermReview ? <small>当前套餐有已预付的期限，升级后的到期时间需先核对。</small>
            : <>
              {newTermEstimate && <div>预计到期时间<span>{date(newTermEstimate.endsAt)}</span></div>}
              <small>
                {upgrade
                  ? '升级按新套餐全价收费。原套餐在升级时结束，剩余时间不叠加，已付订阅费不自动抵扣或退回。'
                  : '付款后启用所选套餐。'}
                新套餐从付款时间起算一个自然月，至少 30 天，周额度恢复至 100%。
                {newTermEstimate && `预计时间按北京时间 ${date(newTermEstimate.startsAt)} 付款计算，实际以付款时间为准。`}
              </small>
            </>
          )}
          <section className="checkout-submit">
          <span className="checkout-mobile">应付金额<strong>¥{product.price.toFixed(2)}</strong></span>
          <button disabled={!!completedId || !purchase.enabled || purchase.busy || requiresTermReview
            || (isPlan(id) && !term) || (downgrade && !!term?.scheduledPlanChange)}
            onClick={() => void purchase.buy()}>
            {completedId ? '已完成支付' : !purchase.enabled ? '暂未开放付款' : purchase.busy ? <PaymentLoading>正在核对订单</PaymentLoading> : testPayment ? '开始实测' : '购买'}
          </button>
          {purchase.error}
          </section>
        </section>
      </div>
      {purchase.dialog}
      {completedId && <BillDialog title="你已完成支付">
        <p>这笔订单已付款，可在「我的账单」查看付款记录。</p>
        <div className="order-actions">
          <button onClick={() => navigate('/studio', { replace: true })}>← 创作中心</button>
          <button className="order-primary" onClick={() => navigate('/account/billing', { replace: true })}>我的账单</button>
        </div>
      </BillDialog>}
      {user && purchase.selectedId && <OrderBill owner={user.id} checkoutId={purchase.selectedId}
        onDismiss={purchase.setSelectedId} />}
    </div>
  )
}

export default function AccountPlanPage() {
  const { pathname, key } = useLocation()
  const owner = useShellStore(s => s.sessionUser?.id)
  const navigate = useNavigate()
  if (pathname === '/account/plan')
    return (
      <AccountLayout withSidebar={false}>
        <main className="commerce embedded">
          <Offers key={key} account />
        </main>
      </AccountLayout>
    )
  const checkout = pathname === '/checkout'
  return (
    <main key={pathname} className={'commerce standalone' + (checkout ? ' checkout' : '')}>
      {checkout ? (
        <Checkout key={key + owner} />
      ) : (
        <>
          <button
            type="button"
            className="commerce-close"
            aria-label="关闭"
            onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/studio'))}
          >
            <X size={21} />
          </button>
          {pathname === '/packs' ? <PackOffers /> : <Offers key={key} account={false} />}
        </>
      )}
    </main>
  )
}
