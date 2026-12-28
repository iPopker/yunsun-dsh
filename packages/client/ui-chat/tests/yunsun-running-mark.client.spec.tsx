// @vitest-environment jsdom
// [yunsun] 品牌：等待图标在品牌模式下是云隼标志；不设标记时保持上游鲸鱼。
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { RunningWhaleTail } from '../src/client/chat/RunningWhaleTail.tsx'

const brandFlag = globalThis as { __DSH_PRODUCT_BRAND__?: unknown }

afterEach(() => {
  cleanup()
  delete brandFlag.__DSH_PRODUCT_BRAND__
})

it('品牌模式下用云隼标志替换鲸鱼', () => {
  const upstream = render(<RunningWhaleTail />).container
  expect(upstream.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 16 16')
  cleanup()

  brandFlag.__DSH_PRODUCT_BRAND__ = 'yunsun'
  const branded = render(<RunningWhaleTail />).container
  expect(branded.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  expect(branded.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 24 24')
  expect(branded.querySelectorAll('[class*="runningWhale"]')).toHaveLength(0)
})
