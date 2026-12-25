import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ShareClipButton from './ShareClipButton.vue'

const stub = (name, value) => Object.defineProperty(navigator, name, { value, configurable: true })
const mountIt = (props = {}) => mount(ShareClipButton, { props: { clipId: 7, label: 'שיתוף היילייט 1', ...props } })
const click = async (w) => {
  await w.get('button').trigger('click')
  await flushPromises()
}
const status = (w) => w.get('[aria-live="polite"]').text()

describe('ShareClipButton', () => {
  beforeEach(() => history.replaceState({}, '', '/team_a/games/5?x=1#post-2'))
  afterEach(() => {
    delete navigator.share
    delete navigator.clipboard
  })

  it('shares the page url with only ?clip=', async () => {
    const share = vi.fn().mockResolvedValue()
    const writeText = vi.fn()
    stub('share', share)
    stub('clipboard', { writeText })
    const w = mountIt()
    await click(w)
    expect(share).toHaveBeenCalledWith({ url: `${location.origin}/team_a/games/5?clip=7` })
    expect(writeText).not.toHaveBeenCalled()
    expect(status(w)).toBe('')
    expect(w.get('button').attributes('aria-label')).toBe('שיתוף היילייט 1')
  })

  it('a cancelled share sheet copies nothing and shows nothing', async () => {
    const writeText = vi.fn()
    stub('share', vi.fn().mockRejectedValue(new DOMException('cancelled', 'AbortError')))
    stub('clipboard', { writeText })
    const w = mountIt()
    await click(w)
    expect(writeText).not.toHaveBeenCalled()
    expect(status(w)).toBe('')
  })

  it('without navigator.share it copies and says so', async () => {
    const writeText = vi.fn().mockResolvedValue()
    stub('clipboard', { writeText })
    const w = mountIt()
    await click(w)
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/team_a/games/5?clip=7`)
    expect(status(w)).toBe('הקישור הועתק')
  })

  it('a failed share falls back to copying', async () => {
    const writeText = vi.fn().mockResolvedValue()
    stub('share', vi.fn().mockRejectedValue(new DOMException('no', 'NotAllowedError')))
    stub('clipboard', { writeText })
    const w = mountIt()
    await click(w)
    expect(writeText).toHaveBeenCalledOnce()
    expect(status(w)).toBe('הקישור הועתק')
  })

  it('without a clipboard it shows the link', async () => {
    stub('clipboard', undefined)
    const w = mountIt()
    await click(w)
    expect(status(w)).toContain('לא ניתן להעתיק, העתיקו ידנית:')
    expect(w.get('code').text()).toBe(`${location.origin}/team_a/games/5?clip=7`)
  })

  it('another clip clears the message', async () => {
    stub('clipboard', { writeText: vi.fn().mockResolvedValue() })
    const w = mountIt()
    await click(w)
    expect(status(w)).toBe('הקישור הועתק')
    await w.setProps({ clipId: 8 })
    expect(status(w)).toBe('')
  })
})
