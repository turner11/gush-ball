import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FullGameVideo from './FullGameVideo.vue'
import VideoCard from './VideoCard.vue'

const YT = 'https://www.youtube.com/watch?v=abcdefghijk'
const A = { id: 1, source_url: YT, start: 600, end: 640, note: 'שלשה' } // 12.5% of 4800
const B = { id: 2, source_url: 'https://youtu.be/abcdefghijk', start: 1200, end: 1230, note: null }
const C = { id: 3, source_url: YT, start: 3000, end: null, note: 'סל' }
const OTHER = { id: 9, source_url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz', start: 100, end: 110, note: 'x' }

let players
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  players = []
  window.YT = {
    Player: class {
      constructor(el, opts) {
        this.opts = opts
        this.time = 0
        this.duration = 0
        this.getCurrentTime = () => this.time
        this.getDuration = () => this.duration
        this.seekTo = vi.fn()
        this.playVideo = vi.fn()
        this.pauseVideo = vi.fn()
        this.destroy = vi.fn()
        players.push(this)
      }
    },
  }
})
afterEach(() => {
  delete window.YT
  vi.useRealTimers()
})

const tick = async (ms = 250) => {
  vi.advanceTimersByTime(ms)
  await flushPromises()
}
// A mounted component whose player is ready, with the given duration.
async function setup(highlights = [A, B, C], duration = 4800) {
  const w = mount(FullGameVideo, { props: { url: YT, title: 'המשחק המלא', showTitle: false, highlights }, attachTo: document.body })
  await flushPromises()
  players[0].duration = duration
  players[0].opts.events.onReady({ target: players[0] })
  await tick()
  const bar = w.find('[data-test="bar"]')
  if (bar.exists()) {
    bar.element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 44 })
    bar.element.setPointerCapture = vi.fn()
  }
  return { w, bar, player: players[0] }
}
// jsdom has no PointerEvent (same trick as LineChart.spec.js): a plain event with the fields we read
const pointer = (w, type, init = {}) => {
  w.find('[data-test="bar"]').element.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { button: 0, isPrimary: true, pointerId: 1, ...init }))
  return w.vm.$nextTick()
}
const markers = (w) => w.findAll('[data-test="marker"]')
const thumbLeft = (w) => w.get('[data-test="thumb"]').element.style.left
const readout = (w) => w.get('[data-test="readout"]').text()

describe('FullGameVideo', () => {
  it('shows only the video until the duration is known, then the bar', async () => {
    const w = mount(FullGameVideo, { props: { url: YT, title: 't', highlights: [A, B, { ...C, end: null }] } })
    await flushPromises()
    expect(w.find('iframe').exists()).toBe(true)
    expect(w.find('[data-test="bar"]').exists()).toBe(false) // player not ready
    players[0].opts.events.onReady({ target: players[0] })
    await tick()
    expect(w.find('[data-test="bar"]').exists()).toBe(false) // duration 0
    players[0].duration = 4800
    await tick()
    expect(markers(w).map((m) => m.element.style.left)).toEqual(['12.5%', '25%', '62.5%'])
    expect(markers(w)).toHaveLength(3) // C has no end and still renders
    w.unmount()
  })

  it('shows no bar and starts no timer without highlights of this video', async () => {
    const { w, player } = await setup([OTHER, { ...A, source_url: null }])
    expect(w.find('[data-test="bar"]').exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(player.seekTo).not.toHaveBeenCalled()
    w.unmount()
  })

  it('shows just the video when the YouTube API fails to load', async () => {
    delete window.YT
    const w = mount(FullGameVideo, { props: { url: YT, title: 't', highlights: [A] } })
    document.head.querySelector('script[src*="iframe_api"]').onerror()
    await flushPromises()
    expect(w.find('iframe').exists()).toBe(true)
    expect(w.find('[data-test="bar"]').exists()).toBe(false)
    w.unmount()
  })

  it('activating a marker seeks to its start and plays', async () => {
    const { w, player } = await setup()
    await markers(w)[0].trigger('click')
    expect(player.seekTo).toHaveBeenLastCalledWith(600, true)
    expect(player.playVideo).toHaveBeenCalledTimes(1)
    await pointer(w, 'pointerdown', { clientX: 100 }) // a tap on the second marker (25% of 400px)
    await pointer(w, 'pointerup', { clientX: 100 })
    expect(player.seekTo).toHaveBeenLastCalledWith(1200, true)
    expect(player.playVideo).toHaveBeenCalledTimes(2)
    await tick(60000)
    expect(player.pauseVideo).not.toHaveBeenCalled() // plays on past the clip's end
    w.unmount()
  })

  it('next and previous move through the highlights and stop at the ends', async () => {
    const { w, player } = await setup()
    const next = w.get('[data-test="next"]')
    const prev = w.get('[data-test="prev"]')
    expect(prev.attributes('aria-disabled')).toBe('true')
    await next.trigger('click')
    await next.trigger('click') // getCurrentTime still says 0
    await next.trigger('click')
    expect(player.seekTo.mock.calls.map((c) => c[0])).toEqual([600, 1200, 3000])
    expect(next.attributes('aria-disabled')).toBe('true')
    await next.trigger('click')
    expect(player.seekTo).toHaveBeenCalledTimes(3)
    await prev.trigger('click') // just after a jump: one highlight back
    expect(player.seekTo).toHaveBeenLastCalledWith(1200, true)
    player.time = 1300
    await tick(2000)
    await prev.trigger('click') // later: restarts the current highlight
    expect(player.seekTo).toHaveBeenLastCalledWith(1200, true)
    await prev.trigger('click')
    expect(player.seekTo).toHaveBeenLastCalledWith(600, true)
    await prev.trigger('click')
    expect(prev.attributes('aria-disabled')).toBe('true')
    expect(player.seekTo).toHaveBeenCalledTimes(6)
    w.unmount()
  })

  it('a tap near a marker snaps to it; a far tap seeks to that point', async () => {
    const { w, player } = await setup()
    await pointer(w, 'pointerdown', { clientX: 52 })
    await pointer(w, 'pointerup', { clientX: 52 })
    expect(player.seekTo).toHaveBeenLastCalledWith(600, true)
    expect(player.playVideo).toHaveBeenCalledTimes(1)
    await pointer(w, 'pointerdown', { clientX: 200 })
    await pointer(w, 'pointerup', { clientX: 200 })
    expect(player.seekTo).toHaveBeenLastCalledWith(2400, true)
    expect(player.playVideo).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('dragging previews, then seeks once on release without snapping', async () => {
    const { w, player } = await setup()
    await pointer(w, 'pointerdown', { clientX: 100 })
    await pointer(w, 'pointermove', { clientX: 200 })
    expect(thumbLeft(w)).toBe('50%')
    await tick(5000) // polling must not fight the drag
    expect(thumbLeft(w)).toBe('50%')
    await pointer(w, 'pointerup', { clientX: 252 }) // near the marker at 250, but a drag does not snap
    expect(player.seekTo).toHaveBeenCalledTimes(1)
    expect(player.seekTo).toHaveBeenCalledWith(3024, true)
    expect(player.playVideo).not.toHaveBeenCalled()

    await pointer(w, 'pointerdown', { clientX: 100 })
    await pointer(w, 'pointermove', { clientX: 300 })
    await pointer(w, 'pointercancel')
    expect(player.seekTo).toHaveBeenCalledTimes(1)
    player.time = 10
    await tick(2000)
    expect(parseFloat(thumbLeft(w))).toBeCloseTo((10 / 4800) * 100, 3)
    w.unmount()
  })

  it('the slider is labelled, LTR and seeks from the keyboard', async () => {
    const { w, player } = await setup()
    expect(w.find('[dir="ltr"] [data-test="bar"]').exists()).toBe(true)
    const input = w.get('input[type="range"]')
    expect(input.attributes('aria-label')).toBe('ציר הזמן – המשחק המלא')
    expect(input.attributes('max')).toBe('4800')
    expect(input.attributes('aria-valuetext')).toBe('0:00 מתוך 1:20:00')
    input.element.value = '125'
    await input.trigger('input')
    expect(player.seekTo).toHaveBeenCalledWith(125, true)
    expect(player.playVideo).not.toHaveBeenCalled()
    expect(input.attributes('aria-valuetext')).toBe('2:05 מתוך 1:20:00')
    w.unmount()
  })

  it("hover or focus shows the marker's time and caption", async () => {
    const { w } = await setup()
    expect(readout(w)).toContain('הסימונים על הסרגל')
    await pointer(w, 'pointermove', { clientX: 50 })
    expect(readout(w)).toContain('היילייט 10:00 · שלשה')
    await pointer(w, 'pointerleave')
    expect(readout(w)).toContain('הסימונים על הסרגל')
    await markers(w)[1].trigger('focus')
    expect(readout(w)).toContain('היילייט 20:00')
    expect(readout(w)).not.toContain('·')
    expect(markers(w)[1].attributes('aria-label')).toBe('היילייט בזמן 20:00')
    expect(markers(w)[0].attributes('aria-label')).toBe('היילייט בזמן 10:00: שלשה')
    await markers(w)[1].trigger('blur')
    expect(readout(w)).toContain('הסימונים על הסרגל')
    w.unmount()
  })

  it('dragging off a hovered marker drops its label', async () => {
    const { w } = await setup()
    await pointer(w, 'pointermove', { clientX: 50 })
    expect(readout(w)).toContain('שלשה')
    await pointer(w, 'pointerdown', { clientX: 50 })
    await pointer(w, 'pointermove', { clientX: 100 })
    expect(readout(w)).not.toContain('שלשה')
    w.unmount()
  })

  it('ignores a second finger, and cancels a press whose pointerup was lost', async () => {
    const { w, player } = await setup()
    await pointer(w, 'pointerdown', { clientX: 200, isPrimary: false })
    await pointer(w, 'pointerup', { clientX: 200 })
    expect(player.seekTo).not.toHaveBeenCalled()
    await pointer(w, 'pointerdown', { clientX: 100 })
    await pointer(w, 'pointermove', { clientX: 300, buttons: 0 }) // released elsewhere: a hover, not a drag
    await pointer(w, 'pointerup', { clientX: 300 })
    expect(player.seekTo).not.toHaveBeenCalled()
    w.unmount()
  })

  it('a pinch on the bar never seeks', async () => {
    const { w, player } = await setup()
    const second = { isPrimary: false, pointerId: 2 }
    await pointer(w, 'pointerdown', { clientX: 150 })
    await pointer(w, 'pointerdown', { clientX: 250, ...second })
    await pointer(w, 'pointermove', { clientX: 300, ...second })
    await pointer(w, 'pointerup', { clientX: 300, ...second })
    await pointer(w, 'pointerup', { clientX: 150 })
    expect(player.seekTo).not.toHaveBeenCalled()
    w.unmount()
  })

  it('markers follow the highlights prop', async () => {
    const { w } = await setup()
    await w.setProps({ highlights: [A, B, C, { id: 4, source_url: YT, start: 100, end: 120, note: 'חדש' }] })
    expect(markers(w)).toHaveLength(4)
    await markers(w)[3].trigger('focus') // C, pointed at
    expect(readout(w)).toContain('סל')
    await w.setProps({ highlights: [A, B] })
    expect(markers(w)).toHaveLength(2)
    expect(readout(w)).not.toContain('סל')
    await w.setProps({ highlights: [] })
    expect(w.find('[data-test="bar"]').exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    w.unmount()
  })

  it('starting the full game pauses a playing card and the reverse; unmount clears the timer', async () => {
    const Both = { components: { FullGameVideo, VideoCard }, setup: () => ({ YT, A }), template: '<div><FullGameVideo :url="YT" title="t" :highlights="[A]" /><VideoCard :video="{ url: \'https://youtu.be/other\', title: \'c\' }" /></div>' }
    const w = mount(Both)
    await flushPromises()
    const [full, card] = players
    full.duration = 4800
    full.opts.events.onReady({ target: full })
    await tick()
    full.opts.events.onStateChange({ data: 1, target: full })
    card.opts.events.onStateChange({ data: 1, target: card })
    expect(full.pauseVideo).toHaveBeenCalledTimes(1)
    full.opts.events.onStateChange({ data: 1, target: full })
    expect(card.pauseVideo).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)
    w.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
