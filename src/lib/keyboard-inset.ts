/**
 * 全局软键盘避让（主要服务 iOS Safari / 不缩小布局视口的 WebView）：
 * - 监听 visualViewport，把键盘占高写入根节点 CSS 变量 --keyboard-inset，
 *   供应用壳（高度收缩）与各 fixed 弹层（bottom/padding 偏移）消费；
 * - 键盘打开时给 <html> 挂 keyboard-open 类，CSS 侧可收起底部导航预留的留白；
 * - focusin 兜底：键盘动画结束后把仍被遮挡的输入框最小滚动顶到键盘上方
 *   （只移被遮的一段，不把评论等周围内容顶进可视区），
 *   覆盖文档流中的评论框、回复框等没有独立避让逻辑的输入位。
 *
 * Android Chrome 108+ 由 viewport meta 的 interactive-widget=resizes-content
 * 直接缩小布局视口（此时 inset 恒为 0），本模块自动退化为 no-op。
 *
 * 例外：Fullscreen API 全屏期间（全站沉浸全屏开关）Chromium 强制键盘纯覆盖——
 * resizes-content 失效且 visualViewport 不缩小，上述两路信号全部拿不到键盘高度。
 * 改用 VirtualKeyboard API（Android Chrome 94+）：全屏时设 overlaysContent=true
 * 并监听 geometrychange 拿键盘实际高度，写入同一个 --keyboard-inset。
 *
 * 最后一道兜底：微信/QQ 内置浏览器（X5/XWeb 内核）不支持 VirtualKeyboard API，
 * 全屏下三路信号全部失效。聚焦输入框后若检测不到任何键盘高度，则自动退出全屏
 * ——退出后布局视口恢复 resize，键盘自然把输入框顶起（配合 enterImmersiveFullscreen
 * 的「焦点在输入框时不进入全屏」，避免输入过程中被 pointerup 监听拉回全屏）。
 */

import { setupStudioCenterIme } from './studio-center-ime'

const KEYBOARD_OPEN_CLASS = 'keyboard-open'
/** 小于该值视为地址栏收放等噪声，不算键盘（与 useKeyboardInset 保持一致） */
const MIN_KEYBOARD_INSET = 80
/** 等键盘弹出动画结束后再判断是否需要滚动 */
const SCROLL_FALLBACK_DELAY = 350

const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"]'

/** VirtualKeyboard API（仅 Chromium，TS DOM lib 尚未收录） */
type VirtualKeyboardLike = {
  overlaysContent: boolean
  boundingRect: DOMRect
  addEventListener: (type: 'geometrychange', listener: () => void) => void
}

export function setupKeyboardInsetWatcher() {
  if (typeof window === 'undefined') return

  const root = document.documentElement
  root.style.setProperty('--keyboard-inset', '0px')

  // 三路信号：
  // viewportInset — iOS 等键盘叠在视口上方的浏览器（visualViewport 缩小）；
  // vkInset — Fullscreen API 全屏期间由 VirtualKeyboard geometrychange 上报；
  // focusOpen — Android resizes-content 模式下 inset 恒为 0，靠聚焦事件判断
  let viewportInset = 0
  let vkInset = 0
  let focusOpen = false
  const applyInset = () => {
    const localOverlay = centerIme?.active() === true
    const inset = localOverlay ? 0 : Math.max(viewportInset, vkInset)
    const value = `${inset}px`
    if (root.style.getPropertyValue('--keyboard-inset') !== value) root.style.setProperty('--keyboard-inset', value)
    root.classList.toggle(KEYBOARD_OPEN_CLASS, localOverlay ? centerIme!.keyboardVisible() : inset > 0 || focusOpen)
  }

  // 仅触摸设备需要聚焦信号与滚动兜底，桌面端聚焦不应引起视图变化
  const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0

  // 键盘弹出动画结束后把聚焦输入框最小滚动顶到键盘上方（只移被遮的一段，
  // 不把评论等周围内容顶进可视区）。各设备键盘弹出/布局收缩完成时机不一
  // （有的 500ms+ 才收缩），且部分内核 resize 事件不可靠：聚焦时登记目标，
  // 之后 2s 窗口内定时轮询 + 每次 visualViewport / window resize 都复查补滚，
  // 直到输入框可见或失焦。
  let revealTarget: HTMLElement | null = null
  let revealDeadline = 0
  let revealTimer = 0
  let revealStartedAt = 0

  // 无信号兜底：个别内核（部分国产 WebView）键盘纯覆盖、innerHeight 与
  // visualViewport 均不收缩，收缩检测全部失效。此时用「历史实测键盘高度
  // （localStorage 持久化）→ 屏高 50%」的估计值顶起输入框；能测到收缩的
  // 设备永远走实测值，并把实测值写回供无信号场景使用。
  const KB_HEIGHT_KEY = 'chevoink-keyboard-height'
  let rememberedKeyboardHeight = 0
  try {
    rememberedKeyboardHeight = Number(localStorage.getItem(KB_HEIGHT_KEY)) || 0
  } catch {
    rememberedKeyboardHeight = 0
  }
  const rememberKeyboardHeight = (height: number) => {
    if (height < MIN_KEYBOARD_INSET) return
    if (Math.abs(height - rememberedKeyboardHeight) < 24) return
    rememberedKeyboardHeight = height
    try {
      localStorage.setItem(KB_HEIGHT_KEY, String(Math.round(height)))
    } catch {
      /* 隐私模式等写入失败忽略 */
    }
  }

  const revealEditableNow = () => {
    const target = revealTarget
    if (!target) return
    // Native center overlay owns geometry; never compensate by scrolling the page or sidebars.
    if (centerIme?.active()) return
    if (Date.now() > revealDeadline || document.activeElement !== target) {
      revealTarget = null
      return
    }
    // 两路高度取小：Android resizes-content 只缩 innerHeight，iOS 只缩
    // visualViewport，全屏 overlay 模式再扣 vkInset——兼容只缩一路信号的内核
    const measuredVisible =
      Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight) - vkInset
    // 无信号兜底：聚焦 700ms 后仍检测不到任何收缩（纯覆盖内核，键盘高度不可测），
    // 改用估计键盘高度顶起，保证输入框一定被顶上来；能测到收缩的设备永远走实测值
    const shrinkDetected =
      vkInset >= MIN_KEYBOARD_INSET || baselineHeight - measuredVisible >= MIN_KEYBOARD_INSET
    let visibleHeight = measuredVisible
    if (!shrinkDetected && Date.now() - revealStartedAt > 700) {
      const estimated =
        rememberedKeyboardHeight >= MIN_KEYBOARD_INSET
          ? rememberedKeyboardHeight
          : Math.round(baselineHeight * 0.55)
      visibleHeight =
        baselineHeight - Math.min(estimated, Math.round(baselineHeight * 0.7))
    }
    const rect = target.getBoundingClientRect()
    // 最小滚动：只上移被键盘遮住的那一段，让输入框落在键盘上方并留少量余量；
    // 不用 scrollIntoView center——过度滚动会把输入框下方的评论列表顶进可视区
    const VISIBLE_MARGIN = 16
    let delta = 0
    if (rect.bottom > visibleHeight - VISIBLE_MARGIN) {
      delta = rect.bottom - (visibleHeight - VISIBLE_MARGIN)
    } else if (rect.top < 0) {
      delta = rect.top - VISIBLE_MARGIN
    }
    if (delta === 0) return
    // 从最近的可滚动祖先开始分摊滚动量（弹层/抽屉内的输入框），window 兜底
    let remaining = delta
    let node: HTMLElement | null = target.parentElement
    while (node && remaining !== 0) {
      const overflowY = getComputedStyle(node).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') {
        const before = node.scrollTop
        node.scrollTop += remaining
        remaining -= node.scrollTop - before
      }
      node = node.parentElement
    }
    if (remaining !== 0) {
      window.scrollBy({ top: remaining })
    }
  }

  const runPendingReveal = () => {
    if (revealTarget) revealEditableNow()
  }

  const ensureEditableVisible = (target: HTMLElement) => {
    revealTarget = target
    revealStartedAt = Date.now()
    revealDeadline = revealStartedAt + 2000
    // 定时轮询兜底：布局收缩可能晚于聚焦发生、resize 事件也可能不触发，
    // 轮询持续复查直到输入框可见 / 失焦 / 超窗后自清
    if (revealTimer) window.clearInterval(revealTimer)
    revealTimer = window.setInterval(() => {
      if (!revealTarget || Date.now() > revealDeadline) {
        window.clearInterval(revealTimer)
        revealTimer = 0
        return
      }
      revealEditableNow()
    }, 200)
    window.setTimeout(() => {
      // 微信/QQ 等不支持 VirtualKeyboard API 的内核全屏下拿不到键盘高度，兜底退出全屏；
      // 退出全屏触发视口重排，resize 监听会接力复查滚动
      if (
        document.fullscreenElement &&
        viewportInset === 0 &&
        vkInset === 0 &&
        window.matchMedia('(pointer: coarse)').matches
      ) {
        document.exitFullscreen?.().catch(() => {})
      }
      runPendingReveal()
    }, SCROLL_FALLBACK_DELAY)
  }

  // Android resizes-content 模式下键盘只缩小布局视口、不改 visualViewport 偏移，
  // 且用键盘自带「收起」按钮关闭键盘时输入框仍保持焦点（不触发 focusout），
  // 单靠焦点信号会让 keyboard-open 类一直挂着（底部导航被永久隐藏）。
  // 这里用布局高度回升作为补充信号：确认过键盘把高度压低后，一旦高度回到接近基线，
  // 就判定键盘已收起并清除 focusOpen。iOS 键盘为纯覆盖、innerHeight 不变，此路自然不触发。
  let baselineHeight = window.innerHeight
  let sawKeyboardShrink = false
  const syncFocusOpenByLayout = () => {
    if (centerIme?.active()) return
    const height = window.innerHeight
    if (!focusOpen) {
      // 保留焦点下键盘二次弹起：原生收起按钮关掉键盘后焦点仍留在输入框，
      // 再点输入框不会触发 focusin——若此时把压缩后的高度校准成基线，
      // keyboard-open 类将永远挂不上，底部导航被顶到键盘上方（APP WebView 高频）。
      // 故「可编辑元素持有焦点 + 布局明显压缩」直接视为键盘已打开。
      const active = document.activeElement
      if (
        isTouch &&
        active instanceof HTMLElement &&
        active.matches(EDITABLE_SELECTOR) &&
        baselineHeight - height >= MIN_KEYBOARD_INSET
      ) {
        focusOpen = true
        sawKeyboardShrink = true
        rememberKeyboardHeight(baselineHeight - height)
        // 保留焦点二次弹起不触发 focusin，这里补一次「输入框可见」兜底
        // （贴底 sticky 输入栏由布局自身顶起，reveal 补滚会误判齐平为遮挡，跳过）
        if (!active.closest('[data-kb-reveal="off"]')) ensureEditableVisible(active)
        return
      }
      // 无键盘时持续校准完整高度基线（涵盖地址栏收放、横竖屏切换）
      baselineHeight = height
      sawKeyboardShrink = false
      return
    }
    if (baselineHeight - height >= MIN_KEYBOARD_INSET) {
      sawKeyboardShrink = true
      rememberKeyboardHeight(baselineHeight - height)
    } else if (sawKeyboardShrink) {
      focusOpen = false
      sawKeyboardShrink = false
      applyInset()
    } else if (height > baselineHeight) {
      // 基线只升不降：极端事件顺序下（resize 先于 focusin）基线可能被压缩高度污染，
      // 此后高度回升到更大值时以实际高度修正，避免 focusOpen 永远清不掉
      baselineHeight = height
    }
  }

  // No guessed inset or global reveal fallback while the native bridge confirms ownership.
  const centerIme = setupStudioCenterIme(() => {
    applyInset()
    if (!centerIme?.active()) runPendingReveal()
  })

  const viewport = window.visualViewport
  if (viewport) {
    const update = () => {
      const raw = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
      viewportInset = raw < MIN_KEYBOARD_INSET ? 0 : Math.round(raw)
      if (!centerIme?.active()) rememberKeyboardHeight(viewportInset)
      syncFocusOpenByLayout()
      applyInset()
      runPendingReveal()
    }

    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
  }

  // visualViewport 缺失的环境（及双保险）：窗口 resize 时同步布局键盘信号
  window.addEventListener('resize', () => {
    syncFocusOpenByLayout()
    applyInset()
    runPendingReveal()
  })

  const virtualKeyboard = (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardLike })
    .virtualKeyboard
  if (virtualKeyboard) {
    // 仅全屏期间接管为 overlay 模式（非全屏仍走 resizes-content 缩视口），
    // 退出全屏时还原并清零，避免残留 inset 把布局顶在半空
    const syncOverlayMode = () => {
      virtualKeyboard.overlaysContent = Boolean(document.fullscreenElement)
      if (!document.fullscreenElement && vkInset !== 0) {
        vkInset = 0
        applyInset()
      }
    }
    syncOverlayMode()
    document.addEventListener('fullscreenchange', syncOverlayMode)
    virtualKeyboard.addEventListener('geometrychange', () => {
      vkInset = Math.max(0, Math.round(virtualKeyboard.boundingRect.height))
      applyInset()
      runPendingReveal()
    })
  }

  // 仅触摸设备需要聚焦信号与滚动兜底，桌面端聚焦不应引起视图变化
  if (!isTouch) return

  let focusOutTimer = 0

  document.addEventListener('focusin', (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (!target.matches(EDITABLE_SELECTOR)) return

    window.clearTimeout(focusOutTimer)
    focusOpen = true
    sawKeyboardShrink = false
    applyInset()
    // 贴底 sticky 输入栏（帖子评论栏）由布局随容器收缩整体顶到键盘上方，
    // reveal 最小滚动会把「齐平容器底」误判为仍被遮 16px 而反复补滚，需跳过
    if (!target.closest('[data-kb-reveal="off"]')) ensureEditableVisible(target)
  })

  document.addEventListener('focusout', (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.matches(EDITABLE_SELECTOR)) return
    revealTarget = null
    // 延迟移除：在两个输入框间切换焦点时避免布局闪烁
    window.clearTimeout(focusOutTimer)
    focusOutTimer = window.setTimeout(() => {
      focusOpen = false
      applyInset()
    }, 120)
  })
}
