import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRouter, createWebHistory } from 'vue-router'

import { useClipLink } from './useClipLink'

describe('useClipLink', () => {
  let observer
  afterEach(() => {
    delete Element.prototype.scrollIntoView
    delete window.ResizeObserver
    document.body.innerHTML = ''
  })

  it('without scroll anchoring the clip is held in place until the visitor acts', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    window.ResizeObserver = class {
      constructor(callback) {
        this.callback = callback
        this.disconnect = vi.fn()
        observer = this
      }
      observe() {}
    }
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

    window.dispatchEvent(new Event('pointerdown'))
    expect(observer.disconnect).toHaveBeenCalled()
    observer.callback()
    expect(scroll).toHaveBeenCalledTimes(2)
    w.unmount()
  })
})
