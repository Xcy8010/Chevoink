// Run against a local Web build with the same browser variables as studio-loading.browser.mjs.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { studioApi } from '../fixtures/studio-loading-api.mjs'

const dist = resolve(process.argv[2] ?? 'dist')
const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH ? pathToFileURL(resolve(process.env.PLAYWRIGHT_CORE_PATH)).href : 'playwright-core')
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined })
const origin = 'http://studio.test'
const types = {html:'text/html',js:'text/javascript',css:'text/css',png:'image/png',webp:'image/webp',svg:'image/svg+xml',json:'application/json'}

function luminance(color) {
  const [r,g,b] = color.match(/\d+/g).slice(0,3).map(value => {
    const c = Number(value) / 255
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
  })
  return .2126*r + .7152*g + .0722*b
}

async function verifyTabs(page) {
  const tabs = page.locator('.ink-tabs button')
  await tabs.nth(3).waitFor()
  assert.equal(await page.locator('.ink-tabs').getByRole('button',{name:'更多'}).count(),1)
  for (let index=0;index<4;index++) {
    await tabs.nth(index).tap()
    await page.locator(`.ink-tabs button:nth-of-type(${index+1})[aria-current="page"]`).waitFor()
    const icons = await tabs.evaluateAll(buttons => buttons.map(button => {
      const capsule = getComputedStyle(button,'::before')
      const detail = button.querySelector('svg path[stroke]:not([stroke="none"])')
      const fill = button.querySelector('svg [fill="currentColor"]')
      const paper = getComputedStyle(button.parentElement).backgroundColor
      return {
        selected: capsule.content !== 'none',
        bg: capsule.content !== 'none' ? capsule.backgroundColor : paper,
        color: fill ? getComputedStyle(fill).fill : getComputedStyle(button.querySelector('svg')).stroke,
        stroke: detail && getComputedStyle(detail).stroke
      }
    }))
    assert.deepEqual(icons.map(icon => icon.selected),[0,1,2,3].map(i => i===index))
    const selected = icons[index]
    assert.notEqual(selected.bg, 'rgba(0, 0, 0, 0)')
    for (const icon of icons) {
      if (icon.bg === 'rgba(0, 0, 0, 0)') continue
      const a = luminance(icon.bg), b = luminance(icon.color)
      assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05) >= 3)
    }
    // The pen seam and the companion’s face should read as capsule-colored cutouts.
    if (index===1 || index===2) assert.equal(selected.stroke, selected.bg)
  }
}

async function verifyFoldEdges(page) {
  // Android fits the cutout outside the WebView. Its pixels are painted
  // with the bridge's top color even when the status bar is hidden.
  await page.addInitScript(() => {
    const insets = async () => ({
      top:0, bottom:16, left:0, right:0, edgeToEdge:true, immersive:false,
      measurement:'remaining', foldLayout:'regular'
    })
    window.Capacitor = {Plugins:{ImmersiveMode:{
      getInsets:insets, enableEdgeToEdge:insets,
      addListener:async () => ({remove:async () => {}}),
      setSystemBarAppearance:async ({color}) => { window.edgeColor = color },
      setFoldStatus:async ({enabled}) => ({
        active:enabled, fold:enabled, statusBarHidden:enabled, batteryLevel:72, transport:'offline'
      }),
    }}}
  })
  await page.setViewportSize({width:762, height:712})
  await page.goto(origin+'/studio/novel/novel-0?session=session-A')
  await page.locator('[data-fold-layout] .fold-status').waitFor()
  const tabs = page.locator('.ink-tabs button')
  for (const index of [0,1,2,3]) {
    await tabs.nth(index).tap()
    await page.locator(`.ink-tabs button:nth-of-type(${index+1})[aria-current="page"]`).waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForFunction(() => {
      const studio = document.querySelector('.studio-workspace[data-studio-rail]')
      if (!studio || !window.edgeColor) return false
      const paper = getComputedStyle(studio).backgroundColor
      const edge = document.createElement('span').style
      edge.color = window.edgeColor
      return edge.color === paper && getComputedStyle(document.documentElement).backgroundColor === paper
    })
  }
}

async function verifyIcon(locator) {
  await locator.scrollIntoViewIfNeeded()
  assert.ok(await locator.isVisible())
  await locator.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)))
  const info = await locator.evaluate(async node => {
    const rect = node.getBoundingClientRect()
    if (rect.width < 20 || rect.height < 20 || !node.checkVisibility({opacityProperty:true,visibilityProperty:true})) return 'hidden'
    if (node instanceof SVGElement) return node.querySelector('path') && node.getBBox().width > 12 ? 'svg' : 'blank'
    const style = getComputedStyle(node, '::after')
    const url = style.backgroundImage.match(/^url\("(.*)"\)$/)?.[1]
    if (!url || style.content === 'none') return 'missing'
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 24
    const ctx = canvas.getContext('2d')
    const width = parseFloat(style.backgroundSize)
    ctx.drawImage(image,parseFloat(style.backgroundPositionX),parseFloat(style.backgroundPositionY),width,width*image.height/image.width)
    const pixels = ctx.getImageData(0,0,24,24).data
    let colored = 0
    for(let i=0;i<pixels.length;i+=4){
      const [r,g,b,a] = pixels.subarray(i,i+4)
      if(a>64 && Math.max(r,g,b)-Math.min(r,g,b)>20) colored++
    }
    return colored > 20 ? 'sprite' : 'empty crop'
  })
  assert.ok(['sprite','svg'].includes(info), info)
}

try {
  for (const [theme, android] of [['light',false],['dark',false],['light',true],['dark',true]]) {
    const page = await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block',isMobile:true,hasTouch:true,colorScheme:theme,reducedMotion:'reduce',
      ...(android ? {userAgent:'Mozilla/5.0 (Linux; Android 15; Mobile; wv) AppleWebKit/537.36 Chrome/137 Mobile Safari/537.36 ChevoinkApp/1.0.19'} : {})})
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(theme => localStorage.setItem('chevoink-shell', JSON.stringify({state:{fullscreenPromptSeen:true,theme},version:0})),theme)
    await page.addInitScript(() => history.replaceState({usr:{studioStart:true},idx:0}, ''))
    await page.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin || req.method() !== 'GET') return route.abort()
      if (url.pathname.startsWith('/api/')) {
        const data = studioApi(url)
        return route.fulfill(data === undefined ? {status:404,json:{success:false,error:{code:'NO_FIXTURE'}}} : {json:{success:true,data}})
      }
      const file = resolve(dist, req.isNavigationRequest()?'index.html':decodeURIComponent(url.pathname.slice(1)))
      assert.ok(file.startsWith(dist + sep))
      const body = await readFile(file).catch(()=>null)
      return route.fulfill(body ? {body,contentType:types[extname(file).slice(1)] ?? 'application/octet-stream'} : {status:404})
    })
    await page.goto(origin+'/studio/novel/novel-0')
    page.setDefaultTimeout(12000)
    if (android) {
      // The action group is outside the sliding pane's top edge. A visible
      // bounding box alone does not guarantee that taps reach the buttons.
      const pane = page.locator('.studio-mobile-tab-pages')
      const action = name => pane.getByRole('button',{name,exact:true})
      const history = action('展开或收起历史任务对话')
      await history.click()
      const menu = page.getByRole('dialog',{name:'历史任务对话'})
      await menu.getByText('试验任务B',{exact:true}).click()
      await menu.waitFor({state:'hidden'})
      const messages = pane.locator('.agent-conversation-scroll:visible')
      await messages.locator('[data-agent-quote]').first().waitFor()
      const geometry = await messages.evaluate(el => {
        const header = el.closest('.agent-conversation-panel').querySelector('[data-agent-mobile-header]')
        const rect = el.getBoundingClientRect()
        const controls = header.getBoundingClientRect()
        return {
          behind: rect.top < controls.top + controls.height / 2,
          clear: rect.top + parseFloat(getComputedStyle(el).paddingTop) >= controls.bottom,
          faded: getComputedStyle(el).maskImage.includes('linear-gradient'),
          scrollable: el.scrollHeight > el.clientHeight
        }
      })
      assert.deepEqual(geometry, {behind:true,clear:true,faded:true,scrollable:true})
      await history.click()
      await menu.locator('[data-current]').getByText('试验任务B',{exact:true}).waitFor()
      await history.click()
      await action('新建任务对话').click()
      await action('打开 Agent 操作中心').click()
      await page.locator('.ink-prefbar').getByRole('button',{name:'返回创作区'}).click()
      await history.click({trial:true})
      assert.equal(await pane.evaluate(node=>getComputedStyle(node).overflowX),'clip')
      await verifyFoldEdges(page)
      assert.deepEqual(errors,[])
      console.log(theme, 'Android actions, history and four fold edges verified')
      await page.close()
      continue
    }
    const front = page.locator('.ink-prompt[data-rank="0"]')
    const seen = new Set()
    for(let i=0;i<3;i++){
      await verifyIcon(front.locator('i.symbol'))
      seen.add(await front.getAttribute('data-index'))
      if(process.env.STUDIO_SCREEN_DIR) await page.screenshot({path:resolve(process.env.STUDIO_SCREEN_DIR,theme+'-front-'+i+'.png')})
      await page.locator('.ink-next').click()
    }
    assert.equal(seen.size,3)
    assert.equal(await page.locator('.ink-tabs button').count(),4)
    await verifyTabs(page)
    const tiles = page.locator('.ink-grid [data-tile] .symbol')
    await tiles.first().waitFor()
    assert.equal(await tiles.count(),12)
    for(const icon of await tiles.all()) await verifyIcon(icon)
    if(process.env.STUDIO_SCREEN_DIR) await page.screenshot({path:resolve(process.env.STUDIO_SCREEN_DIR,theme+'-tools.png')})
    assert.deepEqual(errors,[])
    console.log(theme, '3 suggestions and 12 tool icons visible')
    await page.close()
  }
} finally { await browser.close() }
