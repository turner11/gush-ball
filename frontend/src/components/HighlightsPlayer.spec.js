import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'

import { apiFetch } from '../lib/api'
import GameHighlightCaption from './GameHighlightCaption.vue'

import HighlightsPlayer from './HighlightsPlayer.vue'

const yt = (id, extra = {}) => ({ id: 0, game_id: 1, source_url: `https://www.youtube.com/watch?v=${id.padEnd(11, 'x')}`, start: null, end: null, section: null, note: null, player_ids: [], ...extra })

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

let players
beforeEach(() => {
  players = []
  window.YT = {
    Player: class {
      constructor(el, opts) {
        this.opts = opts
        this.pauseVideo = vi.fn()
        this.cueVideoById = vi.fn()
        this.loadVideoById = vi.fn()
        this.destroy = vi.fn()
        players.push(this)
      }
    },
  }
})
afterEach(() => {
  delete window.YT
})

async function mountIt(groups, options = {}) {
  const wrapper = mount(HighlightsPlayer, { props: { groups }, attachTo: document.body, ...options })
  await flushPromises()
  if (players[0]) players[0].opts.events.onReady({ target: players[0] })
  return wrapper
}
const state = (data) => players[0].opts.events.onStateChange({ data, target: players[0] })
const play = () => state(1)
const end = async () => {
  state(0)
  await flushPromises()
}
const rows = (w) => w.findAll('ul button')
const current = (w) => w.get('[aria-current="true"]')

describe('HighlightsPlayer', () => {
  it('many clips, one iframe; clicking a row plays it and moves aria-current', async () => {
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1, note: 'ראשון' }), yt('b', { id: 2, note: 'שני' }), yt('c', { id: 3, note: 'שלישי' })] }])
    expect(w.findAll('iframe')).toHaveLength(1)
    expect(current(w).text()).toContain('ראשון')
    await rows(w)[2].trigger('click')
    expect(players[0].loadVideoById).toHaveBeenCalledWith({ videoId: 'cxxxxxxxxxx', startSeconds: 0 })
    expect(current(w).text()).toContain('שלישי')
    w.unmount()
  })

  it('when a clip ends the next loads with its start/end, across groups', async () => {
    const w = await mountIt([
      { section: 'א', clips: [yt('a', { id: 1, start: 1, end: 5 })] },
      { section: 'ב', clips: [yt('b', { id: 2, start: 10, end: 20 })] },
    ])
    play()
    await end()
    expect(players[0].loadVideoById).toHaveBeenCalledWith({ videoId: 'bxxxxxxxxxx', startSeconds: 10, endSeconds: 20 })
    expect(rows(w)[1].attributes('aria-current')).toBe('true')
    w.unmount()
  })

  it('a briefing does not advance when a clip ends', async () => {
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('b', { id: 2 })] }], { props: { groups: [{ section: null, clips: [yt('a', { id: 1 }), yt('b', { id: 2 })] }], list: 'briefing' } })
    play()
    await end()
    expect(players[0].loadVideoById).not.toHaveBeenCalled()
    expect(rows(w)[0].attributes('aria-current')).toBe('true')
    w.unmount()
  })

  it('a briefing uses briefing ids and wording', async () => {
    const groups = [{ section: null, clips: [yt('a', { id: 1 }), { ...yt('a', { id: 2 }), source_url: null, note: 'הערה' }, { ...yt('a', { id: 3 }), source_url: null }] }]
    const w = await mountIt(groups, { props: { groups, list: 'briefing' } })
    expect(w.find('#briefing-1').exists()).toBe(true)
    expect(w.find('#briefing-3').exists()).toBe(true)
    expect(w.find('[id^="highlight-"]').exists()).toBe(false)
    expect(rows(w)[0].text()).toContain('קטע 1')
    expect(w.find('[aria-label="שיתוף קטע 1"]').exists()).toBe(true)
    w.unmount()
  })

  it('after the last clip the first is cued and nothing plays', async () => {
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('b', { id: 2 })] }])
    await rows(w)[1].trigger('click')
    players[0].loadVideoById.mockClear()
    play()
    await end()
    expect(players[0].loadVideoById).not.toHaveBeenCalled()
    expect(players[0].cueVideoById).toHaveBeenCalledWith({ videoId: 'axxxxxxxxxx', startSeconds: 0 })
    expect(rows(w)[0].attributes('aria-current')).toBe('true')
    w.unmount()
  })

  it('the advance skips non-YouTube and text clips, which stay in the list', async () => {
    const w = await mountIt([
      { section: null, clips: [yt('a', { id: 1 }), yt('v', { id: 2, source_url: 'https://vimeo.com/1', note: 'וימאו' }), yt('t', { id: 3, source_url: null, note: 'טקסט' }), yt('b', { id: 4 })] },
    ])
    play()
    await end()
    expect(players[0].loadVideoById).toHaveBeenCalledWith({ videoId: 'bxxxxxxxxxx', startSeconds: 0 })
    const link = w.get('a[href="https://vimeo.com/1"]')
    expect(link.attributes('target')).toBe('_blank')
    expect(w.text()).toContain('טקסט')
    w.unmount()
  })

  it('an open caption form holds the advance; closing it continues', async () => {
    let hold
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('b', { id: 2 })] }], { slots: { note: (props) => ((hold = props.hold), h('i')) } })
    hold(true)
    play()
    await end()
    expect(players[0].loadVideoById).not.toHaveBeenCalled()
    hold(false)
    await flushPromises()
    expect(players[0].loadVideoById).toHaveBeenCalledWith({ videoId: 'bxxxxxxxxxx', startSeconds: 0 })
    w.unmount()
  })

  it('replaying while held, then closing, does not cut the replay', async () => {
    let hold
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('b', { id: 2 })] }], { slots: { note: (props) => ((hold = props.hold), h('i')) } })
    hold(true)
    play()
    await end()
    play() // the visitor replayed
    hold(false)
    await flushPromises()
    expect(players[0].loadVideoById).not.toHaveBeenCalled()
    w.unmount()
  })

  it('a single highlight has no list', async () => {
    const w = await mountIt([{ section: 'שלשה', clips: [yt('a', { id: 1 })] }])
    expect(rows(w)).toHaveLength(0)
    expect(w.get('h3').text()).toBe('שלשה')
    expect(w.findAll('iframe')).toHaveLength(1)
    w.unmount()
  })

  it('removing the selected clip selects its neighbour, cued', async () => {
    const clips = [yt('a', { id: 1, note: 'א' }), yt('b', { id: 2, note: 'ב' }), yt('c', { id: 3, note: 'ג' })]
    const w = await mountIt([{ section: null, clips }])
    await rows(w)[1].trigger('click')
    await w.setProps({ groups: [{ section: null, clips: [clips[0], clips[2]] }] })
    await flushPromises()
    expect(current(w).text()).toContain('ג')
    expect(players[0].cueVideoById).toHaveBeenLastCalledWith({ videoId: 'cxxxxxxxxxx', startSeconds: 0 })
    w.unmount()
  })

  it('an advance from inside the note slot moves focus to the current row', async () => {
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('b', { id: 2 })] }], { slots: { note: () => h('button', { id: 'in-note' }, 'edit') } })
    w.get('#in-note').element.focus()
    play()
    await end()
    expect(document.activeElement).toBe(rows(w)[1].element)
    w.unmount()
  })

  it('a non-playable clip shows the note slot in its own row, without holding the advance', async () => {
    let hold
    const slots = { note: (props) => h('span', { 'data-test': `slot-${props.clip.id}` }, ((hold = props.hold), 'x')) }
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('v', { id: 2, source_url: 'https://vimeo.com/1' }), yt('b', { id: 3 })] }], { slots })
    expect(w.find('[data-test="slot-2"]').exists()).toBe(true)
    // the last-rendered slot belongs to the vimeo row: holding there must not stop the advance of the playable clip
    hold(true)
    play()
    await end()
    expect(players[0].loadVideoById).toHaveBeenCalledWith({ videoId: 'bxxxxxxxxxx', startSeconds: 0 })
    w.unmount()
  })

  it('an external link row shows its start time', async () => {
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('v', { id: 2, source_url: 'https://vimeo.com/1', start: 65 })] }])
    expect(w.get('a[href="https://vimeo.com/1"]').text()).toContain('1:05')
    w.unmount()
  })

  it('saving a caption after its clip ended advances and focuses the current row', async () => {
    apiFetch.mockResolvedValue({ id: 1, note: 'חדש' })
    const slots = {
      note: ({ clip, number, hold }) =>
        h(GameHighlightCaption, { key: clip.id, clip, number, teamId: 1, studioRoute: { path: '/x' }, onEditing: hold }),
    }
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1, note: 'ישן' }), yt('b', { id: 2, note: 'שני' })] }], {
      slots,
      global: { stubs: { RouterLink: true } },
    })
    await w.findAll('button').find((b) => b.text() === 'עריכת כיתוב').trigger('click')
    play()
    await end()
    expect(players[0].loadVideoById).not.toHaveBeenCalled()
    await w.get('textarea').setValue('חדש')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(players[0].loadVideoById).toHaveBeenCalledWith({ videoId: 'bxxxxxxxxxx', startSeconds: 0 })
    expect(document.activeElement).toBe(rows(w)[1].element)
    w.unmount()
  })

  it('does not move focus out of the note when the next clip is the same one', async () => {
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('v', { id: 2, source_url: 'https://vimeo.com/1' })] }], {
      slots: { note: () => h('button', { id: 'in-note' }, 'edit') },
    })
    w.get('#in-note').element.focus()
    play()
    await end()
    expect(document.activeElement).toBe(w.get('#in-note').element)
    w.unmount()
  })

  it('linkedId starts on that clip, cued', async () => {
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 1 }), yt('b', { id: 2 }), yt('c', { id: 3 })] }], { props: { groups: [{ section: null, clips: [yt('a', { id: 1 }), yt('b', { id: 2 }), yt('c', { id: 3 })] }], linkedId: 3 } })
    expect(w.get('iframe').attributes('src')).toContain('cxxxxxxxxxx')
    expect(current(w).text()).toContain('היילייט 3')
    expect(players[0].loadVideoById).not.toHaveBeenCalled()
    w.unmount()
  })

  it('a changed linkedId cues the clip; a later row click is not undone by new groups', async () => {
    const clips = [yt('a', { id: 1 }), yt('b', { id: 2 }), yt('c', { id: 3 })]
    const w = await mountIt([{ section: null, clips }])
    await w.setProps({ linkedId: 2 })
    expect(players[0].cueVideoById).toHaveBeenLastCalledWith({ videoId: 'bxxxxxxxxxx', startSeconds: 0 })
    expect(players[0].loadVideoById).not.toHaveBeenCalled()
    expect(rows(w)[1].attributes('aria-current')).toBe('true')
    await rows(w)[2].trigger('click')
    await w.setProps({ groups: [{ section: null, clips: [...clips] }] })
    expect(rows(w)[2].attributes('aria-current')).toBe('true')
    w.unmount()
  })

  it('the share button follows the current clip', async () => {
    history.replaceState({}, '', '/players/3')
    const w = await mountIt([{ section: null, clips: [yt('a', { id: 11 }), yt('b', { id: 12 })] }])
    const share = () => w.getComponent({ name: 'ShareClipButton' })
    expect(share().props('clipId')).toBe(11)
    expect(share().get('button').attributes('aria-label')).toBe('שיתוף היילייט 1')
    await rows(w)[1].trigger('click')
    expect(share().props('clipId')).toBe(12)
    expect(share().get('button').attributes('aria-label')).toBe('שיתוף היילייט 2')
    expect(w.get('#highlight-12').attributes('tabindex')).toBe('-1')
    w.unmount()
  })

  it('a clip that cannot play has its own share button and is marked when linked', async () => {
    const groups = [{ section: null, clips: [yt('a', { id: 1 }), yt('v', { id: 2, source_url: 'https://vimeo.com/1' })] }]
    const w = await mountIt(groups, { props: { groups, linkedId: 2 } })
    const own = w.get('#highlight-2')
    expect(own.classes()).toContain('ring-2')
    expect(own.attributes('aria-current')).toBeUndefined()
    expect(own.getComponent({ name: 'ShareClipButton' }).props('clipId')).toBe(2)
    expect(current(w).text()).toContain('היילייט 1')
    w.unmount()
  })
})
