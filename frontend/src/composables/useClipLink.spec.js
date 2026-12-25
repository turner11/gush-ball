import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRouter, createWebHistory } from 'vue-router'

import { useClipLink } from './useClipLink'

describe('useClipLink', () => {
  let observer
  afterEach(() => {
    delete Element.prototype.scrollIntoView
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('without scroll anchoring the clip is held in place until the visitor acts', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    vi.stubGlobal('CSS', { supports: () => false }) // no scroll anchoring
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) {
        this.callback = callback
        this.disconnect = vi.fn()
        observer = this
      }
      observe() {}
    })
    const router = createRouter({ history: createWebHistory(), routes: [{ path: '/x', component: { template: '<div/>' } }] })
    router.push('/x?clip=7')
    await router.isReady()
    const Page = {
      template: '<details><div id="briefing-7" tabindex="-1" /></details>',
      setup() {
        useClipLink(() => ({ highlights: [], briefing: [{ id: 7 }] }))
      },
    }
    const w = mount(Page, { attachTo: document.body, global: { plugins: [router] } })
    await flushPromises()
    const scroll = Element.prototype.scrollIntoView
    expect(scroll).toHaveBeenCalledTimes(1)

    observer.callback() // the page above grew
    expect(scroll).toHaveBeenCalledTimes(2)

    expect(observer.disconnect).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('pointerdown')) // the visitor took over: no more scrolling for them
    expect(observer.disconnect).toHaveBeenCalledOnce()
    w.unmount()
  })
})
