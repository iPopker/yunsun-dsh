/**
 * [yunsun] P1 云隼智教的启动加载页。与上游 BootPage 分开放，减少合并冲突；
 * 不请求网络，也不依赖主题插件。
 * @module @deepseek-ai/dsh-client-web/src/yunsun-boot-page
 */
import type { LoaderEntryState } from './loader-status.ts'
import css from './yunsun-boot-page.module.css'

/** 超过这个时间还没进入应用，追加耐心等待提示。 */
const SLOW_HINT_DELAY_MS = 10_000

/** 图形取自桌面端的 resources/yunsun/icon-macos.svg，裁掉了图标四周的留白。 */
const ICON = '<svg viewBox="100 100 824 824" aria-hidden="true">'
  + '<defs><linearGradient id="yunsun-boot-gradient" x1="0" y1="0" x2="1" y2="1">'
  + '<stop offset="0" stop-color="#6b86ff"/><stop offset="1" stop-color="#3a55e8"/></linearGradient></defs>'
  + '<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#yunsun-boot-gradient)"/>'
  + '<g transform="translate(512 512) scale(31.12888888888889) translate(-12 -11.25)" fill="none" stroke="#ffffff"'
  + ' stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M3 17c4.5 0 8-2.5 9-8 1.5 3 4 4.5 9 4.5-2 4-5.5 6-10 6-3 0-5.5-.8-8-2.5z"/>'
  + '<path d="M12 9c0-2.5 1.5-4.5 4-5.5"/></g></svg>'

/**
 * 桌面端 preload 在品牌模式下暴露 `__DSH_PRODUCT_BRAND__ = 'yunsun'`。
 * @returns 当前页面是否使用云隼智教的加载页。
 */
export function yunsunBootBrandEnabled(): boolean {
  return (globalThis as { __DSH_PRODUCT_BRAND__?: unknown }).__DSH_PRODUCT_BRAND__ === 'yunsun'
}

/** 创建一个带样式类和可选文字的 div。 */
function div(className: string | undefined, text?: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ?? ''
  if (text !== undefined) el.textContent = text
  return el
}

/**
 * 品牌加载页，对外方法与 BootPage 一致。根节点上只有 class 和 `data-dsh-boot`：
 * UI renderer 接管时只照搬这两项和内部 HTML。
 */
export class YunsunBootPage {
  private readonly root = div(css.page)
  private readonly card = div(css.card)
  private readonly bar = div(css.bar)
  private readonly fill = div(css.fill)
  private readonly hint = div(css.hint, '正在启动…')
  private readonly slowHint = div(css.hint)
  private readonly failed = new Set<string>()
  private readonly active = new Set<string>()
  private readonly slowTimer: ReturnType<typeof setTimeout>
  private total = 0
  private failure: string | undefined

  /**
   * 创建并挂载加载页，同时开始计时。
   * @param container - 应用挂载点。
   */
  constructor(container: HTMLElement) {
    this.root.dataset.dshBoot = ''
    // macOS 无边框标题栏靠 data-window-drag 拖动，Windows 的同一行由样式声明。
    const dragRow = div(css.dragRow)
    dragRow.dataset.windowDrag = ''
    const icon = div(css.icon)
    icon.innerHTML = ICON
    this.bar.setAttribute('role', 'progressbar')
    this.bar.setAttribute('aria-label', '启动进度')
    this.bar.dataset.indeterminate = ''
    this.bar.append(this.fill)
    const status = div(css.status)
    status.setAttribute('role', 'status')
    status.append(this.hint, this.slowHint)
    this.card.append(icon, div(css.title, '云隼智教'), this.bar, status)
    this.root.append(dragRow, this.card)
    container.append(this.root)
    this.slowTimer = setTimeout(() => {
      // 页面可能已经被渲染器换掉。
      if (this.root.isConnected) this.slowHint.textContent = '首次启动或更新后需要稍长时间，请稍候'
    }, SLOW_HINT_DELAY_MS)
  }

  /**
   * 设置启动条目总数，进度条从不定改为实际进度。
   * @param total - 启动清单的条目数。
   */
  setTotal(total: number): void {
    this.total = total
    this.updateProgress()
  }

  /**
   * 记录一个条目的状态；进度按激活过的条目计，不回退。
   * @param id - 条目名。
   * @param state - 条目状态。
   */
  setState(id: string, state: LoaderEntryState): void {
    if (state === 'active') this.active.add(id)
    if (state === 'failed') this.failed.add(id)
    else this.failed.delete(id)
    this.updateProgress()
    if (this.failed.size > 0) this.renderFailure()
  }

  /**
   * 显示启动失败报告。
   * @param message - 失败说明。
   */
  fail(message: string): void {
    this.failure = message
    this.renderFailure()
  }

  /** 停止计时，页面内容保持不变。 */
  settle(): void {
    clearTimeout(this.slowTimer)
  }

  /** 停止计时并移除页面。 */
  dispose(): void {
    this.settle()
    this.root.remove()
  }

  private updateProgress(): void {
    if (this.total === 0) return
    const done = Math.min(this.active.size, this.total)
    delete this.bar.dataset.indeterminate
    this.bar.setAttribute('aria-valuemin', '0')
    this.bar.setAttribute('aria-valuemax', String(this.total))
    this.bar.setAttribute('aria-valuenow', String(done))
    this.fill.style.width = `${String(done / this.total * 100)}%`
    this.hint.textContent = `正在加载插件 ${String(done)}/${String(this.total)}`
  }

  private renderFailure(): void {
    this.settle()
    const report = div(css.failed)
    report.setAttribute('role', 'alert')
    report.append(div(css.failedTitle, '插件加载失败'))
    for (const id of this.failed) report.append(div(css.failedItem, id))
    if (this.failure !== undefined) report.append(div(css.failedItem, this.failure))
    // 保留图标和产品名，用报告替换进度条和提示。
    this.card.replaceChildren(...[...this.card.children].slice(0, 2), report)
  }
}
