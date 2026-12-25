import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import VideoClips from './VideoClips.vue'

const clip = (fields) => ({ id: 1, source_url: null, start: null, end: null, section: null, note: null, ...fields })
const yt = (id) => `https://youtu.be/${id}aaaaaaaaaa`.slice(0, 28)

describe('VideoClips', () => {
  it('groups clips by section: a lone video keeps its card title, several get a heading', () => {
    const wrapper = mount(VideoClips, {
      props: {
        clips: [
          clip({ id: 1, section: 'סל', source_url: yt('a') }),
          clip({ id: 2, section: 'הגנה', source_url: yt('b') }),
          clip({ id: 3, section: 'הגנה', source_url: yt('c') }),
        ],
      },
    })
    expect(wrapper.findAll('iframe').map((f) => f.attributes('title'))).toEqual(['סל', 'הגנה 1', 'הגנה 2'])
    expect(wrapper.findAll('h3').map((h) => h.text())).toEqual(['סל', 'הגנה'])
  })

  it('shows a clip note under its video, in full', () => {
    const wrapper = mount(VideoClips, { props: { clips: [clip({ section: 'x', source_url: yt('a'), note: 'שימו לב\nלחסימה' })] } })
    expect(wrapper.get('p.whitespace-pre-line').text()).toContain('שימו לב')
    expect(wrapper.get('article').text()).not.toContain('שימו לב')
  })

  it('renders a text note without a video', () => {
    const wrapper = mount(VideoClips, { props: { clips: [clip({ section: 'הערות', note: 'טקסט חופשי' })] } })
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.text()).toContain('הערות')
    expect(wrapper.text()).toContain('טקסט חופשי')
  })

  it('renders a non-YouTube clip as a link card', () => {
    const wrapper = mount(VideoClips, { props: { clips: [clip({ section: 'וימאו', source_url: 'https://vimeo.com/1' })] } })
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.get('a').attributes('href')).toBe('https://vimeo.com/1')
  })

  it('every clip can be shared and the linked one is marked', () => {
    const wrapper = mount(VideoClips, {
      props: {
        linkedId: 3,
        clips: [
          clip({ id: 1, section: 'סל', source_url: yt('a') }),
          clip({ id: 2, section: 'הגנה', source_url: yt('b') }),
          clip({ id: 3, section: 'הגנה', source_url: yt('c') }),
          clip({ id: 4, section: 'הערות', note: 'טקסט' }),
        ],
      },
    })
    const buttons = wrapper.findAllComponents({ name: 'ShareClipButton' })
    expect(buttons.map((b) => b.props('clipId'))).toEqual([1, 2, 3, 4])
    expect(buttons.map((b) => b.get('button').attributes('aria-label'))).toEqual(['שיתוף סל', 'שיתוף הגנה 1', 'שיתוף הגנה 2', 'שיתוף הערות'])
    const el = (id) => wrapper.get(`#briefing-${id}`)
    expect(el(3).attributes('tabindex')).toBe('-1')
    expect(el(3).classes()).toContain('ring-2')
    for (const id of [1, 2, 4]) expect(el(id).classes()).not.toContain('ring-2')
  })

  it('focus on a button does not enlarge its video when the window blurs', async () => {
    const wrapper = mount(VideoClips, {
      attachTo: document.body,
      props: { clips: [clip({ id: 1, section: 'א', source_url: yt('a') }), clip({ id: 2, section: 'א', source_url: yt('b') })] },
    })
    const cells = wrapper.findAll('[data-video-key]')
    cells[1].get('button').element.focus()
    window.dispatchEvent(new Event('blur'))
    await flushPromises()
    expect(cells[1].classes()).not.toContain('sm:col-span-full')
    wrapper.unmount() // stops the blur poll
  })
})
