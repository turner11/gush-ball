import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FilterCombobox from '../components/FilterCombobox.vue'

const ROWS = [
  {
    id: 1,
    league_name: 'ליגה א',
    team_name: 'קבוצה א',
    rank: 1,
    played: 10,
    won: 8,
    lost: 2,
    points_for: 800,
    points_against: 700,
    points: 16,
  },
]

const MULTI = [
  ...ROWS,
  { ...ROWS[0], id: 2, team_name: 'קבוצה ב', rank: 2, source_url: 'https://x.il/team/b' },
  { ...ROWS[0], id: 3, league_name: 'ליגה ב', team_name: 'קבוצה ג', source_url: 'https://x.il/team/c' },
]

// The ConfirmDialog's buttons render through an AlertDialog portal teleported to document.body.
function body() {
  return new DOMWrapper(document.body)
}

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

const leagueBox = (wrapper) => wrapper.findAllComponents({ name: 'FilterCombobox' }).find((c) => c.props('id') === 'league-select')
async function pickLeague(wrapper, league) {
  leagueBox(wrapper).vm.$emit('update:modelValue', league)
  await flushPromises()
}

describe('AdminStandingsView', () => {
  let router

  beforeEach(() => {
    vi.resetModules()
    router = createRouter({
      history: createWebHistory(),
      routes: [
        { path: '/', component: { template: '<div/>' } },
        { path: '/admin', name: 'admin-home', component: { template: '<div/>' } },
        { path: '/admin/teams', name: 'admin-teams', component: { template: '<div/>' } },
      ],
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('loads and renders standing rows', async () => {
    mockFetch({ 'GET /api/standings': () => jsonRes(ROWS) })

    const { default: AdminStandingsView } = await import('./AdminStandingsView.vue')
    const wrapper = mount(AdminStandingsView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('ליגה א')
    expect(wrapper.text()).toContain('קבוצה א')
  })

  it('submitting the add-row form POSTs the payload and the new row appears in the list', async () => {
    const created = {
      id: 2,
      league_name: 'ליגה א',
      team_name: 'קבוצה ב',
      rank: 2,
      played: 10,
      won: 6,
      lost: 4,
      points_for: 750,
      points_against: 700,
      points: 12,
    }
    mockFetch({
      'GET /api/standings': () => jsonRes(ROWS),
      'POST /api/standings': () => jsonRes(created, 201),
    })

    const { default: AdminStandingsView } = await import('./AdminStandingsView.vue')
    const wrapper = mount(AdminStandingsView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('#standing-league-name').setValue('ליגה א')
    await wrapper.find('#standing-team-name').setValue('קבוצה ב')
    await wrapper.find('#standing-rank').setValue('2')
    await wrapper.find('#standing-played').setValue('10')
    await wrapper.find('#standing-won').setValue('6')
    await wrapper.find('#standing-lost').setValue('4')
    await wrapper.find('#standing-points-for').setValue('750')
    await wrapper.find('#standing-points-against').setValue('700')
    await wrapper.find('#standing-points').setValue('12')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/standings',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(wrapper.text()).toContain('קבוצה ב')
  })

  it('clicking edit, changing a field and submitting PATCHes and updates the list', async () => {
    const updated = {
      id: 1,
      league_name: 'ליגה א',
      team_name: 'קבוצה א',
      rank: 1,
      played: 11,
      won: 9,
      lost: 2,
      points_for: 880,
      points_against: 750,
      points: 18,
    }
    mockFetch({
      'GET /api/standings': () => jsonRes(ROWS),
      'PATCH /api/standings/1': () => jsonRes(updated),
    })

    const { default: AdminStandingsView } = await import('./AdminStandingsView.vue')
    const wrapper = mount(AdminStandingsView, { global: { plugins: [router] } })
    await flushPromises()

    const editButton = wrapper.findAll('button').find((b) => b.text() === 'עריכה')
    await editButton.trigger('click')
    await wrapper.find('#standing-played').setValue('11')
    await wrapper.find('#standing-won').setValue('9')
    await wrapper.find('#standing-points').setValue('18')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/standings/1',
      expect.objectContaining({ method: 'PATCH' }),
    )
    expect(wrapper.text()).toContain('18')
  })

  it('delete removes a row from the list', async () => {
    mockFetch({
      'GET /api/standings': () => jsonRes(ROWS),
      'DELETE /api/standings/1': () => ({ ok: true, status: 204, json: vi.fn() }),
    })

    const { default: AdminStandingsView } = await import('./AdminStandingsView.vue')
    const wrapper = mount(AdminStandingsView, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).toContain('קבוצה א')

    const deleteButton = wrapper.findAll('button').find((b) => b.text() === 'מחיקה')
    await deleteButton.trigger('click')
    await body().findAll('[role="alertdialog"] button').find((b) => b.text() === 'מחיקה').trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('קבוצה א')
  })

  it('a failed DELETE sets an error and keeps the row in the list', async () => {
    mockFetch({
      'GET /api/standings': () => jsonRes(ROWS),
      'DELETE /api/standings/1': () => errorRes(),
    })

    const { default: AdminStandingsView } = await import('./AdminStandingsView.vue')
    const wrapper = mount(AdminStandingsView, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()

    const deleteButton = wrapper.findAll('button').find((b) => b.text() === 'מחיקה')
    await deleteButton.trigger('click')
    await body().findAll('[role="alertdialog"] button').find((b) => b.text() === 'מחיקה').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('שגיאה במחיקת השורה, נסו שוב')
    expect(wrapper.text()).toContain('קבוצה א')
  })
  async function mountView() {
    const { default: AdminStandingsView } = await import('./AdminStandingsView.vue')
    const wrapper = mount(AdminStandingsView, { global: { plugins: [router] } })
    await flushPromises()
    return wrapper
  }

  async function asTeamAdmin(teamUrl) {
    const { useAuth } = await import('../composables/useAuth.js')
    useAuth().user.value = { username: 't', team_id: 1, team_ids: [1] }
    mockFetch({
      'GET /api/standings': () => jsonRes(MULTI),
      'GET /api/teams/1': () => jsonRes({ id: 1, name: 'x', ibasketball_team_url: teamUrl }),
      'GET /api/teams': () => jsonRes([{ id: 1, name: 'x', ibasketball_team_url: teamUrl }]),
      'GET /api/manual-leagues': () => jsonRes({ current_season: 2026, leagues: [] }),
      'GET /api/leagues': () => jsonRes([]),
    })
    return mountView()
  }

  it("shows only the selected league's rows and switches on select", async () => {
    mockFetch({ 'GET /api/standings': () => jsonRes(MULTI) })
    const wrapper = await mountView()

    expect(leagueBox(wrapper).props('options').map((o) => o.label)).toEqual(['ליגה א', 'ליגה ב'])
    expect(wrapper.find('table').text()).toContain('קבוצה ב')
    expect(wrapper.find('table').text()).not.toContain('קבוצה ג')

    await pickLeague(wrapper, 'ליגה ב')
    expect(wrapper.find('table').text()).toContain('קבוצה ג')
    expect(wrapper.find('table').text()).not.toContain('קבוצה ב')
  })

  it("כל הליגות shows every league's rows with a league column", async () => {
    mockFetch({ 'GET /api/standings': () => jsonRes(MULTI) })
    const wrapper = await mountView()
    expect(wrapper.find('thead').text()).not.toContain('ליגה')

    await pickLeague(wrapper, '')
    expect(wrapper.find('table').text()).toContain('קבוצה ג')
    expect(wrapper.find('table').text()).toContain('קבוצה ב')
    expect(wrapper.find('thead').text()).toContain('ליגה')
  })

  it('new-row form defaults the league to the selected league', async () => {
    mockFetch({ 'GET /api/standings': () => jsonRes(MULTI) })
    const wrapper = await mountView()
    await pickLeague(wrapper, 'ליגה ב')
    expect(wrapper.find('#standing-league-name').element.value).toBe('ליגה ב')
  })

  it("team admin sees only their team's leagues, read-only", async () => {
    const wrapper = await asTeamAdmin('https://x.il/team/c/')
    expect(leagueBox(wrapper).props('options').map((o) => o.label)).toEqual(['ליגה ב'])
    const labels = wrapper.findAll('button').map((b) => b.text())
    expect(labels).not.toContain('עריכה')
    expect(labels).not.toContain('מחיקה')
    expect(wrapper.find('form').exists()).toBe(false)
  })

  it('team admin with no matching row sees the sync empty state', async () => {
    const wrapper = await asTeamAdmin('https://x.il/team/none')
    expect(wrapper.text()).toContain('לא נמצאה טבלת ליגה עבור הקבוצה')
    expect(wrapper.find('a[href="/admin"]').exists()).toBe(true)
  })

  it('a failed initial load shows an error', async () => {
    mockFetch({ 'GET /api/standings': () => errorRes() })
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('שגיאה בטעינת הטבלה, נסו שוב')
  })

  const LEAGUE_URL = 'https://x.il/league/77/'
  const syncMocks = (teamLeagueUrl) => ({
    'GET /api/standings': () => jsonRes(ROWS),
    'GET /api/leagues': () => jsonRes([{ ibasketball_id: 77, name: 'ליגה א', url: LEAGUE_URL }]),
    'GET /api/teams': () =>
      jsonRes([{ id: 1, ibasketball_team_url: 'https://x.il/team/1/', ibasketball_league_url: teamLeagueUrl }]),
    'GET /api/sync/status': () => jsonRes({ running: false }),
    'POST /api/sync/league/77': () => jsonRes({ status: 'started' }, 202),
  })
  const syncButton = (wrapper) => wrapper.findAll('button').find((b) => b.text() === 'סנכרן תוצאות וטבלה')

  it("full admin syncs the selected league's results and table", async () => {
    mockFetch(syncMocks(LEAGUE_URL))
    const wrapper = await mountView()

    expect(wrapper.find('table.data-table').exists()).toBe(true)
    await syncButton(wrapper).trigger('click')
    await flushPromises()

    expect(global.fetch.mock.calls.map(([u, o]) => `${o?.method ?? 'GET'} ${u}`)).toContain('POST /api/sync/league/77')
    expect(wrapper.text()).toContain('הסנכרון רץ')
  })

  it('fetches /teams once per load', async () => {
    mockFetch(syncMocks(LEAGUE_URL))
    await mountView()
    expect(global.fetch.mock.calls.filter(([u]) => String(u) === '/api/teams')).toHaveLength(1)
  })

  it('defaults to the league ranked first by affinity, not the alphabetical first', async () => {
    const { useAuth } = await import('../composables/useAuth.js')
    useAuth().user.value = { username: 'u', favorite_team_ids: [3] }
    mockFetch({
      'GET /api/standings': () => jsonRes(MULTI),
      // /teams lands after /standings, as it can in production
      'GET /api/teams': () =>
        new Promise((r) =>
          setTimeout(() => r(jsonRes([{ id: 3, name: 'קבוצה ג', ibasketball_team_url: 'https://x.il/team/c/' }])), 20),
        ),
      'GET /api/leagues': () => jsonRes([]),
    })
    const wrapper = await mountView()
    await new Promise((r) => setTimeout(r, 40))
    await flushPromises()
    expect(leagueBox(wrapper).props('modelValue')).toBe('ליגה ב')
  })

  it('team admin sees no league sync button outside their scope', async () => {
    const { useAuth } = await import('../composables/useAuth.js')
    useAuth().user.value = { username: 't', team_id: 1, team_ids: [2] }
    mockFetch({
      ...syncMocks(LEAGUE_URL),
      'GET /api/teams/1': () => jsonRes({ id: 1, name: 'x' }),
      'GET /api/manual-leagues': () => jsonRes({ current_season: 2026, leagues: [] }),
    })
    const wrapper = await mountView()

    expect(syncButton(wrapper)).toBeUndefined()
    expect(global.fetch.mock.calls.some(([u]) => String(u).includes('/sync/league'))).toBe(false)
  })
  // A scoped admin whose team 1 (and optionally 2) is attached to manual leagues; rows/leagues/teams are overridable.
  const MANUAL = { current_season: 2026, leagues: [{ id: 5, name: 'ליגה ידנית', season: 2026 }] }
  async function asManualAdmin({ manual = MANUAL, rows = [], teamIds = [1], teams, leagues = [] } = {}) {
    const { useAuth } = await import('../composables/useAuth.js')
    useAuth().user.value = { username: 'm', team_id: teamIds.length > 1 ? null : 1, team_ids: teamIds }
    mockFetch({
      'GET /api/standings': () => jsonRes(rows),
      'GET /api/teams/1': () => jsonRes({ id: 1, name: 'קבוצה ידנית', manual_league_id: 5 }),
      'GET /api/teams': () => jsonRes(teams ?? [{ id: 1, name: 'קבוצה ידנית', manual_league_id: 5 }]),
      'GET /api/manual-leagues': () => (manual instanceof Error ? errorRes() : jsonRes(manual)),
      'GET /api/leagues': () => jsonRes(leagues),
      'POST /api/standings': () => jsonRes({ ...ROWS[0], id: 9, league_name: 'ליגה ידנית' }, 201),
      'PATCH /api/standings/7': () => jsonRes({ ...ROWS[0], id: 7, league_name: 'ליגה ידנית' }),
    })
    return mountView()
  }
  const postedBody = () => JSON.parse(global.fetch.mock.calls.find(([, o]) => o?.method === 'POST')[1].body)

  it('team admin of an empty manual league can add its first row', async () => {
    const wrapper = await asManualAdmin()
    expect(leagueBox(wrapper).props('modelValue')).toBe('ליגה ידנית')
    const select = wrapper.find('select#standing-league-name')
    expect(select.element.value).toBe('ליגה ידנית')
    expect(wrapper.text()).toContain('אין שורות טבלה עדיין. הוסיפו שורה בטופס.')
    await wrapper.find('#standing-team-name').setValue('קבוצה ידנית')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(postedBody().league_name).toBe('ליגה ידנית')
  })

  it('an empty manual league never suggests a sync, also under all leagues', async () => {
    const wrapper = await asManualAdmin()
    await pickLeague(wrapper, '')
    expect(wrapper.text()).toContain('הוסיפו שורה בטופס')
    expect(wrapper.text()).not.toContain('הריצו סנכרון')
  })

  it('an empty old-season manual league suggests neither a sync nor a missing form', async () => {
    const wrapper = await asManualAdmin({ manual: { current_season: 2026, leagues: [{ id: 5, name: 'ליגה ישנה', season: 2025 }] } })
    expect(leagueBox(wrapper).props('modelValue')).toBe('ליגה ישנה')
    expect(wrapper.text()).toContain('אין שורות טבלה עדיין.')
    expect(wrapper.text()).not.toContain('הוסיפו שורה בטופס')
    expect(wrapper.text()).not.toContain('הריצו סנכרון')
  })

  it('scoped admin gets edit buttons only on rows of leagues they can write', async () => {
    const wrapper = await asManualAdmin({
      teamIds: [1, 2],
      rows: [
        { ...ROWS[0], id: 7, league_name: 'ליגה ידנית' },
        { ...ROWS[0], id: 8, league_name: 'ליגה א', team_name: 'קבוצה ב' },
      ],
      teams: [
        { id: 1, name: 'קבוצה ידנית', manual_league_id: 5 },
        { id: 2, name: 'קבוצה ב', ibasketball_team_url: 'https://x.il/team/b' },
      ],
    })
    await pickLeague(wrapper, '')
    const rowsEls = wrapper.findAll('tbody tr')
    const edits = rowsEls.map((r) => r.findAll('button').some((b) => b.text() === 'עריכה'))
    expect(rowsEls).toHaveLength(2)
    expect(edits.filter(Boolean)).toHaveLength(1)
    expect(rowsEls.find((r) => r.text().includes('קבוצה ב')).findAll('button')).toHaveLength(0)
  })

  it('picker lists only current-season leagues, and editing an old-season row keeps its league', async () => {
    const manual = { current_season: 2026, leagues: [{ id: 5, name: 'ליגה ידנית', season: 2025 }] }
    const wrapper = await asManualAdmin({ manual, rows: [{ ...ROWS[0], id: 7, league_name: 'ליגה ידנית' }] })
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.text()).toContain('הליגה הידנית היא מעונה קודמת')

    await wrapper.findAll('button').find((b) => b.text() === 'עריכה').trigger('click')
    await flushPromises()
    expect(wrapper.find('select#standing-league-name').text()).toContain('ליגה ידנית (2025-26)')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    const patch = global.fetch.mock.calls.find(([, o]) => o?.method === 'PATCH')
    expect(JSON.parse(patch[1].body).league_name).toBe('ליגה ידנית')
  })

  it('a manual league whose name is also an ibasketball league is read-only and says why', async () => {
    const wrapper = await asManualAdmin({
      rows: [{ ...ROWS[0], id: 7, league_name: 'ליגה ידנית' }],
      leagues: [{ ibasketball_id: 1, name: 'ליגה ידנית', url: 'https://x.il/league/1/' }],
    })
    expect(wrapper.text()).toContain('רק מנהל ראשי יכול לערוך את הטבלה')
    expect(wrapper.findAll('button').some((b) => b.text() === 'עריכה')).toBe(false)
    expect(wrapper.find('form').exists()).toBe(false)
  })

  it('scoped admin sees an error when the manual leagues fail to load', async () => {
    const wrapper = await asManualAdmin({ manual: new Error('x') })
    expect(wrapper.text()).toContain('שגיאה בטעינת הטבלה, נסו שוב')
  })

  it('full admin keeps the free-text league field and does not fetch manual leagues', async () => {
    mockFetch({ 'GET /api/standings': () => jsonRes(MULTI) })
    const wrapper = await mountView()
    expect(wrapper.find('input#standing-league-name').exists()).toBe(true)
    expect(global.fetch.mock.calls.some(([u]) => String(u).includes('manual-leagues'))).toBe(false)
  })
})
