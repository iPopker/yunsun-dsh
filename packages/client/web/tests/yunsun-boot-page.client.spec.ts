// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppWebEntry } from '../src/boot.ts'
import { YunsunBootPage } from '../src/yunsun-boot-page.ts'

vi.mock('../src/seed.ts', () => ({ getStaticModules: () => [] }))

const SLOW_HINT = '首次启动或更新后需要稍长时间'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function mount() {
  vi.useFakeTimers()
  const el = document.createElement('div')
  document.body.append(el)
  const page = new YunsunBootPage(el)
  const bar = (): Element => el.querySelector('[role="progressbar"]')!
  return { el, page, bar }
}

describe('YunsunBootPage', () => {
  it('shows the product and indeterminate progress before the roster is known', () => {
    const { el, page, bar } = mount()
    expect(el.firstElementChild?.getAttribute('data-dsh-boot')).toBe('')
    expect(el.querySelector('svg')).not.toBeNull()
    expect(el.textContent).toContain('云隼智教')
    expect(el.querySelector('[role="status"]')?.textContent).toBe('正在启动…')
    expect(bar().hasAttribute('aria-valuenow')).toBe(false)
    expect(el.querySelector('[data-window-drag]')).not.toBeNull()
    page.dispose()
  })

  it('counts active entries and never goes backwards', () => {
    const { el, page, bar } = mount()
    page.setTotal(2)
    expect(el.textContent).toContain('正在加载插件 0/2')
    page.setState('a', 'active')
    expect(el.textContent).toContain('正在加载插件 1/2')
    page.setState('a', 'loading')
    page.setState('a', 'active')
    expect(bar().getAttribute('aria-valuenow')).toBe('1')
    expect(bar().getAttribute('aria-valuemax')).toBe('2')
    page.setState('b', 'active')
    page.setState('extra', 'active')
    expect(el.textContent).toContain('正在加载插件 2/2')
    page.dispose()
  })

  it('adds the slow-start hint after ten seconds', () => {
    const { el, page } = mount()
    vi.advanceTimersByTime(9_999)
    expect(el.textContent).not.toContain(SLOW_HINT)
    vi.advanceTimersByTime(1)
    expect(el.textContent).toContain(SLOW_HINT)
    page.dispose()
  })

  it.each(['dispose', 'settle'] as const)('clears the timer on %s', (method) => {
    const { el, page } = mount()
    page[method]()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(20_000)
    expect(el.textContent).not.toContain(SLOW_HINT)
  })

  it('leaves a replaced page alone when the timer fires', () => {
    const { el } = mount()
    const root = el.firstElementChild!
    el.replaceChildren()
    vi.advanceTimersByTime(10_000)
    expect(root.textContent).not.toContain(SLOW_HINT)
  })

  it('reports failed entries under a Chinese title and stops the timer', () => {
    const { el, page } = mount()
    page.setState('plugin-a', 'failed')
    page.fail('activation failed')
    page.setState('ok', 'active')
    expect(el.textContent).toContain('插件加载失败')
    expect(el.textContent).toContain('plugin-a')
    expect(el.textContent).toContain('activation failed')
    expect(el.textContent).toContain('云隼智教')
    expect(el.querySelector('[role="progressbar"]')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    page.dispose()
    expect(el.childNodes).toHaveLength(0)
  })
})

describe('boot page selection', () => {
  it.each([
    [undefined, 'HARNESS', '云隼智教'],
    ['yunsun', '云隼智教', 'HARNESS'],
  ])('follows the product brand %s', async (brand, shown, absent) => {
    vi.stubGlobal('__DSH_PRODUCT_BRAND__', brand)
    const el = document.createElement('div')
    document.body.append(el)
    const entry = new AppWebEntry(el)
    expect(el.textContent).toContain(shown)
    expect(el.textContent).not.toContain(absent)
    await entry.dispose()
    expect(el.childNodes).toHaveLength(0)
  })

  it('stops the slow-start timer when boot fails under a carrier', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('__DSH_PRODUCT_BRAND__', 'yunsun')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const el = document.createElement('div')
    document.body.append(el)
    const entry = new AppWebEntry(el)
    const failure = vi.fn()
    await entry.run(failure)
    expect(failure).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    await entry.dispose()
  })
})
