import { flushPromises, mount } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TEAMS = [{ id: 1, name: 'קבוצה א' }]
let PLAYERS

function mockFetch(handlers) {
  global.fetch = vi.fn((url, options = {}) => {
    const method = options.method || 'GET'
    const key = `${method} ${url}`
    const handler = handlers[key]
    if (!handler) return Promise.reject(new Error(`Unhandled fetch: ${key}`))
    return Promise.resolve(handler())
  })
}

function jsonRes(body, status = 200) {
  return { ok: true, status, json: async () => body }
}

function errorRes(statusText = 'Server Error') {
  return {
    ok: false,
    statusText,
    json: async () => {
      throw new Error('no body')
    },
  }
}

describe('AdminPlayersView', () => {
  let router

  beforeEach(() => {
    // fresh per test: handlers push/edit the returned array in place
    PLAYERS = [{ id: 10, team_id: 1, name: 'יוסי', name_en: null, jersey_number: 7, images: [], videos: [] }]
    vi.resetModules()
    localStorage.clear()
    localStorage.setItem('gush-ball:selected-team-id', '1')
    router = createRouter({
      history: createWebHistory(),
      routes: [
        { path: '/', component: { template: '<div/>' } },
        { path: '/:slug/admin/players', name: 'admin-players', component: { template: '<div/>' } },
      ],
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("loads teams + the selected team's players and renders each player's name/jersey number", async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('יוסי')
    expect(wrapper.text()).toContain('7')
  })

  it("?edit=<id> opens that player's edit form", async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
    })
    router.push('/1/admin/players?edit=10')
    await router.isReady()

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.find('#player-name').element.value).toBe('יוסי')
    expect(wrapper.text()).toContain('עריכת שחקן')
  })

  it('the edit form has no video editor (#717)', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
    })
    router.push('/1/admin/players?edit=10')
    await router.isReady()
    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.find('#player-name').exists()).toBe(true)
    expect(wrapper.find('#player-video-title').exists()).toBe(false)
  })

  it('?edit=<id> still opens the player when the team is switched after mount', async () => {
    localStorage.setItem('gush-ball:selected-team-id', '2')
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'GET /api/teams/2/players': () => jsonRes([]),
    })
    router.push('/1/admin/players?edit=10')
    await router.isReady()

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const { useSelectedTeam } = await import('../composables/useSelectedTeam')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()
    useSelectedTeam().selectedTeamId.value = '1' // what AdminLayout does from the slug
    await flushPromises()

    expect(wrapper.find('#player-name').element.value).toBe('יוסי')
  })

  it('shows an empty state, not an empty table, when the team has no players', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes([]),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('אין שחקנים עדיין.')
    expect(wrapper.find('table').exists()).toBe(false)
  })

  it('the image url input has an accessible label', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.find('input[aria-label="כתובת תמונה — יוסי"]').exists()).toBe(true)
  })

  it('search filters players by name or jersey number', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () =>
        jsonRes([...PLAYERS, { id: 11, team_id: 1, name: 'דני', name_en: null, jersey_number: 23, images: [], videos: [] }]),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    const input = wrapper.find('input[type="search"]')
    await input.setValue('דני')
    expect(wrapper.text()).toContain('דני')
    expect(wrapper.text()).not.toContain('יוסי')

    await input.setValue('7')
    expect(wrapper.text()).toContain('יוסי')
    expect(wrapper.text()).not.toContain('דני')
  })

  it('ignores a late response for a team that is no longer selected', async () => {
    let resolveFirst
    const first = new Promise((r) => (resolveFirst = r))
    const other = [{ id: 30, team_id: 2, name: 'עמית', name_en: null, jersey_number: 3, images: [], videos: [] }]
    global.fetch = vi.fn((url) => {
      if (url === '/api/teams') return Promise.resolve(jsonRes(TEAMS))
      if (url === '/api/teams/1/players') return first
      if (url === '/api/teams/2/players') return Promise.resolve(jsonRes(other))
      return Promise.reject(new Error(`Unhandled fetch: ${url}`))
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const { useSelectedTeam } = await import('../composables/useSelectedTeam')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()
    useSelectedTeam().selectedTeamId.value = '2'
    await flushPromises()
    resolveFirst(jsonRes(PLAYERS))
    await flushPromises()

    expect(wrapper.text()).toContain('עמית')
    expect(wrapper.text()).not.toContain('יוסי')
  })

  it('a newly added player is placed by jersey number, not appended', async () => {
    const created = { id: 20, team_id: 1, name: 'דני', name_en: null, jersey_number: 3, images: [], videos: [] }
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'POST /api/teams/1/players': () => jsonRes(created, 201),
    })
    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()
    await wrapper.find('#player-name').setValue('דני')
    await wrapper.find('#player-jersey-number').setValue('3')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const names = wrapper.findAll('tbody tr').map((r) => r.find('td[data-label="שם"]').text())
    expect(names).toEqual(['דני', 'יוסי'])
  })

  it('submitting the add-player form POSTs and the new player appears in the list', async () => {
    const created = { id: 20, team_id: 1, name: 'דני', name_en: null, jersey_number: 9, images: [], videos: [] }
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'POST /api/teams/1/players': () => jsonRes(created, 201),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('#player-name').setValue('דני')
    await wrapper.find('#player-jersey-number').setValue('9')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/teams/1/players',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(wrapper.text()).toContain('דני')
  })

  it('ticking מאמן hides the jersey field and POSTs is_coach true with a null jersey', async () => {
    const created = { id: 20, team_id: 1, name: 'מאמן', name_en: null, jersey_number: null, is_coach: true, images: [], videos: [] }
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'POST /api/teams/1/players': () => jsonRes(created, 201),
    })
    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('#player-name').setValue('מאמן')
    await wrapper.find('#player-jersey-number').setValue('9')
    await wrapper.find('#player-is-coach').setValue(true)
    expect(wrapper.find('#player-jersey-number').exists()).toBe(false)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const post = global.fetch.mock.calls.find(([, o]) => o?.method === 'POST')
    expect(JSON.parse(post[1].body)).toMatchObject({ is_coach: true, jersey_number: null })
  })

  it('uploading a player image fills the image url input and הוספת תמונה posts it', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'POST /api/uploads': () => jsonRes({ url: 'https://cdn/p.png' }),
      'POST /api/players/10/images': () => jsonRes({ id: 5, url: 'https://cdn/p.png' }, 201),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    const input = wrapper.find('input[type="file"]')
    const file = new File(['a'], 'p.png', { type: 'image/png' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()

    expect(wrapper.find('input[type="url"]').element.value).toBe('https://cdn/p.png')

    await wrapper.findAll('button').find((b) => b.text() === 'הוספת תמונה').trigger('click')
    await flushPromises()
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/players/10/images',
      expect.objectContaining({ body: JSON.stringify({ url: 'https://cdn/p.png' }) }),
    )
  })

  it('clicking edit, changing a field and submitting PATCHes and updates the list', async () => {
    const updated = { id: 10, team_id: 1, name: 'יוסי', name_en: null, jersey_number: 23, images: [], videos: [] }
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'PATCH /api/teams/1/players/10': () => jsonRes(updated),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    const editButton = wrapper.findAll('button').find((b) => b.text() === 'עריכה')
    await editButton.trigger('click')
    await wrapper.find('#player-jersey-number').setValue('23')
    expect(wrapper.find('#player-birth-date').element.value).toBe('')
    await wrapper.find('#player-birth-date').setValue('2008-03-12')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/teams/1/players/10',
      expect.objectContaining({ method: 'PATCH', body: expect.stringContaining('"birth_date":"2008-03-12"') }),
    )
    expect(wrapper.text()).toContain('23')
  })

  it('clicking delete on a row DELETEs and removes that row from the list', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'DELETE /api/teams/1/players/10': () => ({ ok: true, status: 204, json: vi.fn() }),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('יוסי')

    const deleteButton = wrapper.findAll('button').find((b) => b.text() === 'מחיקה')
    await deleteButton.trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('יוסי')
  })

  it('set-main posts and re-renders the images in the returned order (#557)', async () => {
    PLAYERS[0].images = [{ id: 1, url: 'https://x/a.png' }, { id: 2, url: 'https://x/b.png' }]
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'POST /api/players/10/images/2/main': () =>
        jsonRes([{ id: 1, url: 'https://x/b.png' }, { id: 2, url: 'https://x/a.png' }]),
    })
    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.findAll('img').map((i) => i.attributes('src'))).toEqual(['https://x/a.png', 'https://x/b.png'])
    await wrapper.find('[aria-label="הגדרה כתמונה ראשית — יוסי"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('img').map((i) => i.attributes('src'))).toEqual(['https://x/b.png', 'https://x/a.png'])
    expect(wrapper.text()).toContain('תמונה ראשית')
  })

  it('set-main buttons are disabled while the request runs (#557)', async () => {
    PLAYERS[0].images = [{ id: 1, url: 'https://x/a.png' }, { id: 2, url: 'https://x/b.png' }]
    let release
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'POST /api/players/10/images/2/main': () =>
        new Promise((resolve) => (release = () => resolve(jsonRes([PLAYERS[0].images[1], PLAYERS[0].images[0]])))),
    })
    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    const button = wrapper.find('[aria-label="הגדרה כתמונה ראשית — יוסי"]')
    await button.trigger('click')
    expect(button.attributes('disabled')).toBeDefined()
    release()
    await flushPromises()
  })

  it('a failed set-main shows an error and keeps the order (#557)', async () => {
    PLAYERS[0].images = [{ id: 1, url: 'https://x/a.png' }, { id: 2, url: 'https://x/b.png' }]
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'POST /api/players/10/images/2/main': () => errorRes(),
    })
    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('[aria-label="הגדרה כתמונה ראשית — יוסי"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('שגיאה בעדכון התמונה הראשית, נסו שוב')
    expect(wrapper.findAll('img').map((i) => i.attributes('src'))).toEqual(['https://x/a.png', 'https://x/b.png'])
  })

  it('a failed add-image request sets an error and leaves the image list unchanged', async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes(PLAYERS),
      'POST /api/players/10/images': () => errorRes(),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('input[placeholder="כתובת תמונה"]').setValue('https://example.com/x.png')
    const addImageButton = wrapper.findAll('button').find((b) => b.text() === 'הוספת תמונה')
    await addImageButton.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('שגיאה בהוספת תמונה, נסו שוב')
    expect(wrapper.findAll('li')).toHaveLength(0)
  })

  it('shows deleted players on demand and restoring moves the player back to the list', async () => {
    const gone = { id: 11, team_id: 1, name: 'דני', name_en: null, jersey_number: 9, images: [], videos: [] }
    mockFetch({
      'GET /api/teams': () => jsonRes(TEAMS),
      'GET /api/teams/1/players': () => jsonRes([{ id: 10, team_id: 1, name: 'יוסי', name_en: null, jersey_number: 7, images: [], videos: [] }]),
      'GET /api/teams/1/players/deleted': () => jsonRes([gone]),
      'POST /api/teams/1/players/11/restore': () => jsonRes(gone),
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('דני')

    await wrapper.findAll('button').find((b) => b.text() === 'שחקנים שנמחקו').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('דני')

    await wrapper.findAll('button').find((b) => b.text() === 'שחזור').trigger('click')
    await flushPromises()

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/teams/1/players/11/restore',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(wrapper.findAll('button').some((b) => b.text() === 'שחזור')).toBe(false)
    expect(wrapper.findAll('tbody')[0].text()).toContain('דני')
  })

  it("changing the team select navigates to that team's URL", async () => {
    mockFetch({
      'GET /api/teams': () => jsonRes([{ id: 1, name: 'קבוצה א', name_en: 'Team A' }, { id: 2, name: 'קבוצה ב', name_en: 'Team B' }]),
      'GET /api/teams/1/players': () => jsonRes([]),
      'GET /api/teams/1/games/pending-review': () => jsonRes([]),
    })
    await router.push('/team_a/admin/players')

    const { default: View } = await import('./AdminPlayersView.vue')
    const wrapper = mount(View, { global: { plugins: [router] } })
    await flushPromises()
    const { default: FilterCombobox } = await import('../components/FilterCombobox.vue')
    wrapper.findAllComponents(FilterCombobox).find((c) => c.props('id') === 'team-select').vm.$emit('update:modelValue', 'team_b')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/team_b/admin/players')
  })

  it('edit form links a user, and "ללא" unlinks (#329)', async () => {
    const patches = []
    global.fetch = vi.fn((url, options = {}) => {
      const key = `${options.method || 'GET'} ${url}`
      if (key === 'GET /api/teams') return Promise.resolve(jsonRes(TEAMS))
      if (key === 'GET /api/teams/1/players') return Promise.resolve(jsonRes(PLAYERS))
      if (key === 'GET /api/teams/1/players/linkable-users') return Promise.resolve(jsonRes([{ id: 5, username: 'dana' }]))
      if (key === 'GET /api/teams/1/players/links') {
        return Promise.resolve(jsonRes(patches.length ? [{ player_id: 10, user_id: 5, username: 'dana' }] : []))
      }
      if (key === 'PATCH /api/teams/1/players/10') {
        patches.push(JSON.parse(options.body))
        return Promise.resolve(jsonRes(PLAYERS[0]))
      }
      return Promise.reject(new Error(`Unhandled fetch: ${key}`))
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.find('#player-user').exists()).toBe(false)

    await wrapper.findAll('button').find((b) => b.text() === 'עריכה').trigger('click')
    const select = wrapper.find('#player-user')
    expect(select.text()).toContain('dana')
    await select.setValue('5')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patches[0].user_id).toBe(5)

    await wrapper.findAll('button').find((b) => b.text() === 'עריכה').trigger('click')
    await wrapper.find('#player-user').setValue('')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patches[1].user_id).toBeNull()
  })

  it('saving an edit does not send user_id when /players/links failed (#329)', async () => {
    const patches = []
    global.fetch = vi.fn((url, options = {}) => {
      const key = `${options.method || 'GET'} ${url}`
      if (key === 'GET /api/teams') return Promise.resolve(jsonRes(TEAMS))
      if (key === 'GET /api/teams/1/players') return Promise.resolve(jsonRes(PLAYERS))
      if (key === 'GET /api/teams/1/players/linkable-users') return Promise.resolve(jsonRes([{ id: 5, username: 'dana' }]))
      if (key === 'GET /api/teams/1/players/links') return Promise.resolve(errorRes())
      if (key === 'PATCH /api/teams/1/players/10') {
        patches.push(JSON.parse(options.body))
        return Promise.resolve(jsonRes(PLAYERS[0]))
      }
      return Promise.reject(new Error(`Unhandled fetch: ${key}`))
    })

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()
    await wrapper.findAll('button').find((b) => b.text() === 'עריכה').trigger('click')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patches[0]).not.toHaveProperty('user_id')
  })

  it('saving a deep-linked (?edit=) linked player does not unlink the account (#496)', async () => {
    const patches = []
    global.fetch = vi.fn((url, options = {}) => {
      const key = `${options.method || 'GET'} ${url}`
      if (key === 'GET /api/teams') return Promise.resolve(jsonRes(TEAMS))
      if (key === 'GET /api/teams/1/players') return Promise.resolve(jsonRes(PLAYERS))
      if (key === 'GET /api/teams/1/players/linkable-users') return Promise.resolve(jsonRes([{ id: 5, username: 'dana' }]))
      if (key === 'GET /api/teams/1/players/links') return Promise.resolve(jsonRes([{ player_id: 10, user_id: 5, username: 'dana' }]))
      if (key === 'PATCH /api/teams/1/players/10') {
        patches.push(JSON.parse(options.body))
        return Promise.resolve(jsonRes(PLAYERS[0]))
      }
      return Promise.reject(new Error(`Unhandled fetch: ${key}`))
    })
    router.push('/1/admin/players?edit=10')
    await router.isReady()

    const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
    const wrapper = mount(AdminPlayersView, { global: { plugins: [router] } })
    await flushPromises()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(patches[0]).not.toHaveProperty('user_id')
  })
  describe('all-teams mode (#633)', () => {
    const TWO = [
      { id: 1, name: 'קבוצה א', name_en: 'Team A' },
      { id: 2, name: 'קבוצה ב', name_en: 'Team B' },
    ]
    const ALL = () => [
      ...PLAYERS,
      { id: 11, team_id: 2, name: 'דני', name_en: null, jersey_number: 9, images: [], videos: [] },
    ]

    async function mountAll(extra = {}) {
      mockFetch({
        'GET /api/teams': () => jsonRes(TWO),
        'GET /api/teams/1/players': () => jsonRes(PLAYERS),
        'GET /api/players': () => jsonRes(ALL()),
        ...extra,
      })
      await router.push('/team_a/admin/players')
      const { default: AdminPlayersView } = await import('./AdminPlayersView.vue')
      const wrapper = mount(AdminPlayersView, { global: { plugins: [router] }, attachTo: document.body })
      await flushPromises()
      wrapper.findAllComponents({ name: 'FilterCombobox' }).find((c) => c.props('id') === 'team-select').vm.$emit('update:modelValue', '')
      await flushPromises()
      return wrapper
    }

    it('choosing כל הקבוצות lists players of every team with their team name', async () => {
      const wrapper = await mountAll()
      expect(wrapper.text()).toContain('יוסי')
      expect(wrapper.text()).toContain('דני')
      expect(wrapper.text()).toContain('קבוצה ב')
      expect(wrapper.find('#player-name').exists()).toBe(false)
      expect(wrapper.text()).toContain('בחרו קבוצה כדי להוסיף שחקן.')
    })

    it("edit in all-teams mode jumps to the player's team with ?edit", async () => {
      const wrapper = await mountAll()
      const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('דני'))
      await row.findAll('button').find((b) => b.text() === 'עריכה').trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.fullPath).toBe('/team_b/admin/players?edit=11')
    })

    it('delete in all-teams mode uses the player team id', async () => {
      const del = vi.fn(() => ({ ok: true, status: 204, json: async () => null }))
      const wrapper = await mountAll({ 'DELETE /api/teams/2/players/11': del })
      const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('דני'))
      await row.findAll('button').find((b) => b.text() === 'מחיקה').trigger('click')
      await flushPromises()
      expect(del).toHaveBeenCalled()
      expect(wrapper.text()).not.toContain('דני')
    })
  })
})
