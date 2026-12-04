import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { apiFetch } from '../lib/api'
import GameVideoAddForm from './GameVideoAddForm.vue'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

const A = 'https://www.youtube.com/watch?v=abcdefghijk'
const B = 'https://youtu.be/bbbbbbbbbbb'
const STUDIO = { path: '/team_a/games/5/studio' }
const mountForm = (videoUrls = []) =>
  mount(GameVideoAddForm, {
    props: { teamId: 1, gameId: 5, videoUrls, studioRoute: STUDIO },
    global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to.path"><slot /></a>' } } },
  })
const submit = async (wrapper, url, kind) => {
  await wrapper.get('#game-video-url').setValue(url)
  if (kind) await wrapper.get(`input[value="${kind}"]`).setValue()
  await wrapper.get('form').trigger('submit')
  await flushPromises()
}

describe('GameVideoAddForm', () => {
  beforeEach(() => apiFetch.mockReset())

  it('a highlight POSTs a whole-video clip with the caption as note', async () => {
    apiFetch.mockResolvedValue({ id: 9 })
    const wrapper = mountForm()
    await wrapper.get('#game-video-note').setValue(' סל ')
    await submit(wrapper, ` ${A} `)
    expect(apiFetch).toHaveBeenCalledWith('/teams/1/clips', {
      method: 'POST',
      body: { game_id: 5, source_url: A, is_highlight: true, note: 'סל' },
    })
    expect(wrapper.emitted('highlight')[0]).toEqual([{ id: 9 }])
  })

  it('footage rejects a non-YouTube link inline, with no request, and hides the caption field', async () => {
    const wrapper = mountForm()
    await wrapper.get('input[value="footage"]').setValue()
    expect(wrapper.find('#game-video-note').exists()).toBe(false)
    await submit(wrapper, 'https://vimeo.com/1')
    expect(wrapper.get('[role="alert"]').text()).toBe('רק קישורי YouTube')
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('a network failure shows the generic message, not the raw error', async () => {
    apiFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const wrapper = mountForm()
    expect(wrapper.get('label[for="game-video-url"]').text()).toBe('קישור')
    await submit(wrapper, A)
    expect(wrapper.get('[role="alert"]').text()).toBe('שגיאה בהוספת הסרטון, נסו שוב')
  })

  it('footage PUTs the appended list to video-urls and emits it', async () => {
    apiFetch.mockResolvedValue([A, B])
    const wrapper = mountForm([A])
    await submit(wrapper, B, 'footage')
    expect(apiFetch).toHaveBeenCalledWith('/teams/1/games/5/video-urls', { method: 'PUT', body: [A, B] })
    expect(wrapper.emitted('footage')[0]).toEqual([[A, B]])
  })

  it('an already-listed footage URL says so, with no request', async () => {
    const wrapper = mountForm([A])
    await submit(wrapper, 'https://youtu.be/abcdefghijk', 'footage')
    expect(wrapper.get('[role="alert"]').text()).toBe('הסרטון כבר ברשימת הצילומים')
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('a 422 shows the error and keeps the input', async () => {
    apiFetch.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 422 }))
    const wrapper = mountForm()
    await submit(wrapper, A)
    expect(wrapper.get('[role="alert"]').text()).toBe('קישור לא תקין')
    expect(wrapper.get('#game-video-url').element.value).toBe(A)
    expect(wrapper.emitted('highlight')).toBeUndefined()
  })

  it('links to the studio for advanced editing', () => {
    expect(mountForm().get('a').attributes('href')).toBe(STUDIO.path)
  })
})
