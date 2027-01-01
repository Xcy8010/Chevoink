// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import CoverPanel from '../../src/features/studio/components/CoverPanel'
import { isCoverApplicationRequest } from '../../src/features/studio/lib/cover-workshop'
import type { PublicImageModel } from '../../shared/contracts/image-model'

beforeEach(() => {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:local-cover-preview')
    static revokeObjectURL = vi.fn()
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
const cover = { id: 'cover', novelId: 'novel', ownerUserId: 'author', sourceType: 'ai_generated', imageUrl: '/cover.png',
  prompt: '雨中的车站', negativePrompt: null, modelName: null, width: 768, height: 1024, createdAt: '2026-11-06T12:00:00Z' } as const

function fixture(perCallCredits = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const price: PublicImageModel = { label: '封面绘制', available: true, publicDescription: '书封', publicFeatures: [], basePerCallCredits: 6,
    perCallCredits, baseMultiplier: 1.5, multiplier: perCallCredits === 0 ? 0 : 0.03125, discountRatio: perCallCredits / 6,
    activity: { name: '封面限时优惠', revision: 1, timezone: 'Asia/Shanghai', asOf: '2026-11-06T12:00:00Z', nextSwitchAt: null, rules: [] } }
  client.setQueryData(['ai', 'public-config'], { imageModel: price })
  const props = { coverForm: { novelTitle: 'Title', summary: '', genre: 'fantasy', protagonist: '', stylePreference: '', prompt: 'Cover', negativePrompt: '', size: '768x1024', count: 2 },
    coverAssets: [], selectedCover: null, coverMessage: '', promptHistoryKey:'test-cover-prompts',
    generatingPrompt: false, generatingImage: false, selectingCover: false, uploadingCover: false,
    formatDateTime: () => '', onChange: vi.fn(), onClearStatus: vi.fn(), onApplyLocal: vi.fn().mockResolvedValue(true), onGenerateImages: vi.fn().mockResolvedValue(false),
    onSelectAsset: vi.fn(), onApplyAsset: vi.fn(), onDownloadAsset: vi.fn(), onClose: vi.fn() } satisfies ComponentProps<typeof CoverPanel>
  return { client, props, price }
}

function openMore(name: string) {
  fireEvent.click(screen.getByRole('button', { name: '封面工坊更多操作' }))
  fireEvent.click(screen.getByRole('button', { name, exact: true }))
}

it('shows a lookup status without the new generation progress during retrieval', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} recoveringImage /></QueryClientProvider>)
  expect(screen.getByText('正在查询原生成结果')).toBeTruthy()
  expect(screen.queryByText('正在生成封面')).toBeNull()
  fireEvent.keyDown(screen.getByRole('textbox', { name: '封面描述' }), { key: 'Enter' })
  expect(props.onGenerateImages).not.toHaveBeenCalled()
})

it.each([0, 0.125])('shows the live image model and activity while hiding the per-tool Credit deduction of %s', perCallCredits => {
  const { client, props } = fixture(perCallCredits)
  render(<QueryClientProvider client={client}><CoverPanel {...props} /></QueryClientProvider>)
  openMore('图片生成设置')
  const summary = screen.getByText(/封面绘制/).closest('summary')!
  expect(summary.textContent).toContain('封面限时优惠')
  expect(summary.closest('details')?.textContent).not.toMatch(/Credits|每批/)
  expect(summary.closest('details')?.textContent).toContain('当前消耗倍率')
  expect(props.onGenerateImages).not.toHaveBeenCalled()
})

it('uses a single composer for a prompt from the book and direct generation, without sending on blank Enter or IME input', () => {
  const { client, props } = fixture()
  function Workshop() {
    const [form, setForm] = useState<typeof props.coverForm | null>({ ...props.coverForm, prompt: '  ' })
    return form && <CoverPanel {...props} modal coverForm={form} onChange={setForm} />
  }
  render(<QueryClientProvider client={client}><Workshop /></QueryClientProvider>)
  expect(screen.getByText(props.coverForm.novelTitle)).toBeTruthy()
  expect(screen.queryByRole('group', { name: '提示词方式' })).toBeNull()
  const input = screen.getByRole('textbox', { name: '封面描述' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(props.onGenerateImages).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '生成提示词' })).toBeNull()
  expect(screen.queryByText(/生图倍率/)).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  fireEvent.change(input, { target: { value: '海面上有一座灯塔' } })
  expect(screen.getByRole('textbox', { name: '封面描述' })).toBe(input)
  expect(screen.getByRole('button', { name: '候选数量，2 张' })).toBeTruthy()
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(props.onGenerateImages).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith(undefined, undefined, false)
})

it('keeps image generation gated, even on Enter, without blocking applying a selected cover', () => {
  const { client, props, price } = fixture()
  client.setQueryData(['ai', 'public-config'], { imageModel: { ...price, planRestricted: true } })
  render(<QueryClientProvider client={client}><CoverPanel {...props} modal coverAssets={[cover]} selectedCover={cover} /></QueryClientProvider>)
  expect(screen.getByRole('button', { name: /当前套餐不可用/ })).toBeTruthy()
  const draw = screen.getByRole('button', { name: '发送' })
  expect(draw.hasAttribute('disabled')).toBe(true)
  fireEvent.click(draw)
  fireEvent.click(screen.getByRole('button', { name: '重新生成' }))
  fireEvent.keyDown(screen.getByRole('textbox', { name: '封面描述' }), { key: 'Enter' })
  expect(props.onGenerateImages).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '生成提示词' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '使用此封面' }))
  expect(props.onApplyAsset).toHaveBeenCalledExactlyOnceWith(cover)
})

it('does not generate from the modal prompt on a wide Android WebView until the author taps send', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15) ChevoinkApp/1.0')
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} modal /></QueryClientProvider>)
  const prompt = screen.getByRole('textbox', { name: '封面描述' })
  expect(prompt.getAttribute('enterkeyhint')).toBe('enter')
  expect(fireEvent.keyDown(prompt, { key: 'Enter' })).toBe(true)
  expect(fireEvent.keyDown(prompt, { key: 'Enter', ctrlKey: true })).toBe(true)
  expect(props.onGenerateImages).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith(undefined, undefined, false)
})

it('sends mobile references only on explicit send, not Enter', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverForm={{ ...props.coverForm, prompt: '' }} /></QueryClientProvider>)
  const reference = new File(['ref'], 'art.png', { type: 'image/png' })
  const picker = screen.getByLabelText('选择封面参考图片')
  const open = vi.spyOn(picker, 'click')
  fireEvent.click(screen.getByRole('button', { name: '添加参考图片' }))
  expect(open).toHaveBeenCalledTimes(1)
  fireEvent.change(picker, { target: { files: [reference] } })
  fireEvent.keyDown(screen.getByRole('textbox', { name: '封面描述' }), { key: 'Enter' })
  expect(props.onGenerateImages).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith(reference, undefined, false)
  fireEvent.click(screen.getByRole('button', { name: '移除参考图片' }))
  expect(screen.queryByRole('img', { name: '封面参考图' })).toBeNull()
  expect(props.onApplyLocal).not.toHaveBeenCalled()
})

it('cancels a local preview without saving, losing the draft or closing the dialog', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} modal /></QueryClientProvider>)
  const picker = screen.getByLabelText('选择封面图片')
  const open = vi.spyOn(picker, 'click')
  fireEvent.click(screen.getByRole('button', { name: '本地上传封面' }))
  expect(open).toHaveBeenCalledTimes(1)
  fireEvent.change(picker, { target: { files: [new File(['image'], 'local.png', { type: 'image/png' })] } })
  expect(screen.queryByRole('button', { name: '发送' })).toBeNull()
  fireEvent.keyDown(screen.getByRole('button', { name: '取消' }), { key: 'Escape' })
  expect(screen.queryByRole('heading', { name: '本地封面预览' })).toBeNull()
  expect(screen.getByDisplayValue(props.coverForm.prompt)).toBeTruthy()
  expect(props.onChange).not.toHaveBeenCalled()
  expect(props.onApplyLocal).not.toHaveBeenCalled()
  expect(props.onClose).not.toHaveBeenCalled()
})

it('supports arrow keys in the tools menu and restores focus on returning from details', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} modal /></QueryClientProvider>)
  const trigger = screen.getByRole('button', { name: '封面工坊更多操作' })
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '查看历史封面' }))
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '图片生成设置' }))
  fireEvent.click(document.activeElement!)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '关闭封面工坊详情' }))
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  fireEvent.click(trigger)
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  expect(props.onClose).not.toHaveBeenCalled()
})

it('uses a compact quantity menu and returns focus after changing the count', () => {
  const { client, props } = fixture(0.125)
  render(<QueryClientProvider client={client}><CoverPanel {...props} modal coverAssets={[cover]} coverForm={{ ...props.coverForm, prompt: '', count: 3 }} /></QueryClientProvider>)
  const trigger = screen.getByRole('button', { name: '候选数量，3 张' })
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: '2 张' }))
  expect(props.onChange).toHaveBeenCalledWith({ ...props.coverForm, prompt: '', count: 2 })
  expect(document.activeElement).toBe(trigger)
  expect(props.onGenerateImages).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '重新生成' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith(undefined, cover.prompt, false)
})

it('keeps editing, history, generation, download and candidate application available from the workshop', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverAssets={[cover]} selectedCover={cover} lastGeneratedPrompt="从书稿生成的提示词" /></QueryClientProvider>)
  expect(screen.queryByText('生成提示词')).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: '封面描述' }), { target: { value: '城市夜雨' } })
  expect(props.onChange).toHaveBeenCalledWith({ ...props.coverForm, prompt: '城市夜雨' })
  fireEvent.click(screen.getByRole('button', { name: '发送', exact: true }))
  expect(props.onGenerateImages).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: '使用此封面', exact: true }))
  expect(props.onApplyAsset).toHaveBeenCalledWith(cover)
  fireEvent.click(screen.getByRole('button', { name: '下载封面' }))
  expect(props.onDownloadAsset).toHaveBeenCalledWith(cover)
  openMore('查看历史提示词')
  expect(screen.getByText('从书稿生成的提示词')).toBeTruthy()
  expect(screen.getByText('雨中的车站')).toBeTruthy()
  openMore('查看历史封面')
  fireEvent.click(screen.getByRole('button', { name: '查看历史封面' }))
  expect(props.onSelectAsset).toHaveBeenCalledWith(cover.id)
  openMore('图片生成设置')
  expect(screen.getByRole('textbox', { name: /不想要的元素/ })).toBeTruthy()
})

it('previews a local upload before saving it, and applies an explicitly requested attachment without generating a cover', async () => {
  const { client, props } = fixture()
  function Workshop() {
    const [form, setForm] = useState<typeof props.coverForm | null>(props.coverForm)
    return form && <CoverPanel {...props} coverForm={form} onChange={setForm} />
  }
  render(<QueryClientProvider client={client}><Workshop /></QueryClientProvider>)
  openMore('上传本地封面')
  const file = new File(['cover'], 'cover.png', { type: 'image/png' })
  fireEvent.change(screen.getByLabelText('选择封面图片'), { target: { files: [file] } })
  expect(await screen.findByRole('heading', { name:'本地封面预览' })).toBeTruthy()
  expect(props.onApplyLocal).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name:'使用此封面' }))
  await waitFor(() => expect(screen.queryByRole('heading', { name:'本地封面预览' })).toBeNull())
  expect(props.onApplyLocal).toHaveBeenCalledExactlyOnceWith(file)

  const reference = new File(['reference'], 'reference.png', { type:'image/png' })
  fireEvent.change(screen.getByLabelText('选择封面参考图片'), { target: { files:[reference] } })
  const thumbnail = await screen.findByRole('img', { name: '封面参考图' })
  expect(thumbnail.getAttribute('src')).toBe('blob:local-cover-preview')
  expect(thumbnail.closest('form')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '查看参考图片 reference.png' }))
  expect(screen.getByRole('dialog', { name: '图片预览' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭图片预览' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '图片预览' })).toBeNull())
  fireEvent.change(screen.getByRole('textbox', { name:'封面描述' }), { target: { value:'把这张图设为当前作品的封面' } })
  fireEvent.click(screen.getByRole('button', { name:'应用封面', exact:true }))
  expect(props.onApplyLocal).toHaveBeenLastCalledWith(reference)
  expect(props.onGenerateImages).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('button', { name:'移除参考图片' })).toBeNull())

  fireEvent.change(screen.getByLabelText('选择封面参考图片'), { target:{files:[reference]} })
  fireEvent.change(screen.getByRole('textbox', { name:'封面描述' }), { target:{ value:'参考这张图的光线，画一个不同的封面' } })
  fireEvent.click(screen.getByRole('button', { name:'发送', exact:true }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith(reference, undefined, false)
  expect(props.onApplyLocal).toHaveBeenCalledTimes(2)
})

it.each([
  ['把这张图改成作品封面', true], ['把这张图换成作品封面', true], ['把书名改成白色', false],
  ['请把这张图片设置成封面', true], ['就用这张图做封面', true], ['用这张做参考，另外生成一个封面', false],
  ['先不要把这张设为封面', false], ['如何把这张图设为封面', false], ['请保留封面上的字', false],
  ['用这张图的配色做封面', false], ['把刚才的参考图设为封面', true],
  ['Set this image as the cover', true], ['Make this the cover', true], ['Do not set this image as the cover', false],
])('maps the composed text %s to the intended cover action', (text, expected) => {
  expect(isCoverApplicationRequest(text)).toBe(expected)
})

it.each(['请使用这张图片生成一张新封面', '请使用这张图片作为参考，生成一张蓝色调的封面'])('generates with the uploaded reference for %s', text => {
  expect(isCoverApplicationRequest(text)).toBe(false)
})

it('closes only the top image preview on Escape and restores workshop focus', () => {
  const { client, props } = fixture()
  function Workshop() {
    const [open, setOpen] = useState(false)
    return <>
      <button type="button" onClick={() => setOpen(true)}>打开封面工坊</button>
      {open ? <CoverPanel {...props} modal coverAssets={[cover]} onClose={() => setOpen(false)} /> : null}
    </>
  }
  render(<QueryClientProvider client={client}><Workshop /></QueryClientProvider>)
  const open = screen.getByRole('button', { name: '打开封面工坊' })
  open.focus()
  fireEvent.click(open)
  const dialog = screen.getByRole('dialog', { name: '封面工坊' })
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '关闭封面工坊' }))
  const preview = within(dialog).getByRole('button', { name: '放大查看这张封面' })
  preview.focus()
  fireEvent.click(preview)
  expect(screen.getByRole('dialog', { name: '图片预览' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: '封面工坊' })).toBeNull()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: '图片预览' })).toBeNull()
  expect(screen.getByRole('dialog', { name: '封面工坊' })).toBe(dialog)
  expect(document.activeElement).toBe(preview)
  fireEvent.keyDown(preview, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: '封面工坊' })).toBeNull()
  expect(document.activeElement).toBe(open)
})

it.each([
  ['只改书名颜色，其他别动', '/cover.png'],
  ['把第2张候选封面的字改成白色', '/second.png'],
  ['把已应用的封面改成白色', '/current.png'],
])('sends the exact original when asked to edit %s', (prompt, url) => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverForm={{ ...props.coverForm, prompt }} selectedCover={cover}
    coverAssets={[cover, { ...cover, id: 'second', imageUrl: '/second.png' }]} currentCoverUrl="/current.png" /></QueryClientProvider>)
  expect(screen.getByRole('button', { name: '修改原图' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith(url, undefined, true)
  expect(props.onApplyAsset).not.toHaveBeenCalled()
})

it('does not substitute a different asset for a missing candidate', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverForm={{ ...props.coverForm, prompt: '修改第二张' }} selectedCover={cover} coverAssets={[cover]} /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(screen.getByText(/找不到指定/)).toBeTruthy()
  expect(props.onGenerateImages).not.toHaveBeenCalled()
})

it.each(['重新生成', '继续生成'])('uses the selected design on %s', prompt => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverForm={{ ...props.coverForm, prompt }} selectedCover={cover} coverAssets={[cover]} /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith(undefined, cover.prompt, false)
})

it('keeps the explicitly numbered source when switching uses', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverForm={{ ...props.coverForm, prompt: '修改第二张' }} selectedCover={cover}
    coverAssets={[cover, { ...cover, id: 'second', imageUrl: '/second.png' }]} /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: '参考风格' }))
  expect(screen.getByRole('img', { name: '封面参考图' }).getAttribute('src')).toBe('/second.png')
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith('/second.png', undefined, false)
})

it('numbers uploaded references in order, supports adding more and removing one', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverForm={{ ...props.coverForm, prompt: '图一参考构图，图二参考字体' }} /></QueryClientProvider>)
  const files = ['a', 'b', 'c'].map(name => new File([name], name + '.png', { type: 'image/png' }))
  const picker = screen.getByLabelText('选择封面参考图片')
  expect(picker.hasAttribute('multiple')).toBe(true)
  fireEvent.change(picker, { target: { files: files.slice(0, 2) } })
  fireEvent.change(picker, { target: { files: files.slice(2) } })
  expect(screen.getByText('图3')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '移除图2' }))
  expect(screen.queryByText('图3')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith([files[0], files[2]], undefined, false)
})

it('keeps an explicitly selected original as image one and accepts details from image two', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverForm={{ ...props.coverForm, prompt: '参考图二的配色' }} selectedCover={cover} coverAssets={[cover]} /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: '修改' }))
  const file = new File(['x'], 'style.png', { type: 'image/png' })
  fireEvent.change(screen.getByLabelText('选择封面参考图片'), { target: { files: [file] } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith([cover.imageUrl, file], undefined, true)
})

it('keeps a chosen edit target when the draft contains an application phrase', () => {
  const { client, props } = fixture()
  render(<QueryClientProvider client={client}><CoverPanel {...props} coverForm={{ ...props.coverForm, prompt: '使用这张图片作为封面' }}
    selectedCover={cover} coverAssets={[cover]} /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: '修改' }))
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(props.onGenerateImages).toHaveBeenCalledExactlyOnceWith('/cover.png', undefined, true)
  expect(props.onApplyAsset).not.toHaveBeenCalled()
})
