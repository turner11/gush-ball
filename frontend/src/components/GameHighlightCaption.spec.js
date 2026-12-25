import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { apiFetch } from '../lib/api'
import GameHighlightCaption from './GameHighlightCaption.vue'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

const CLIP = { id: 7, note: 'מהפינה' }
const mountIt = (extra = {}) =>
  mount(GameHighlightCaption, {
    props: { clip: CLIP, number: 2, teamId: 1, studioRoute: { path: '/team_a/games/5/studio' }, ...extra },
    global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="`${to.path}?clip=${to.query.clip}`"><slot /></a>' } } },
  })
const button = (wrapper, text) => wrapper.findAll('button').find((b) => b.text() === text)

describe('GameHighlightCaption', () => {
  beforeEach(() => apiFetch.mockReset())

  it('editing the caption PATCHes only note and emits updated', async () => {
    apiFetch.mockResolvedValue({ id: 7, note: 'חדש' })
    const wrapper = mountIt()
    await button(wrapper, 'עריכת כיתוב').trigger('click')
    await wrapper.get('textarea').setValue(' חדש ')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/teams/1/clips/7', { method: 'PATCH', body: { note: 'חדש' } })
    expect(wrapper.emitted('updated')[0]).toEqual([{ id: 7, note: 'חדש' }])
  })

  it('remove PATCHes only is_highlight false and emits removed', async () => {
    apiFetch.mockResolvedValue({})
    const wrapper = mountIt()
    await button(wrapper, 'הסרה מההיילייטס').trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/teams/1/clips/7', { method: 'PATCH', body: { is_highlight: false } })
    expect(wrapper.emitted('removed')[0]).toEqual([7])
  })

  it('buttons carry the clip number and focus returns to the edit button after cancel', async () => {
    const wrapper = mount(GameHighlightCaption, {
      props: { clip: CLIP, number: 2, teamId: 1, studioRoute: { path: '/x' } },
      global: { stubs: { RouterLink: true } },
      attachTo: document.body,
    })
    expect(wrapper.get('[aria-label="הסרת סרטון 2 מההיילייטס"]').exists()).toBe(true)
    await wrapper.get('[aria-label="עריכת כיתוב לסרטון 2"]').trigger('click')
    await button(wrapper, 'ביטול').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[aria-label="עריכת כיתוב לסרטון 2"]').element)
    wrapper.unmount()
  })

  it('emits editing when the form opens, closes and unmounts', async () => {
    const onEditing = vi.fn()
    const wrapper = mountIt({ onEditing })
    await button(wrapper, 'עריכת כיתוב').trigger('click')
    await button(wrapper, 'ביטול').trigger('click')
    await button(wrapper, 'עריכת כיתוב').trigger('click')
    wrapper.unmount()
    expect(onEditing.mock.calls).toEqual([[true], [false], [true], [false]])
  })

  it('the studio link selects this clip', () => {
    expect(mountIt().get('a').attributes('href')).toBe('/team_a/games/5/studio?clip=7')
  })

  it('removable=false hides only the remove button', () => {
    const wrapper = mountIt({ removable: false })
    expect(button(wrapper, 'הסרה מההיילייטס')).toBeUndefined()
    expect(button(wrapper, 'עריכת כיתוב')).toBeDefined()
    expect(wrapper.get('a').text()).toBe('בסטודיו')
  })

  it('a failed save keeps the form open with the typed text', async () => {
    // Once: beforeEach returns the mock, which vitest calls again as a teardown
    apiFetch.mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 500 }))
    const wrapper = mountIt()
    await button(wrapper, 'עריכת כיתוב').trigger('click')
    await wrapper.get('textarea').setValue('טיוטה')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('textarea').element.value).toBe('טיוטה')
    expect(wrapper.get('[role="alert"]').exists()).toBe(true)
    expect(wrapper.emitted('updated')).toBeUndefined()
    wrapper.unmount()
  })

  it('shows and saves a multi-line note with its line break intact', async () => {
    apiFetch.mockResolvedValue({ id: 7, note: 'א\nב' })
    const wrapper = mountIt({ clip: { id: 7, note: 'א\nב' } })
    expect(wrapper.get('p').element.textContent).toBe('א\nב')
    await button(wrapper, 'עריכת כיתוב').trigger('click')
    expect(wrapper.get('textarea').element.value).toBe('א\nב')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/teams/1/clips/7', { method: 'PATCH', body: { note: 'א\nב' } })
  })
})
