import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const DATA = { current_season: 2026, leagues: [{ id: 1, name: 'ליגת חברים', season: 2026 }] }

function mockFetch(handlers) {
  global.fetch = vi.fn((url, options = {}) => {
    const handler = handlers[`${options.method || 'GET'} ${url}`]
    if (!handler) return Promise.reject(new Error(`Unhandled fetch: ${options.method || 'GET'} ${url}`))
    return Promise.resolve(handler(options))
  })
}

const jsonRes = (body, status = 200) => ({ ok: true, status, json: async () => body })
const errRes = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) })

describe('AdminManualLeaguesView', () => {
  let router

  beforeEach(async () => {
    vi.resetModules()
    router = createRouter({ history: createWebHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<div/>' } }] })
    router.push('/admin/leagues')
    await router.isReady()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  async function mountView() {
    const { default: View } = await import('./AdminManualLeaguesView.vue')
    const wrapper = mount(View, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }

  it('lists leagues and creates one with the prefilled season', async () => {
    let body
    mockFetch({
      'GET /api/manual-leagues': () => jsonRes(DATA),
      'POST /api/manual-leagues': (options) => {
        body = JSON.parse(options.body)
        return jsonRes({ id: 2, ...body }, 201)
      },
    })
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('ליגת חברים')
    expect(wrapper.text()).toContain('2026-27')
    expect(wrapper.find('#league-season').element.value).toBe('2026')

    await wrapper.find('#league-name').setValue('ליגה חדשה')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(body).toEqual({ name: 'ליגה חדשה', season: 2026 })
  })

  it('renames through PATCH and shows the new name', async () => {
    let list = DATA
    let body
    mockFetch({
      'GET /api/manual-leagues': () => jsonRes(list),
      'PATCH /api/manual-leagues/1': (options) => {
        body = JSON.parse(options.body)
        list = { ...DATA, leagues: [{ id: 1, ...body }] }
        return jsonRes(list.leagues[0])
      },
    })
    const wrapper = await mountView()
    await wrapper.findAll('button').find((b) => b.text() === 'עריכה').trigger('click')
    await wrapper.find('#league-name').setValue('שם חדש')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(body).toEqual({ name: 'שם חדש', season: 2026 })
    expect(wrapper.text()).toContain('שם חדש')
  })

  it("shows the server's message when deleting is refused with 409", async () => {
    mockFetch({
      'GET /api/manual-leagues': () => jsonRes(DATA),
      'DELETE /api/manual-leagues/1': () => errRes(409, 'הליגה משויכת לקבוצות: קבוצה א'),
    })
    const wrapper = await mountView()
    await wrapper.findAll('button').find((b) => b.text() === 'מחיקה').trigger('click')
    const confirm = new DOMWrapper(document.body).findAll('[role="alertdialog"] button').find((b) => b.text() === 'מחיקה')
    await confirm.trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="alert"]').text()).toContain('קבוצה א')
    expect(wrapper.text()).toContain('ליגת חברים')
  })

  it('shows an empty state', async () => {
    mockFetch({ 'GET /api/manual-leagues': () => jsonRes({ current_season: 2026, leagues: [] }) })
    expect((await mountView()).find('.empty-state').text()).toContain('אין ליגות ידניות')
  })

  it('shows a load error and retries', async () => {
    let calls = 0
    mockFetch({ 'GET /api/manual-leagues': () => (++calls === 1 ? errRes(500, 'x') : jsonRes(DATA)) })
    const wrapper = await mountView()
    expect(wrapper.find('[role="alert"]').text()).toContain('שגיאה בטעינת')
    await wrapper.findAll('button').find((b) => b.text() === 'נסו שוב').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('ליגת חברים')
    expect(wrapper.find('#league-season').element.value).toBe('2026')
  })

  it('cancel clears a stale form error', async () => {
    mockFetch({ 'GET /api/manual-leagues': () => jsonRes(DATA), 'PATCH /api/manual-leagues/1': () => errRes(409, 'כבר קיימת ליגה') })
    const wrapper = await mountView()
    await wrapper.findAll('button').find((b) => b.text() === 'עריכה').trigger('click')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('form [role="alert"]').exists()).toBe(true)
    await wrapper.findAll('button').find((b) => b.text() === 'ביטול').trigger('click')
    expect(wrapper.find('form [role="alert"]').exists()).toBe(false)
  })

  it('tells an admin without a club grant, and fetches nothing', async () => {
    mockFetch({ 'GET /api/auth/me': () => jsonRes({ id: 2, team_id: 1, team_ids: [1], clubs: [] }) })
    await (await import('../composables/useAuth')).useAuth().checkSession()
    const wrapper = await mountView()
    expect(wrapper.find('.empty-state').text()).toContain('מנהל מועדון')
    expect(global.fetch).not.toHaveBeenCalledWith('/api/manual-leagues', expect.anything())
  })
})
