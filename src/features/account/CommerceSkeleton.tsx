import { skipToken, useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronDown, ExternalLink, Headphones, LockKeyhole, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { isNativeApp } from '@/lib/native-app'
import { useNativeSystemSurface } from '@/lib/useNativeSystemSurface'
import { useShellStore } from '@/store/useShellStore'
import type { OrderState } from '../../../shared/contracts/order'
import { isPlan, packOrder, packs, plans, type PackId, type PlanId } from '../../../shared/membership'
import { fetchCreditSummary } from './credits-api'
import { OfferBenefits } from './OfferBenefits'
import { planOptions } from './plan-options'
import './commerce.css'

function Line({ children }: { children: ReactNode }) {
  return <span className="commerce-placeholder-text">{children}</span>
}

function OfferPrice({ id }: { id: PlanId | PackId }) {
  const plan = isPlan(id)
  return <div className="offer-price"><Line>¥</Line><b><Line>{plan ? plans[id].price : packs[id].price}</Line></b><Line> / {plan ? '月' : '次'}</Line></div>
}

function PlanOfferSkeleton({ ids, current, next, focus }: { ids: PlanId[]; current: PlanId; next?: PlanId; focus: string | null }) {
  const id = ids.find(tier => tier === focus) ?? (next && ids.includes(next) ? next : ids.includes(current) ? current : ids[0])
  const plan = plans[id]
  return <article className="offer" data-product={id}>
    <div className="offer-top">
      <strong><Line>{ids.length > 1 ? 'Pro' : plan.name}</Line></strong>
      {ids.length > 1 && <div className="pro-options">{ids.map(tier =>
        <span className="commerce-pro-option" key={tier}><Line>{plans[tier].price}</Line></span>)}</div>}
    </div>
    <h2><Line>{plan.title}</Line></h2>
    <p><Line>{plan.description}</Line></p>
    <div className="offer-action commerce-placeholder-block" />
    <OfferPrice id={id} />
    <OfferBenefits id={id} />
    <small><Line>{plan.price < plans[current].price ? '降低档位将在下个订阅周期生效。' : id === 'free' ? '无需绑定付款方式。' : '按月订阅，每周额度不结转。'}</Line></small>
  </article>
}

function OffersLoading({ page, label, children }: { page: 'plan' | 'packs' | 'checkout'; label: string; children: ReactNode }) {
  return <div role="status" aria-label={label} aria-busy="true" data-commerce-loading={page} className="commerce-loading">
    <div aria-hidden="true">{children}</div>
  </div>
}

export function OffersSkeleton({ account = false, expanded = false }: { account?: boolean; expanded?: boolean }) {
  const [query] = useSearchParams()
  const focus = query.get('select')
  const owner = useShellStore(state => state.sessionUser?.id)
  const { data } = useQuery({ queryKey: ['credits', 'summary', owner], queryFn: fetchCreditSummary, enabled: !!owner, staleTime: 15_000 })
  const current = isPlan(data?.plan) ? data.plan : 'free'
  const { next, groups } = planOptions(current, expanded, isPlan(focus) ? focus : undefined)
  return <OffersLoading page="plan" label="正在加载套餐">
    <header className="offers-header">
      <h1><Line>{account ? '套餐定价' : current === 'ultra' ? '你的订阅套餐' : '升级你的套餐'}</Line></h1>
      {data?.plan === 'public_beta' && <p><Line>以下为正式版套餐预览，当前权益以使用情况为准。</Line></p>}
      <button type="button" disabled><Line>{expanded ? '收起更多套餐' : '查看更多套餐'}</Line></button>
    </header>
    <div className="offers-grid" data-count={groups.length}>
      {groups.map(ids => <PlanOfferSkeleton key={ids[0]} ids={ids} current={current} next={next} focus={focus} />)}
    </div>
    <footer><Line>购买额度</Line><span className="commerce-footer-placeholder"><Line>计费规则</Line><ExternalLink size={13} /></span></footer>
  </OffersLoading>
}

function PacksSkeleton() {
  return <OffersLoading page="packs" label="正在加载额度包">
    <header className="offers-header">
      <h1><Line>购买额度</Line></h1>
      <p><Line>为临时增加的创作需求补充额度，无需更换套餐。</Line></p>
    </header>
    <div className="offers-grid" data-count={packOrder.length}>
      {packOrder.map(id => <article className="offer pack" key={id} data-product={id}>
        <strong><Line>{packs[id].name}</Line></strong>
        <h2><Line>{packs[id].amount.toLocaleString('en-US')} Credits</Line></h2>
        <OfferPrice id={id} />
        <OfferBenefits id={id} />
        <div className="offer-action commerce-placeholder-block" />
      </article>)}
    </div>
    <footer><Line>查看订阅套餐</Line></footer>
  </OffersLoading>
}

function CheckoutSkeleton() {
  const [query] = useSearchParams()
  const item = query.get('product')
  const id = isPlan(item) ? item : packOrder.find(pack => pack === item)
  const owner = useShellStore(state => state.sessionUser?.id)
  const { data: orderState } = useQuery<OrderState>({ queryKey: ['orders', owner, ''], queryFn: skipToken })
  if (!id || id === 'free') return <OffersLoading page="checkout" label="正在加载付款详情"><div className="offers-header"><Line>正在加载付款详情</Line></div></OffersLoading>
  const product = isPlan(id) ? plans[id] : packs[id]
  const price = '¥' + product.price.toFixed(2)
  return <OffersLoading page="checkout" label="正在加载付款详情">
    <div className="checkout-inner">
      <header>
        <button type="button" disabled><ChevronLeft /></button>
        <h1><Line>付款详情</Line></h1>
        <button className="bill-link checkout-bills" type="button" disabled><Line>我的账单</Line></button>
        <button className="bill-link order-support" type="button" disabled><Headphones size={16} /><Line>联系客服</Line></button>
      </header>
      <div className="checkout-columns">
        <section className="checkout-methods">
          <h2><Line>付款方式</Line></h2>
          <button type="button" disabled><span className="commerce-placeholder-block size-[26px] rounded-md" /><Line>微信支付</Line></button>
          <button type="button" disabled><span className="commerce-placeholder-block size-[23px] rounded-md" /><Line>支付宝支付</Line><small className="checkout-mobile"><Line>暂未开放</Line></small></button>
          <p><LockKeyhole size={16} /><span><Line>{orderState?.enabled ? '下单后请在 15 分钟内付款，也可在「我的账单」继续付款。' : '支付暂未开放，不会创建订单或扣款。'}</Line></span></p>
        </section>
        <section className="checkout-summary">
          <h2><Line>启创墨域 {product.name}</Line></h2>
          <p><Line>{isPlan(id) ? plans[id].description : packs[id].amount.toLocaleString('en-US') + ' Credits'}</Line></p>
          <button className="checkout-more" type="button" disabled><Line>{isPlan(id) ? '套餐权益' : '额度包说明'}</Line><ChevronDown size={16} /></button>
          <section className="checkout-benefits"><section><OfferBenefits id={id} /></section></section>
          <div className="checkout-price"><Line>{isPlan(id) ? '月度订阅' : '一次性购买'}</Line><Line>{price}</Line></div>
          <div className="checkout-price"><Line>{isPlan(id) ? '套餐月费' : '商品合计'}</Line><strong><Line>{price}</Line></strong></div>
          {isPlan(id) && <small><Line>付款后启用所选套餐。新套餐从付款时间起算一个自然月，至少 30 天，周额度恢复至 100%。</Line></small>}
          <section className="checkout-submit">
            <span className="checkout-mobile"><Line>应付金额</Line><strong><Line>{price}</Line></strong></span>
            <button className="commerce-placeholder-block" type="button" disabled />
          </section>
        </section>
      </div>
    </div>
  </OffersLoading>
}

export default function CommerceSkeleton({ page }: { page: 'plan' | 'packs' | 'checkout' }) {
  const systemSurface = useNativeSystemSurface<HTMLElement>()
  return <main ref={systemSurface} className={'commerce standalone' + (page === 'checkout' ? ' checkout' : '')} data-route-loading data-native-commerce={isNativeApp() || undefined}>
    {page === 'checkout' ? <CheckoutSkeleton /> : <>
      <span className="commerce-close commerce-loading-close" aria-hidden="true"><X size={21} /></span>
      {page === 'packs' ? <PacksSkeleton /> : <OffersSkeleton />}
    </>}
  </main>
}
