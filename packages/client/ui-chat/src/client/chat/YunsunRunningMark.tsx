/** [yunsun] P1 品牌：对话运行中的云隼标志，替换上游的鲸鱼尾巴动画。 */
import css from './YunsunRunningMark.module.css'

/** 与 edu-agent 的 packages/dsh-edu/brand 使用同一组路径，改标志时两处一起改。 */
const BIRD_PATHS = [
  'M3 17c4.5 0 8-2.5 9-8 1.5 3 4 4.5 9 4.5-2 4-5.5 6-10 6-3 0-5.5-.8-8-2.5z',
  'M12 9c0-2.5 1.5-4.5 4-5.5',
]

/**
 * 桌面端 preload 在品牌模式下暴露 `__DSH_PRODUCT_BRAND__ = 'yunsun'`；不设标记时保持上游图标。
 * @returns whether the renderer runs the Yunsun-branded desktop.
 */
export function yunsunBrandActive(): boolean {
  return (globalThis as { __DSH_PRODUCT_BRAND__?: unknown }).__DSH_PRODUCT_BRAND__ === 'yunsun'
}

/**
 * Render the decorative Yunsun running mark; CSS owns the pulse and honors reduced motion.
 * @returns the mark sized like the upstream running icon.
 */
export function YunsunRunningMark() {
  return (
    <span className={css.mark} aria-hidden="true">
      <svg width="100%" height="100%" viewBox="0 0 24 24" fill="none">
        {BIRD_PATHS.map(d => (
          <path key={d} d={d} stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </svg>
    </span>
  )
}
