import { flushPromises, mount } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TEAM = {
  id: 1,
  name: 'קבוצה א',
  name_en: 'Team A',
  slug: 'team-a',
  primary_color: '#ff0000',
  secondary_color: null,
  background: 'hoop-1',
  logo_url: null,
  home_court_address: 'אולם הספורט',
  facebook_url: 'https://www.facebook.com/gushclub',
  instagram_url: null,
  youtube_url: null,
  tiktok_url: null,
  twitter_url: null,
  ibasketball_team_url: null,
  ibasketball_league_url: 'https://ibasketball.co.il/league/1',
  club: null,
  about: 'טקסט',
  about_en: null,
}

function mockFetch(handlers) {
  global.fetch = vi.fn((url, options = {}) => {
    const key = `${options.method || 'GET'} ${url}`
    const handler = handlers[key]
    if (!handler) return Promise.reject(new Error(`Unhandled fetch: ${key}`))
    return Promise.resolve(handler(options))
  })
}

function jsonRes(body, status = 200) {
  return { ok: true, status, json: async () => body }
}

const CONTENT_HANDLERS = Object.fromEntries(
  ['links', 'videos', 'images', 'posts', 'plays', 'players', 'admins'].map((r) => [`GET /api/teams/1/${r}`, () => jsonRes([])]),
)

const LEAGUES = {
  current_season: 2026,
  leagues: [
    { id: 5, name: 'ליגת חברים', season: 2026 },
    { id: 4, name: 'ליגה ישנה', season: 2025 },
  ],
}
CONTENT_HANDLERS['GET /api/manual-leagues'] = () => jsonRes(LEAGUES)

describe('AdminTeamEditView', () => {
  let router

  beforeEach(async () => {
    vi.resetModules()
    router = createRouter({
      history: createWebHistory(),
      routes: [
        { path: '/admin/teams/:id', component: { template: '<div/>' } },
        { path: '/:slug/media', component: { template: '<div/>' } },
        { path: '/:slug/playbook', component: { template: '<div/>' } },
      ],
    })
    router.push('/admin/teams/1')
    await router.isReady()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function mountView() {
    const { default: AdminTeamEditView } = await import('./AdminTeamEditView.vue')
    const wrapper = mount(AdminTeamEditView, { global: { plugins: [router] } })
    await flushPromises()
    return wrapper
  }

  it("prefills every field from the team's saved values", async () => {
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })

    const wrapper = await mountView()

    const textKeys = Object.keys(TEAM).filter((k) => !['id', 'slug'].includes(k) && !k.endsWith('_color'))
    for (const key of textKeys) {
      expect(wrapper.find(`#team-${key}`).element.value, key).toBe(TEAM[key] ?? '')
    }
    expect(wrapper.find('#team-primary-color').element.value).toBe('#ff0000')
    expect(wrapper.find('#team-about').element.tagName).toBe('TEXTAREA')
  })

  it.each([
    ['links', 'links-label'],
    ['about', 'team-about'],
    ['social', 'team-facebook_url'],
  ])('a #%s hash scrolls to its section and focuses the first field (#514)', async (hash, fieldId) => {
    Element.prototype.scrollIntoView = vi.fn()
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })
    await router.push(`/admin/teams/1#${hash}`)
    const { default: AdminTeamEditView } = await import('./AdminTeamEditView.vue')
    const wrapper = mount(AdminTeamEditView, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()

    expect(Element.prototype.scrollIntoView.mock.contexts[0].id).toBe(hash)
    expect(document.activeElement.id).toBe(fieldId)
    wrapper.unmount()
  })

  it('the heading names the team being edited', async () => {
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })
    const wrapper = await mountView()
    expect(wrapper.get('h1').text()).toBe('קבוצה א')
  })

  it('renders each team content section once (#499)', async () => {
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })

    const wrapper = await mountView()

    const resources = wrapper.findAllComponents({ name: 'TeamContentSection' }).map((c) => c.props('resource'))
    expect(resources).toEqual(['links', 'images', 'posts'])
    const urls = global.fetch.mock.calls.map(([u]) => String(u))
    expect(urls).not.toContain('/api/teams/1/videos')
    expect(urls).not.toContain('/api/teams/1/plays')
  })

  it('links video and play management to the media and playbook pages (#718)', async () => {
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })

    const wrapper = await mountView()

    const hrefOf = (text) => wrapper.findAll('a').find((a) => a.text() === text)?.attributes('href')
    expect(hrefOf('ניהול בעמוד המדיה →')).toBe('/team_a/media?tab=videos')
    expect(hrefOf('ניהול בעמוד הפלייבוק →')).toBe('/team_a/playbook')
  })

  it('saves about, sending null when cleared', async () => {
    let patchBody
    mockFetch({
      'GET /api/teams/1': () => jsonRes(TEAM),
      'PATCH /api/teams/1': (options) => {
        patchBody = JSON.parse(options.body)
        return jsonRes({ ...TEAM, ...patchBody })
      },
      ...CONTENT_HANDLERS,
    })
    const wrapper = await mountView()

    await wrapper.find('#team-about').setValue('')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patchBody.about).toBeNull()
  })

  it('saving a colorless team untouched sends no colors', async () => {
    let patchBody
    mockFetch({
      'GET /api/teams/1': () => jsonRes({ ...TEAM, primary_color: null }),
      'PATCH /api/teams/1': (options) => {
        patchBody = JSON.parse(options.body)
        return jsonRes({ ...TEAM, ...patchBody })
      },
      ...CONTENT_HANDLERS,
    })
    const wrapper = await mountView()

    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patchBody).not.toHaveProperty('primary_color')
    expect(patchBody).not.toHaveProperty('secondary_color')
  })

  it('offers the scraper-suggested league URL and fills the field on "use it"', async () => {
    const SUGGESTED = 'https://ibasketball.co.il/league/2'
    mockFetch({ 'GET /api/teams/1': () => jsonRes({ ...TEAM, league_url_suggestion: SUGGESTED }), ...CONTENT_HANDLERS })

    const wrapper = await mountView()
    expect(wrapper.find('#league-suggestion').text()).toContain(SUGGESTED)

    await wrapper.find('#league-suggestion button').trigger('click')

    expect(wrapper.find('#team-ibasketball_league_url').element.value).toBe(SUGGESTED)
    expect(wrapper.find('#league-suggestion').exists()).toBe(false)
  })

  it('shows no league suggestion when the scraper has none', async () => {
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })
    expect((await mountView()).find('#league-suggestion').exists()).toBe(false)
  })

  it('PATCHes only the edited fields', async () => {
    let patchBody
    mockFetch({
      'GET /api/teams/1': () => jsonRes(TEAM),
      'PATCH /api/teams/1': (options) => {
        patchBody = JSON.parse(options.body)
        return jsonRes({ ...TEAM, ...patchBody })
      },
      ...CONTENT_HANDLERS,
    })

    const wrapper = await mountView()
    await wrapper.find('#team-instagram_url').setValue('https://www.instagram.com/gushclub')
    await wrapper.find('#team-name').setValue('קבוצה ב')
    await wrapper.find('#team-background').setValue('hoop-2')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(patchBody).toEqual({
      name: 'קבוצה ב',
      background: 'hoop-2',
      instagram_url: 'https://www.instagram.com/gushclub',
    })
  })

  it('clearing optional fields sends null (#765)', async () => {
    let patchBody
    mockFetch({
      'GET /api/teams/1': () => jsonRes(TEAM),
      'PATCH /api/teams/1': (options) => {
        patchBody = JSON.parse(options.body)
        return jsonRes({ ...TEAM, ...patchBody })
      },
      ...CONTENT_HANDLERS,
    })
    const wrapper = await mountView()

    for (const id of ['facebook_url', 'home_court_address', 'name_en']) await wrapper.find(`#team-${id}`).setValue('')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(patchBody).toEqual({ facebook_url: null, home_court_address: null, name_en: null })
    for (const id of ['facebook_url', 'home_court_address', 'name_en']) expect(wrapper.find(`#team-${id}`).element.value).toBe('')
  })

  it('a blank field filled elsewhere is not wiped by later saves (#765)', async () => {
    const bodies = []
    mockFetch({
      'GET /api/teams/1': () => jsonRes({ ...TEAM, home_court_address: null }),
      'PATCH /api/teams/1': (options) => {
        bodies.push(JSON.parse(options.body))
        return jsonRes(TEAM)
      },
      ...CONTENT_HANDLERS,
    })
    const wrapper = await mountView()

    for (let i = 0; i < 2; i++) {
      await wrapper.find('form').trigger('submit')
      await flushPromises()
    }

    expect(bodies).toHaveLength(2)
    for (const body of bodies) expect(body).not.toHaveProperty('home_court_address')
    expect(wrapper.find('#team-home_court_address').element.value).toBe(TEAM.home_court_address)
  })

  it('text typed while a save is in flight is kept (#765)', async () => {
    const bodies = []
    let finish
    mockFetch({
      'GET /api/teams/1': () => jsonRes(TEAM),
      'PATCH /api/teams/1': (options) => {
        bodies.push(JSON.parse(options.body))
        return new Promise((resolve) => (finish = () => resolve(jsonRes(TEAM))))
      },
      ...CONTENT_HANDLERS,
    })
    const wrapper = await mountView()

    await wrapper.find('form').trigger('submit')
    await wrapper.find('#team-about').setValue('טקסט חדש')
    finish()
    await flushPromises()

    expect(wrapper.find('#team-about').element.value).toBe('טקסט חדש')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(bodies[1]).toEqual({ about: 'טקסט חדש' })
  })

  it('clearing both URLs and choosing a league sends nulls plus the id', async () => {
    let patchBody
    mockFetch({
      'GET /api/teams/1': () => jsonRes(TEAM),
      'PATCH /api/teams/1': (options) => {
        patchBody = JSON.parse(options.body)
        return jsonRes({ ...TEAM, ...patchBody })
      },
      ...CONTENT_HANDLERS,
    })
    const wrapper = await mountView()
    await wrapper.find('#team-ibasketball_league_url').setValue('')
    await wrapper.find('#team-manual_league_id').setValue(5)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(patchBody).toMatchObject({ ibasketball_league_url: null, manual_league_id: 5 })
  })

  it('hides other old-season leagues, keeps the attached one, and sends no league fields on an untouched save', async () => {
    let patchBody
    mockFetch({
      'GET /api/teams/1': () => jsonRes({ ...TEAM, ibasketball_league_url: null, manual_league_id: 4 }),
      'PATCH /api/teams/1': (options) => {
        patchBody = JSON.parse(options.body)
        return jsonRes(TEAM)
      },
      ...CONTENT_HANDLERS,
      'GET /api/manual-leagues': () => jsonRes({ current_season: 2026, leagues: [...LEAGUES.leagues, { id: 3, name: 'ישנה אחרת', season: 2024 }] }),
    })
    const wrapper = await mountView()
    const options = wrapper.findAll('#team-manual_league_id option').map((o) => o.text())

    expect(options).toEqual(['ללא', 'ליגת חברים', 'ליגה ישנה (2025-26)'])
    expect(wrapper.find('#team-manual_league_id').element.value).toBe('4')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patchBody).not.toHaveProperty('manual_league_id')
    expect(patchBody).not.toHaveProperty('ibasketball_team_url')
    expect(patchBody).not.toHaveProperty('ibasketball_league_url')
  })

  it('a stale tab saved twice never undoes a league swap made elsewhere', async () => {
    const swapped = { ...TEAM, ibasketball_league_url: null, manual_league_id: 5 }
    const bodies = []
    mockFetch({
      'GET /api/teams/1': () => jsonRes(TEAM), // loaded before the swap
      'PATCH /api/teams/1': (options) => {
        bodies.push(JSON.parse(options.body))
        return jsonRes(swapped)
      },
      ...CONTENT_HANDLERS,
    })
    const wrapper = await mountView()
    for (let save = 0; save < 2; save++) {
      await wrapper.find('form').trigger('submit')
      await flushPromises()
    }

    expect(bodies).toHaveLength(2)
    for (const body of bodies) {
      expect(body).not.toHaveProperty('manual_league_id')
      expect(body).not.toHaveProperty('ibasketball_league_url')
    }
    expect(wrapper.find('#team-manual_league_id').element.value).toBe('5')
    expect(wrapper.text()).toContain('נשמר')
  })

  it('disables the league select while a URL is set, and the URL inputs while a league is chosen', async () => {
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })
    const wrapper = await mountView()
    expect(wrapper.find('#team-manual_league_id').attributes('disabled')).toBeDefined()

    await wrapper.find('#team-ibasketball_league_url').setValue('')
    expect(wrapper.find('#team-manual_league_id').attributes('disabled')).toBeUndefined()
    await wrapper.find('#team-manual_league_id').setValue(5)
    expect(wrapper.find('#team-ibasketball_team_url').attributes('disabled')).toBeDefined()
    expect(wrapper.find('#team-ibasketball_league_url').attributes('disabled')).toBeDefined()
  })

  it('sends no league id on an untouched save when /manual-leagues fails to load', async () => {
    let patchBody
    mockFetch({
      'GET /api/teams/1': () => jsonRes({ ...TEAM, ibasketball_league_url: null, manual_league_id: 4 }),
      'PATCH /api/teams/1': (options) => {
        patchBody = JSON.parse(options.body)
        return jsonRes(TEAM)
      },
      ...CONTENT_HANDLERS,
      'GET /api/manual-leagues': () => ({ ok: false, status: 500, json: async () => ({}) }),
    })
    const wrapper = await mountView()
    expect(wrapper.find('#team-manual_league_id').attributes('disabled')).toBeDefined()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patchBody).not.toHaveProperty('manual_league_id')
    expect(wrapper.find('#manual-league-hint').text()).not.toContain('אין ליגות ידניות')
  })

  it('offers custom backgrounds from teams of the same club and previews the selection', async () => {
    const A = 'https://cdn.example.com/a.jpg'
    const B = 'https://cdn.example.com/b.jpg'
    mockFetch({
      'GET /api/teams/1': () => jsonRes({ ...TEAM, club: 'גוש' }),
      'GET /api/teams': () =>
        jsonRes([
          { ...TEAM, club: 'גוש' },
          { ...TEAM, id: 2, club: 'גוש', background: A },
          { ...TEAM, id: 3, club: 'אחר', background: B },
        ]),
      ...CONTENT_HANDLERS,
    })

    const wrapper = await mountView()
    const values = wrapper.findAll('#team-background option').map((o) => o.element.value)
    expect(values).toContain(A)
    expect(values).not.toContain(B)

    await wrapper.find('#team-background').setValue(A)
    expect(wrapper.find('img[alt="תצוגה מקדימה של הרקע"]').attributes('src')).toBe(A)
  })

  it('sets the background from an upload and from a pasted URL', async () => {
    const U = 'https://cdn.example.com/uploaded.jpg'
    const V = 'https://cdn.example.com/pasted.jpg'
    const patches = []
    mockFetch({
      'GET /api/teams/1': () => jsonRes(TEAM),
      'GET /api/teams': () => jsonRes([TEAM]),
      'POST /api/uploads': () => jsonRes({ url: U }),
      'PATCH /api/teams/1': (options) => {
        patches.push(JSON.parse(options.body))
        return jsonRes({ ...TEAM, ...patches.at(-1) })
      },
      ...CONTENT_HANDLERS,
    })

    const wrapper = await mountView()
    const input = wrapper.find('input[aria-label="העלאת תמונת רקע"]')
    Object.defineProperty(input.element, 'files', { value: [new File(['x'], 'bg.png', { type: 'image/png' })], configurable: true })
    await input.trigger('change')
    await flushPromises()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patches[0].background).toBe(U)

    await wrapper.find('#team-background-url').setValue(V)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patches[1].background).toBe(V)
  })

  it('a save after a failed save updates the team and shows נשמר', async () => {
    let calls = 0
    mockFetch({
      'GET /api/teams/1': () => jsonRes(TEAM),
      'PATCH /api/teams/1': (options) => {
        calls += 1
        if (calls === 1) return { ok: false, status: 500, statusText: 'x', json: async () => ({}) }
        return jsonRes({ ...TEAM, ...JSON.parse(options.body) })
      },
      ...CONTENT_HANDLERS,
    })

    const wrapper = await mountView()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('שגיאה בעדכון הקבוצה')
    expect(wrapper.text()).not.toContain('נשמר')

    await wrapper.find('#team-name').setValue('קבוצה ב')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).not.toContain('שגיאה בעדכון הקבוצה')
    expect(wrapper.text()).toContain('נשמר')
  })

  it('shows the team admins card to a full admin', async () => {
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })

    const wrapper = await mountView()

    expect(wrapper.text()).toContain('מנהלי הקבוצה')
  })

  it('hides the team admins card from a team admin and never requests it', async () => {
    mockFetch({ 'GET /api/teams/1': () => jsonRes(TEAM), ...CONTENT_HANDLERS })
    ;(await import('../composables/useAuth')).useAuth().user.value = { username: 't', team_id: 1, team_ids: [1] }

    const wrapper = await mountView()

    expect(wrapper.text()).not.toContain('מנהלי הקבוצה')
    expect(global.fetch).not.toHaveBeenCalledWith('/api/teams/1/admins', expect.anything())
  })

  it("shows the team admins card to a club admin of this team's club", async () => {
    mockFetch({
      'GET /api/teams/1': () => jsonRes({ ...TEAM, club: 'Gush' }),
      'GET /api/teams/1/admins': () => jsonRes([]),
      'GET /api/teams/assignable-users': () => jsonRes([]),
      ...CONTENT_HANDLERS,
    })
    ;(await import('../composables/useAuth')).useAuth().user.value = {
      username: 'c', is_admin: true, team_id: null, team_ids: [1, 2], clubs: ['Gush'],
    }

    const wrapper = await mountView()

    expect(wrapper.text()).toContain('מנהלי הקבוצה')
  })

  it('saves club, sending null when cleared', async () => {
    let patchBody
    mockFetch({
      'GET /api/teams': () => jsonRes([{ ...TEAM, club: 'Gush' }]),
      'GET /api/teams/1': () => jsonRes({ ...TEAM, club: 'Gush' }),
      'PATCH /api/teams/1': (options) => {
        patchBody = JSON.parse(options.body)
        return jsonRes({ ...TEAM, ...patchBody })
      },
      ...CONTENT_HANDLERS,
    })
    const wrapper = await mountView()
    expect(wrapper.find('#team-club').element.value).toBe('Gush')
    expect(wrapper.find('#club-options option').element.value).toBe('Gush')

    await wrapper.find('#team-club').setValue('')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patchBody.club).toBeNull()
  })

  it('club input is disabled for a scoped admin', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes([]),
      'GET /api/teams/1': () => jsonRes(TEAM),
      ...CONTENT_HANDLERS,
    })
    ;(await import('../composables/useAuth')).useAuth().user.value = { username: 'c', team_id: null, team_ids: [1, 2] }

    const wrapper = await mountView()

    expect(wrapper.find('#team-club').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('רק מנהל ראשי יכול לשנות מועדון')
    expect(wrapper.text()).not.toContain('מנהלי הקבוצה')
  })

  it('explains what the Facebook embed needs under the facebook field', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes([]),
      'GET /api/teams/1': () => jsonRes(TEAM),
      ...CONTENT_HANDLERS,
    })

    const wrapper = await mountView()

    expect(wrapper.find('#team-facebook_url').attributes('aria-describedby')).toBe('team-facebook_url-hint')
    expect(wrapper.find('#team-facebook_url-hint').text()).toContain('ציבורי')
    expect(wrapper.find('#team-instagram_url').attributes('aria-describedby')).toBeUndefined()
  })
})
