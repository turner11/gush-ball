import { flushPromises, mount } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAuth } from '../composables/useAuth'
import PlayerView from './PlayerView.vue'

const PLAYER = {
  id: 3,
  team_id: 1,
  name: 'יוסי כהן',
  jersey_number: 7,
  images: [{ id: 1, url: '/a.jpg' }, { id: 2, url: '/b.jpg' }],
  videos: [],
}

const ROSTER = [
  { id: 2, name: 'אבי לוי', jersey_number: 4, images: [] },
  PLAYER,
  { id: 4, name: 'רון שמש', jersey_number: 9, images: [] },
]

// Team media: only items tagged with player 3 belong on the page.
const RESPONSES = {
  '/api/players/3': PLAYER,
  '/api/teams/1/players': ROSTER,
  '/api/teams/1': { id: 1, name: 'קבוצה א', name_en: 'Team A' },
  '/api/teams/1/games/scorers': [],
  '/api/teams/1/games': [{ id: 5, scheduled_at: '2026-01-10T18:00:00', opponent: { name: 'הפועל עבר' } }],
  '/api/teams/1/images': [
    { id: 10, title: 'אימון', url: '/t1.jpg', player_ids: [3] },
    { id: 11, title: 'אחר', url: '/other.jpg', player_ids: [4] },
    { id: 12, title: 'גמר', url: '/t2.jpg', player_ids: [4, 3] },
  ],
  '/api/teams/1/videos': [
    { id: 20, title: 'הסל המנצח', url: 'https://example.com/v', player_ids: [3] },
    { id: 21, title: 'לא שלו', url: 'https://example.com/w', player_ids: [] },
  ],
}
const okFetch = () =>
  vi.fn((url) => Promise.resolve({ ok: true, status: 200, json: async () => RESPONSES[url] }))

const mounted = []
async function mountAt(path, options = {}) {
  const router = createRouter({
    history: createWebHistory(),
    routes: [
      { path: '/players/:id', component: PlayerView },
      { path: '/admin/login', name: 'admin-login', component: { template: '<div/>' } },
      { path: '/teams', name: 'teams', component: { template: '<div/>' } },
      { path: '/:slug/roster', name: 'roster', component: { template: '<div/>' } },
      { path: '/:slug/admin/players', name: 'admin-players', component: { template: '<div/>' } },
      { path: '/:slug/games/:id/studio', name: 'game-studio', component: { template: '<div/>' } },
      { path: '/:slug/studio', name: 'team-studio', component: { template: '<div/>' } },
      { path: '/:slug', name: 'team-home', component: { template: '<div/>' } },
    ],
  })
  router.push(path)
  await router.isReady()
  const wrapper = mount(PlayerView, { global: { plugins: [router] }, ...options })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

const withPlayer = (overrides) => {
  const base = okFetch()
  global.fetch = vi.fn((url) =>
    url === '/api/players/3' ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ...PLAYER, ...overrides }) }) : base(url),
  )
}

let scrollIntoView
describe('PlayerView', () => {
  beforeEach(() => {
    scrollIntoView = Element.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => {
    mounted.splice(0).forEach((w) => w.unmount()) // a live view would react to the next test's sign-in
    delete Element.prototype.scrollIntoView
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('a coach shows מאמן instead of a jersey number', async () => {
    withPlayer({ is_coach: true, jersey_number: null })
    const wrapper = await mountAt('/players/3')
    expect(wrapper.text()).toContain('מאמן')
    expect(wrapper.text()).not.toContain('#7')
  })

  it('shows birth date and age when present', async () => {
    withPlayer({ birth_date: '2008-03-12', age: 18 })
    const wrapper = await mountAt('/players/3')
    expect(wrapper.text()).toContain('12.03.2008')
    expect(wrapper.text()).toContain('גיל 18')
  })

  it('shows only "גיל: מתחת 16" for a minor', async () => {
    withPlayer({ minor: true, birth_date: null, age: null })
    const wrapper = await mountAt('/players/3')
    expect(wrapper.text()).toContain('גיל: מתחת 16')
    expect(wrapper.text()).not.toContain('תאריך לידה')
  })

  it('admin viewing a minor still sees only "מתחת 16"', async () => {
    withPlayer({ minor: true, birth_date: '2014-03-12', age: 12 })
    const wrapper = await mountAt('/players/3')
    expect(wrapper.text()).toContain('מתחת 16')
    expect(wrapper.text()).not.toContain('12.03.2014')
    expect(wrapper.text()).not.toContain('גיל 12')
  })

  it('renders nothing about birth date when null', async () => {
    withPlayer({})
    const wrapper = await mountAt('/players/3')
    expect(wrapper.text()).not.toContain('תאריך לידה')
  })

  it("hero avatar shows the player's first own photo with its face focus", async () => {
    withPlayer({ images: [{ id: 1, url: '/a.jpg', focus_x: 50, focus_y: 40.5, zoom: 1.5 }] })
    const avatar = (await mountAt('/players/3')).find('[data-testid="player-avatar"]')

    expect(avatar.attributes('src')).toBe('/a.jpg')
    expect(avatar.attributes('style')).toContain('object-position: 50% 40.5%')
    expect(avatar.attributes('style')).toContain('transform: scale(1.5)')
  })

  it('hero avatar prefers the avatar copy', async () => {
    withPlayer({ images: [{ id: 1, url: '/a.jpg', avatar_url: '/a.webp', focus_x: 50, focus_y: 40.5, zoom: 1.5 }] })
    const avatar = (await mountAt('/players/3')).find('[data-testid="player-avatar"]')

    expect(avatar.attributes('src')).toBe('/a.webp')
    expect(avatar.attributes('style')).toBeUndefined()
  })

  it('hero avatar falls back to the default photo when the player has none', async () => {
    withPlayer({ images: [] })
    const avatar = (await mountAt('/players/3')).find('[data-testid="player-avatar"]')

    expect(avatar.attributes('src')).toBe('/default-player.png')
    expect(avatar.attributes('style')).toBeUndefined()
  })

  it('shows personal videos before tagged team videos', async () => {
    withPlayer({ videos: [{ id: 20, title: 'הדגשים שלי', url: 'https://youtu.be/dQw4w9WgXcQ' }] })
    const text = (await mountAt('/players/3')).text()

    expect(text).toContain('הדגשים שלי')
    expect(text).toContain('הסל המנצח')
    expect(text).not.toContain('לא שלו')
    expect(text.indexOf('הדגשים שלי')).toBeLessThan(text.indexOf('הסל המנצח'))
  })

  it('shows the jersey number large, outside the heading, and omits it when unset', async () => {
    global.fetch = okFetch()
    const withNumber = await mountAt('/players/3')
    expect(withNumber.find('header').text()).toContain('#7')
    expect(withNumber.find('h1').text()).not.toContain('#')

    withPlayer({ jersey_number: null })
    expect((await mountAt('/players/3')).find('header').text()).not.toContain('#')
  })

  it('photos block has a "תמונות" h2 like the other sections', async () => {
    global.fetch = okFetch()
    const wrapper = await mountAt('/players/3')
    expect(wrapper.findAll('h2').map((h) => h.text())).toContain('תמונות')
  })

  it('links the team name and logo to the team hub', async () => {
    global.fetch = okFetch()
    const link = (await mountAt('/players/3')).findAll('a').find((a) => a.text() === 'קבוצה א')

    expect(link.attributes('href')).toBe('/team_a')
    expect(link.find('img').attributes('src')).toBe('/logo.jpg')
  })

  it("shows the player's own images, then team images they're tagged in (newest first)", async () => {
    global.fetch = okFetch()
    const wrapper = await mountAt('/players/3')

    expect(wrapper.text()).toContain('יוסי כהן')
    expect(wrapper.findAll('ul img').map((i) => i.attributes('src'))).toEqual([
      '/a.jpg',
      '/b.jpg',
      '/t2.jpg',
      '/t1.jpg',
    ])
  })

  it("a tagged team image without a title uses the player's name as alt", async () => {
    global.fetch = vi.fn((url) =>
      Promise.resolve({ ok: true, status: 200, json: async () => (url === '/api/teams/1/images' ? [{ id: 10, title: '', url: '/t1.jpg', player_ids: [3] }] : RESPONSES[url]) }),
    )
    const wrapper = await mountAt('/players/3')

    expect(wrapper.find('img[src="/t1.jpg"]').attributes('alt')).toBe('יוסי כהן')
    expect(wrapper.find('button[aria-label="הגדלת תמונה: יוסי כהן"] img[src="/t1.jpg"]').exists()).toBe(true)
  })

  describe('teammate nav (#384)', () => {
    const NAV = 'nav[aria-label="ניווט בין שחקני הקבוצה"]'
    const links = async (id) => {
      const base = okFetch()
      global.fetch = vi.fn((url) => {
        const p = ROSTER.find((r) => url === `/api/players/${r.id}`)
        return p ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ...p, team_id: 1, videos: [] }) }) : base(url)
      })
      return (await mountAt(`/players/${id}`)).findAll(`${NAV} a`)
    }

    it.each([
      [2, ['/players/3'], 'השחקן הבא'],
      [3, ['/players/2', '/players/4'], 'השחקן הקודם'],
      [4, ['/players/3'], 'השחקן הקודם'],
    ])('player %i links to its neighbours in roster order', async (id, hrefs, firstLabel) => {
      const a = await links(id)

      expect(a.map((l) => l.attributes('href'))).toEqual(hrefs)
      expect(a[0].attributes('aria-label')).toMatch(new RegExp('^' + firstLabel))
    })

    it('is hidden when the team has a single player', async () => {
      const base = okFetch()
      global.fetch = vi.fn((url) =>
        url === '/api/teams/1/players' ? Promise.resolve({ ok: true, status: 200, json: async () => [PLAYER] }) : base(url),
      )

      expect((await mountAt('/players/3')).find(NAV).exists()).toBe(false)
    })
  })

  describe('photo lightbox (#383)', () => {
    let wrapper
    afterEach(() => {
      wrapper?.unmount()
      document.documentElement.dir = ''
    })
    const open = async (index) => {
      global.fetch = okFetch()
      wrapper = await mountAt('/players/3', { attachTo: document.body })
      const thumb = wrapper.findAll('ul button')[index]
      await thumb.trigger('click')
      return thumb
    }
    const shown = () => wrapper.find('dialog img').attributes('src')

    it('clicking a photo opens it full-size in a modal dialog', async () => {
      await open(1)

      expect(wrapper.find('dialog').element.open).toBe(true)
      expect(shown()).toBe('/b.jpg')
      expect(wrapper.find('dialog img').classes()).toContain('object-contain')
      expect(wrapper.findAll('ul button')[0].attributes('aria-label')).toContain('יוסי כהן')
    })

    it('next/prev cycle through all photos and wrap', async () => {
      await open(3)
      expect(shown()).toBe('/t1.jpg')
      await wrapper.find('[aria-label="התמונה הבאה"]').trigger('click')
      expect(shown()).toBe('/a.jpg')
      await wrapper.find('[aria-label="התמונה הקודמת"]').trigger('click')
      expect(shown()).toBe('/t1.jpg')
    })

    it('arrow keys are direction-aware (RTL: ArrowLeft = next)', async () => {
      document.documentElement.dir = 'rtl'
      await open(0)
      await wrapper.find('dialog').trigger('keydown', { key: 'ArrowLeft' })
      expect(shown()).toBe('/b.jpg')
      await wrapper.find('dialog').trigger('keydown', { key: 'ArrowRight' })
      expect(shown()).toBe('/a.jpg')
    })

    it('Esc (native close) clears the lightbox and returns focus to the clicked thumbnail', async () => {
      const thumb = await open(1)
      wrapper.find('dialog').element.close()
      await flushPromises()

      expect(wrapper.find('dialog img').exists()).toBe(false)
      expect(wrapper.find('dialog').element.open).toBe(false)
      expect(document.activeElement).toBe(thumb.element)
    })
  })

  it('shows the English name, sets the title and Person JSON-LD', async () => {
    const fetchMock = okFetch()
    global.fetch = vi.fn((url) => (url === '/api/players/3' ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ...PLAYER, name_en: 'Yossi Cohen' }) }) : fetchMock(url)))
    const wrapper = await mountAt('/players/3')

    expect(wrapper.find('bdi[lang="en"]').text()).toBe('Yossi Cohen')
    expect(wrapper.text()).toContain('כל השחקנים של קבוצה א')
    expect(document.title).toBe('יוסי כהן · קבוצה א · Yossi Cohen · כדורסל')
    const ld = JSON.parse(document.head.querySelector('script[data-page]').textContent)
    expect(ld['@type']).toBe('Person')
    expect(ld.alternateName).toBe('Yossi Cohen')
    expect(ld.memberOf.url).toMatch(/\/team_a$/)
    expect(ld.image).toBe('/a.jpg')
  })

  it.each([
    ['succeeds', (base, url) => base(url)],
    ['fails', () => ({ ok: false, status: 500, statusText: 'Error', json: async () => ({}) })],
  ])('ignores a stale load that %s after the user navigates to another player', async (_, staleResult) => {
    const base = okFetch()
    let release
    let held = 0
    const gate = new Promise((r) => (release = r))
    const player4 = { ...PLAYER, id: 4, name: 'דני לוי' }
    global.fetch = vi.fn((url) => {
      if (url === '/api/players/4') return Promise.resolve({ ok: true, status: 200, json: async () => player4 })
      if (url === '/api/teams/1/videos' && !held++) return gate.then(() => staleResult(base, url)) // holds only player 3's load open
      return base(url)
    })
    const wrapper = await mountAt('/players/3')
    await wrapper.vm.$router.push('/players/4')
    await flushPromises() // player 4 finished first
    release()
    await flushPromises()

    expect(document.title).toContain('דני לוי')
    expect(JSON.parse(document.head.querySelector('script[data-page]').textContent).name).toBe('דני לוי')
    expect(wrapper.text()).toContain('דני לוי')
  })

  it('shows only the videos the player is tagged in', async () => {
    global.fetch = okFetch()
    const text = (await mountAt('/players/3')).text()

    expect(text).toContain('הסל המנצח')
    expect(text).not.toContain('לא שלו')
  })

  it('tells not-found apart from a failed load', async () => {
    global.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) }))
    document.head.querySelectorAll('script[data-page]').forEach((el) => el.remove())
    expect((await mountAt('/players/9')).text()).toContain('השחקן לא נמצא')
    expect(document.head.querySelector('script[data-page]')).toBeNull()
    global.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 500, statusText: 'Error', json: async () => ({}) }))
    const wrapper = await mountAt('/players/3')
    expect(wrapper.find('[role="alert"]').text()).toContain('שגיאה בטעינת השחקן')
    global.fetch = okFetch()
    await wrapper.findAll('button').find((b) => b.text() === 'נסו שוב').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('h1').exists()).toBe(true)
  })

  it('"כל השחקנים" links to the player own team roster', async () => {
    global.fetch = okFetch()
    const wrapper = await mountAt('/players/3')

    const link = wrapper.findAll('a').find((a) => a.text().includes('כל השחקנים'))
    expect(link.attributes('href')).toBe('/1/roster')
  })

  describe('self-edit (#329)', () => {
    const signIn = async (me, overrides = {}) => {
      const fetchMock = okFetch()
      global.fetch = vi.fn((url, options) =>
        url in overrides
          ? Promise.resolve({ ok: true, status: 200, json: async () => overrides[url] })
          : url === '/api/auth/me'
          ? me
            ? Promise.resolve({ ok: true, status: 200, json: async () => me })
            : Promise.resolve({ ok: false, status: 401, statusText: 'Unauthorized', json: async () => ({}) })
          : fetchMock(url, options),
      )
      await useAuth().checkSession()
    }

    it('shows the edit entry only for the linked user', async () => {
      await signIn({ username: 'a', player_ids: [3] })
      expect((await mountAt('/players/3')).text()).toContain('עריכת הפרופיל שלי')
      await signIn({ username: 'a', player_ids: [4] })
      expect((await mountAt('/players/3')).text()).not.toContain('עריכת הפרופיל שלי')
      await signIn(null)
      expect((await mountAt('/players/3')).text()).not.toContain('עריכת הפרופיל שלי')
    })

    // Empty needs the player's own media and the tagged team media gone.
    const EMPTY = { '/api/players/3': { ...PLAYER, images: [], videos: [] }, '/api/teams/1/images': [], '/api/teams/1/videos': [] }
    const buttonNamed = (wrapper, text) => wrapper.findAll('button').find((b) => b.text() === text)

    it("the owner's empty photos and videos prompt opens the editor (#385)", async () => {
      await signIn({ username: 'a', player_ids: [3] }, EMPTY)
      const wrapper = await mountAt('/players/3')
      await buttonNamed(wrapper, 'הוספת סרטון לעמוד שלי').trigger('click')
      expect(wrapper.find('#player-video-title').exists()).toBe(true)
      expect(wrapper.find('#profile-form').exists()).toBe(false)
      await buttonNamed(wrapper, 'סגירה').trigger('click')
      await buttonNamed(wrapper, 'הוספת תמונות').trigger('click')
      expect(wrapper.find('#profile-form').exists()).toBe(true)
      expect(buttonNamed(wrapper, 'עריכת הפרופיל שלי').attributes('aria-expanded')).toBe('true')
      expect(buttonNamed(wrapper, 'הוספת תמונות')).toBeUndefined()
    })

    it('visitors get a muted line, no upload prompt (#385)', async () => {
      for (const me of [{ username: 'a', player_ids: [4], team_ids: [] }, null]) {
        await signIn(me, EMPTY)
        const wrapper = await mountAt('/players/3')
        expect(wrapper.findAll('h2').map((h) => h.text())).toContain('תמונות')
        expect(wrapper.text()).toContain('אין תמונות עדיין')
        expect(buttonNamed(wrapper, 'הוספת תמונות')).toBeUndefined()
        expect(buttonNamed(wrapper, 'הוספת סרטון לעמוד שלי')).toBeUndefined()
        expect(wrapper.find('.empty-state').exists()).toBe(false)
        expect(wrapper.text()).not.toContain('סרטונים')
      }
    })

    it('saving sends only the name fields and updates the heading', async () => {
      await signIn({ username: 'a', player_ids: [3] })
      const wrapper = await mountAt('/players/3')
      const base = global.fetch
      global.fetch = vi.fn((url, options) =>
        options?.method === 'PATCH'
          ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ...PLAYER, name: 'חדש' }) })
          : base(url, options),
      )
      await wrapper.findAll('button').find((b) => b.text().includes('עריכת הפרופיל שלי')).trigger('click')
      await wrapper.find('#profile-name').setValue('חדש')
      await wrapper.find('form').trigger('submit')
      await flushPromises()

      const [url, options] = global.fetch.mock.calls.find(([, o]) => o?.method === 'PATCH')
      expect(url).toBe('/api/teams/1/players/3')
      expect(JSON.parse(options.body)).toEqual({ name: 'חדש', name_en: null })
      expect(wrapper.find('h1').text()).toContain('חדש')
    })
  })

  describe('team admin edit (#468)', () => {
    const edit = (w) => w.findAll('button').find((b) => b.text() === 'עריכת מדיה')

    it('team admin gets a manage link to /1/admin/players?edit=3 and a media-only inline form', async () => {
      global.fetch = okFetch()
      useAuth().user.value = { username: 'a', team_ids: [1], player_ids: [] }
      const wrapper = await mountAt('/players/3')
      expect(wrapper.findAll('a').find((a) => a.text() === 'ניהול שחקן').attributes('href')).toBe('/1/admin/players?edit=3')
      await edit(wrapper).trigger('click')
      expect(wrapper.find('#profile-form').exists()).toBe(true)
      expect(wrapper.find('#profile-name').exists()).toBe(false)
      expect(wrapper.text()).toContain('תמונות')
      expect(wrapper.find('#profile-form #player-video-title').exists()).toBe(false)
    })

    const PERSONAL = { id: 30, title: 'אישי', url: 'https://youtu.be/aaaaaaaaaaa' }
    const withPersonal = () => {
      const base = okFetch()
      let videos = [PERSONAL]
      global.fetch = vi.fn((url, options) => {
        if (url === '/api/players/3') return Promise.resolve({ ok: true, status: 200, json: async () => ({ ...PLAYER, videos }) })
        if (url === '/api/players/3/videos' && options?.method === 'POST')
          return Promise.resolve({ ok: true, status: 201, json: async () => ({ id: 31, title: 'חדש', url: 'https://youtu.be/bbbbbbbbbbb' }) })
        if (options?.method === 'DELETE') {
          videos = []
          return Promise.resolve({ ok: true, status: 204, json: async () => null })
        }
        return base(url, options)
      })
    }

    it('team admin adds a video from the videos section', async () => {
      withPersonal()
      useAuth().user.value = { username: 'a', team_ids: [1], player_ids: [] }
      const wrapper = await mountAt('/players/3')
      await wrapper.findAll('button').find((b) => b.text() === 'הוספת סרטון לשחקן').trigger('click')
      await wrapper.find('#player-video-title').setValue('חדש')
      await wrapper.find('#player-video-url').setValue('https://youtu.be/bbbbbbbbbbb')
      await wrapper.find('[data-testid="add-video"]').trigger('click')
      await flushPromises()
      expect(global.fetch).toHaveBeenCalledWith('/api/players/3/videos', expect.objectContaining({ method: 'POST' }))
      expect(wrapper.text()).toContain('חדש')
    })

    it('editors delete only personal videos; tagged team videos are labelled', async () => {
      withPersonal()
      useAuth().user.value = { username: 'a', team_ids: [1], player_ids: [] }
      const wrapper = await mountAt('/players/3')
      const removes = wrapper.findAll('button').filter((b) => b.text() === 'הסרה')
      expect(removes).toHaveLength(1)
      expect(wrapper.text()).toContain('מקושר מסרטוני הקבוצה')
      await removes[0].trigger('click')
      await flushPromises()
      expect(global.fetch).toHaveBeenCalledWith('/api/players/3/videos/30', expect.objectContaining({ method: 'DELETE' }))
      expect(wrapper.text()).not.toContain('אישי')
    })

    it('visitors see no add, delete or linked badge', async () => {
      withPersonal()
      useAuth().user.value = null
      const wrapper = await mountAt('/players/3')
      expect(wrapper.text()).toContain('אישי')
      expect(wrapper.findAll('button').filter((b) => b.text() === 'הסרה')).toHaveLength(0)
      expect(wrapper.text()).not.toContain('מקושר מסרטוני הקבוצה')
      expect(wrapper.text()).not.toContain('הוספת סרטון')
    })

    it('marks the first image as main and a click on another sets it main (#557)', async () => {
      const base = okFetch()
      const swapped = [{ id: 1, url: '/b.jpg' }, { id: 2, url: '/a.jpg' }]
      global.fetch = vi.fn((url, options) =>
        url === '/api/players/3/images/2/main'
          ? Promise.resolve({ ok: true, status: 200, json: async () => swapped })
          : base(url, options),
      )
      useAuth().user.value = { username: 'a', team_ids: [1], player_ids: [] }
      const wrapper = await mountAt('/players/3')
      await edit(wrapper).trigger('click')
      const rows = wrapper.findAll('#profile-form li')
      expect(rows[0].text()).toContain('תמונה ראשית')
      expect(rows[0].find('[aria-label="הגדרה כתמונה ראשית"]').exists()).toBe(false)
      await rows[1].find('[aria-label="הגדרה כתמונה ראשית"]').trigger('click')
      await flushPromises()
      expect(global.fetch).toHaveBeenCalledWith('/api/players/3/images/2/main', expect.objectContaining({ method: 'POST' }))
      expect(wrapper.find('[data-testid="player-avatar"]').attributes('src')).toBe('/b.jpg')
    })

    it('bulk photo upload adds every picked photo', async () => {
      const base = okFetch()
      let uploads = 0
      let posts = 0
      let release
      const gate = new Promise((resolve) => (release = resolve)) // both POSTs resolve in the same tick
      const ok = (body) => ({ ok: true, status: 200, json: async () => body })
      global.fetch = vi.fn((url, options) => {
        if (url === '/api/uploads') return Promise.resolve(ok({ url: `/new${++uploads}.jpg` }))
        if (url === '/api/players/3/images') {
          const n = ++posts
          const image = ok({ id: 100 + n, url: `/new${n}.jpg` })
          return gate.then(() => image)
        }
        return base(url, options)
      })
      useAuth().user.value = { username: 'a', team_ids: [1], player_ids: [] }
      const wrapper = await mountAt('/players/3')
      await edit(wrapper).trigger('click')
      const before = wrapper.findAll('#profile-form li').length
      const input = wrapper.find('#profile-form input[type="file"]')
      const files = ['x.png', 'y.png'].map((name) => new File(['a'], name, { type: 'image/png' }))
      Object.defineProperty(input.element, 'files', { value: files, configurable: true })
      await input.trigger('change')
      await flushPromises()
      release()
      await flushPromises()

      expect(wrapper.findAll('#profile-form li')).toHaveLength(before + 2)
    })

    it('preview hides the manage link', async () => {
      global.fetch = okFetch()
      const { previewMode } = await import('../composables/useAuth')
      previewMode.value = 'member'
      useAuth().user.value = { username: 'a', team_ids: [1], player_ids: [] }
      expect((await mountAt('/players/3')).text()).not.toContain('ניהול שחקן')
      previewMode.value = null
    })

    it("preview hides the admin edit but keeps a linked player's own edit", async () => {
      global.fetch = okFetch()
      const { previewMode } = await import('../composables/useAuth')
      previewMode.value = 'member'
      useAuth().user.value = { username: 'a', team_ids: [1], player_ids: [] }
      expect(edit(await mountAt('/players/3'))).toBeUndefined()
      useAuth().user.value = { username: 'a', team_ids: [1], player_ids: [3] }
      expect((await mountAt('/players/3')).text()).toContain('עריכת הפרופיל שלי')
      previewMode.value = null
    })

    it("anonymous preview hides a linked player's own edit", async () => {
      global.fetch = okFetch()
      const { previewMode } = await import('../composables/useAuth')
      previewMode.value = 'anonymous'
      useAuth().user.value = { username: 'a', team_ids: [], player_ids: [3] }
      expect((await mountAt('/players/3')).text()).not.toContain('עריכת הפרופיל שלי')
      previewMode.value = null
    })
  })

  describe('public highlights (#683)', () => {
    const clip = { id: 1, game_id: 5, section: 'שליש ראשון', note: null, source_url: 'https://www.youtube.com/watch?v=abcdefghijk', start: 10, end: 20, player_ids: [3] }
    it('lists the highlight clips under היילייטס', async () => {
      withPlayer({ highlights: [clip] })
      const wrapper = await mountAt('/players/3')
      expect(wrapper.findAll('h2').map((h) => h.text())).toContain('היילייטס')
      expect(wrapper.text()).toContain('נגד הפועל עבר')
    })
    it('are grouped under a heading per game', async () => {
      withPlayer({ highlights: [clip, { ...clip, id: 2, game_id: 6, source_url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' }, { ...clip, id: 3, game_id: 5 }] })
      const wrapper = await mountAt('/players/3')
      expect(wrapper.findAll('h3').map((h) => h.text()).filter((t) => t.startsWith('נגד'))).toEqual([expect.stringContaining('הפועל עבר')])
      expect(wrapper.findAll('iframe')).toHaveLength(1)
    })
    it('labels a clip by the other tagged players, not the pages own', async () => {
      const other = { ...clip, id: 2, source_url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', player_ids: [3, 4] }
      withPlayer({ highlights: [clip, other] })
      const labels = (await mountAt('/players/3')).findAll('ul button').map((b) => b.text()).filter(Boolean)
      expect(labels[0]).toContain('היילייט 1')
      expect(labels[1]).toContain('רון שמש')
      expect(labels[1]).not.toContain('יוסי כהן')
    })
    it('?clip= selects the highlight', async () => {
      withPlayer({ highlights: [clip, { ...clip, id: 2, source_url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' }] })
      const wrapper = await mountAt('/players/3?clip=2', { attachTo: document.body })
      expect(wrapper.get('iframe').attributes('src')).toContain('bbbbbbbbbbb')
      expect(scrollIntoView.mock.contexts.map((el) => el.id)).toEqual(['highlight-2'])
      wrapper.unmount()
    })
    it('an anonymous visitor gets the message', async () => {
      withPlayer({ highlights: [clip] })
      useAuth().user.value = null
      useAuth().checked.value = true
      const wrapper = await mountAt('/players/3?clip=99', { attachTo: document.body })
      expect(wrapper.get('[data-test="clip-unavailable"]').text()).toContain('התחברו')
      expect(scrollIntoView).not.toHaveBeenCalled()
      wrapper.unmount()
    })
    it('moving to another player reveals the clip there, not on the old page', async () => {
      const both = { ...clip, player_ids: [3, 4] }
      const base = okFetch()
      let release
      const gate = new Promise((resolve) => (release = resolve))
      const respond = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body })
      global.fetch = vi.fn((url) =>
        url === '/api/players/3' ? respond({ ...PLAYER, highlights: [both] })
          : url === '/api/players/4' ? gate.then(() => respond({ ...PLAYER, id: 4, name: 'רון שמש', highlights: [both] }))
          : base(url),
      )
      const wrapper = await mountAt('/players/3', { attachTo: document.body })
      await wrapper.vm.$router.push('/players/4?clip=1')
      await flushPromises()
      expect(scrollIntoView).not.toHaveBeenCalled()
      release()
      await flushPromises()
      expect(scrollIntoView.mock.contexts.map((el) => el.id)).toEqual(['highlight-1'])
      wrapper.unmount()
    })
    it('fetches the games only when there are highlights', async () => {
      withPlayer({ highlights: [] })
      await mountAt('/players/3')
      expect(global.fetch.mock.calls.map(([u]) => u)).not.toContain('/api/teams/1/games')
      withPlayer({ highlights: [clip] })
      await mountAt('/players/3')
      expect(global.fetch.mock.calls.map(([u]) => u)).toContain('/api/teams/1/games')
    })
    it('has no such section when there are none', async () => {
      withPlayer({ highlights: [] })
      expect((await mountAt('/players/3')).text()).not.toContain('היילייטס')
    })
  })

  describe('private video briefing (#670)', () => {
    const ITEMS = [{ id: 1, game_id: null, section: 'פתיחה', note: 'נתחיל בהגנה', source_url: 'https://www.youtube.com/watch?v=abcdefghijk', start: 90, end: 120, player_ids: [3] }]
    const TITLE = 'תדריך וידאו אישי'
    const respond = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body })
    const signInWith = async (briefing, me = { username: 'a', player_ids: [3] }) => {
      const base = okFetch()
      global.fetch = vi.fn((url, options) =>
        url === '/api/auth/me' ? respond(me)
          : url === '/api/players/3' ? respond({ ...PLAYER, briefing })
          : base(url),
      )
      await useAuth().checkSession()
    }

    it('is hidden when the API sends no briefing or in the anonymous preview', async () => {
      await signInWith(null)
      expect((await mountAt('/players/3')).text()).not.toContain(TITLE)
      await signInWith(ITEMS, { username: 'a', is_full_admin: true, player_ids: [] })
      const { previewMode } = await import('../composables/useAuth')
      previewMode.value = 'anonymous'
      expect((await mountAt('/players/3')).text()).not.toContain(TITLE)
      previewMode.value = null
    })

    it('is hidden from an admin in the member preview but kept for the linked player', async () => {
      await signInWith(ITEMS, { username: 'a', is_full_admin: true, player_ids: [] })
      const { previewMode } = await import('../composables/useAuth')
      previewMode.value = 'member'
      expect((await mountAt('/players/3')).text()).not.toContain(TITLE)
      previewMode.value = null
      await signInWith(ITEMS)
      previewMode.value = 'member'
      expect((await mountAt('/players/3')).text()).toContain(TITLE)
      previewMode.value = null
    })

    it('orders sections: statistics, photos, briefing, highlights, videos (#747)', async () => {
      const base = okFetch()
      const scorer = { game_id: 1, scheduled_at: '2026-03-01T18:00:00', opponent_name: 'יריבה 1', player_id: 3, name: 'x', jersey_number: 1, points: 12 }
      global.fetch = vi.fn((url) =>
        url === '/api/auth/me' ? respond({ username: 'a', player_ids: [3] })
          : url === '/api/players/3' ? respond({ ...PLAYER, briefing: ITEMS, highlights: [{ ...ITEMS[0], id: 2, game_id: 5 }] })
          : url === '/api/teams/1/games/scorers' ? respond([scorer])
          : base(url),
      )
      await useAuth().checkSession()
      const wrapper = await mountAt('/players/3')
      expect(wrapper.findAll('h2').map((h) => h.text())).toEqual(['סטטיסטיקה', 'תמונות', TITLE, 'היילייטס', 'סרטונים'])
    })

    it('the linked player sees the clips read-only', async () => {
      await signInWith(ITEMS)
      const wrapper = await mountAt('/players/3')
      expect(wrapper.text()).toContain(TITLE)
      expect(wrapper.text()).toContain('פתיחה')
      expect(wrapper.find('iframe').attributes('src')).toContain('start=90&end=120')
      expect(wrapper.find('[aria-controls="player-briefing-editor"]').exists()).toBe(false)
      expect(global.fetch.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(false)
    })

    const TWO = [
      { id: 1, game_id: null, section: null, note: 'א', source_url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', start: null, end: null, player_ids: [3] },
      { id: 2, game_id: null, section: null, note: 'ב', source_url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', start: null, end: null, player_ids: [3] },
    ]

    describe('unread cue (#750)', () => {
      const seenCalls = () => global.fetch.mock.calls.filter((c) => c[0] === '/api/players/3/briefing/seen')

      it('marks the briefing seen for the linked player with an unread briefing', async () => {
        await signInWith(TWO, { username: 'a', player_ids: [3], unread_briefing_player_ids: [3] })
        await mountAt('/players/3')
        await flushPromises()
        expect(seenCalls()).toHaveLength(1)
        expect(seenCalls()[0][1].method).toBe('POST')
        expect(JSON.parse(seenCalls()[0][1].body)).toEqual({ clip_ids: [1, 2] })
        expect(useAuth().user.value.unread_briefing_player_ids).not.toContain(3)
      })

      it('marks it seen when /auth/me resolves after the player has loaded', async () => {
        const base = okFetch()
        let resolveMe
        const me = new Promise((r) => { resolveMe = r })
        global.fetch = vi.fn((url) =>
          url === '/api/auth/me' ? me
            : url === '/api/players/3' ? respond({ ...PLAYER, briefing: TWO })
            : base(url),
        )
        useAuth().user.value = null // a fresh page load: nobody is signed in yet
        const session = useAuth().checkSession()
        await mountAt('/players/3')
        await flushPromises()
        expect(seenCalls()).toHaveLength(0)
        resolveMe({ ok: true, status: 200, json: async () => ({ username: 'a', player_ids: [3], unread_briefing_player_ids: [3] }) })
        await session
        await flushPromises()
        expect(seenCalls()).toHaveLength(1)
      })

      it('does not mark it seen when nothing is unread, for an admin, or in the anonymous preview', async () => {
        const { previewMode } = await import('../composables/useAuth')
        const seenAfter = async (me, preview = null) => {
          await signInWith(TWO, me)
          previewMode.value = preview
          const wrapper = await mountAt('/players/3')
          await flushPromises()
          const count = seenCalls().length
          wrapper.unmount()
          previewMode.value = null
          return count
        }
        expect(await seenAfter(undefined)).toBe(0)
        expect(await seenAfter({ username: 'a', is_full_admin: true, player_ids: [], unread_briefing_player_ids: [3] })).toBe(0)
        expect(await seenAfter({ username: 'a', player_ids: [3], unread_briefing_player_ids: [3] }, 'anonymous')).toBe(0)
      })
    })

    it('the briefing plays in one player with a list', async () => {
      await signInWith(TWO)
      const wrapper = await mountAt('/players/3')
      expect(wrapper.findAll('iframe')).toHaveLength(1)
      const buttons = wrapper.findAll('ul button').filter((b) => b.text() === 'א' || b.text() === 'ב')
      expect(buttons).toHaveLength(2)
      await buttons[1].trigger('click')
      expect(wrapper.find('iframe').attributes('src')).toContain('bbbbbbbbbbb')
    })

    it('?clip= cues the personal briefing clip for the linked player', async () => {
      await signInWith(TWO)
      const wrapper = await mountAt('/players/3?clip=2', { attachTo: document.body })
      expect(wrapper.find('iframe').attributes('src')).toContain('bbbbbbbbbbb')
      expect(scrollIntoView.mock.contexts.map((el) => el.id)).toEqual(['briefing-2'])
      wrapper.unmount()
    })

    it('a clip in both highlights and briefing has one element per list', async () => {
      const base = okFetch()
      global.fetch = vi.fn((url) =>
        url === '/api/auth/me' ? respond({ username: 'a', player_ids: [3] })
          : url === '/api/players/3' ? respond({ ...PLAYER, briefing: [TWO[0]], highlights: [TWO[0]] })
          : base(url),
      )
      await useAuth().checkSession()
      const wrapper = await mountAt('/players/3', { attachTo: document.body })
      expect(document.querySelectorAll('#highlight-1')).toHaveLength(1)
      expect(document.querySelectorAll('#briefing-1')).toHaveLength(1)
      wrapper.unmount()
    })

    it('a profile save keeps the briefing', async () => {
      await signInWith(ITEMS)
      const wrapper = await mountAt('/players/3')
      await wrapper.find('[aria-controls="profile-form"]').trigger('click')
      wrapper.findComponent({ name: 'PlayerProfileForm' }).vm.$emit('saved', { ...PLAYER, images: [], videos: [] })
      await flushPromises()
      expect(wrapper.text()).toContain(TITLE)
    })

    it('a profile save keeps the caption editor (#739)', async () => {
      const base = okFetch()
      const clip = { id: 1, game_id: 5, section: null, note: 'כיתוב', source_url: 'https://www.youtube.com/watch?v=abcdefghijk', start: null, end: null, player_ids: [3] }
      global.fetch = vi.fn((url, options) =>
        url === '/api/auth/me' ? Promise.resolve({ ok: true, status: 200, json: async () => ({ username: 'a', player_ids: [3] }) })
          : url === '/api/players/3' ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ...PLAYER, highlights: [clip], can_edit_briefing: true }) })
          : base(url, options),
      )
      await useAuth().checkSession()
      const wrapper = await mountAt('/players/3')
      await wrapper.find('[aria-controls="profile-form"]').trigger('click')
      wrapper.findComponent({ name: 'PlayerProfileForm' }).vm.$emit('saved', { ...PLAYER, images: [], videos: [] })
      await flushPromises()
      expect(wrapper.find('[aria-label="עריכת כיתוב לסרטון 1"]').exists()).toBe(true)
      wrapper.unmount()
    })
  })

  describe('highlight captions (#739)', () => {
    const yt = (id, extra = {}) => ({ id, game_id: 5, section: null, note: `כיתוב ${id}`, source_url: `https://www.youtube.com/watch?v=${String(id).repeat(11)}`, start: null, end: null, player_ids: [3], ...extra })
    const respond = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body })
    const EDIT = '[aria-label="עריכת כיתוב לסרטון 1"]'
    const mounted = []
    afterEach(() => {
      mounted.splice(0).forEach((w) => w.unmount())
    })
    // `players` maps a player id to its payload; unknown ids fall back to the base mock.
    const setup = async ({ players = {}, me = null, patch } = {}) => {
      const base = okFetch()
      global.fetch = vi.fn((url, options) => {
        if (url === '/api/auth/me') return me ? respond(me) : Promise.resolve({ ok: false, status: 401, statusText: 'Unauthorized', json: async () => ({}) })
        const id = /^\/api\/players\/(\d+)$/.exec(url)?.[1]
        if (id && players[id]) return respond(players[id])
        if (options?.method === 'PATCH') return respond(patch(url, options))
        return base(url, options)
      })
      await useAuth().checkSession()
    }
    const open = async (path = '/players/3') => {
      const wrapper = await mountAt(path, { attachTo: document.body })
      mounted.push(wrapper)
      return wrapper
    }
    const button = (wrapper, text) => wrapper.findAll('button').find((b) => b.text() === text)

    it('the caption editor needs can_edit_briefing and has no remove button', async () => {
      await setup({ players: { 3: { ...PLAYER, highlights: [yt(1)], can_edit_briefing: true } } })
      const editor = await open()
      expect(editor.find(EDIT).exists()).toBe(true)
      expect(editor.text()).not.toContain('הסרה מההיילייטס')
      await setup({ players: { 3: { ...PLAYER, highlights: [yt(1)], briefing: [yt(1)], can_edit_briefing: false } }, me: { username: 'a', player_ids: [3] } })
      const reader = await open()
      expect(reader.find(EDIT).exists()).toBe(false)
      expect(reader.text()).toContain('כיתוב 1')
    })

    it('the admin preview hides the caption editor', async () => {
      const { previewMode } = await import('../composables/useAuth')
      await setup({ players: { 3: { ...PLAYER, highlights: [yt(1)], can_edit_briefing: true } } })
      previewMode.value = 'member'
      try {
        expect((await open()).find(EDIT).exists()).toBe(false)
      } finally {
        previewMode.value = null
      }
    })

    it('saving shows the new caption in the list and the briefing, and announces it', async () => {
      await setup({
        me: { username: 'a', player_ids: [3] },
        players: { 3: { ...PLAYER, highlights: [yt(1), yt(2)], briefing: [yt(1)], can_edit_briefing: true } },
        patch: () => ({ ...yt(1, { note: 'חדש' }), team_id: 1, is_highlight: true }),
      })
      const wrapper = await open()
      await wrapper.get(EDIT).trigger('click')
      await wrapper.get('textarea').setValue('חדש')
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      const patchCall = global.fetch.mock.calls.find((c) => c[1]?.method === 'PATCH')
      expect(patchCall[0]).toBe('/api/teams/1/clips/1')
      expect(JSON.parse(patchCall[1].body)).toEqual({ note: 'חדש' })
      expect(wrapper.get('[aria-current]').text()).toContain('חדש')
      expect(wrapper.text().match(/חדש/g).length).toBeGreaterThanOrEqual(3) // row, caption under the player, briefing
      expect(wrapper.get('[aria-live="polite"][data-test="highlights-saved"]').text()).toBe('הכיתוב נשמר')
      expect(global.fetch.mock.calls.filter((c) => c[0] === '/api/players/3')).toHaveLength(1)
    })

    it('the saved message clears when the form reopens and on another player', async () => {
      await setup({
        players: {
          3: { ...PLAYER, highlights: [yt(1)], can_edit_briefing: true },
          4: { ...PLAYER, id: 4, highlights: [yt(1)], can_edit_briefing: true },
        },
        patch: () => ({ ...yt(1, { note: 'חדש' }), team_id: 1 }),
      })
      const wrapper = await open()
      const msg = () => wrapper.get('[data-test="highlights-saved"]').text()
      const save = async () => {
        await wrapper.get(EDIT).trigger('click')
        await wrapper.get('form').trigger('submit')
        await flushPromises()
      }
      await save()
      expect(msg()).toBe('הכיתוב נשמר')
      await wrapper.get(EDIT).trigger('click')
      expect(msg()).toBe('')
      await button(wrapper, 'ביטול').trigger('click')
      await save()
      expect(msg()).toBe('הכיתוב נשמר')
      await wrapper.vm.$router.push('/players/4')
      await flushPromises()
      expect(msg()).toBe('')
    })

    it('switching rows drops an open caption form without saving it', async () => {
      await setup({ players: { 3: { ...PLAYER, highlights: [yt(1), yt(2)], can_edit_briefing: true } } })
      const wrapper = await open()
      await wrapper.get(EDIT).trigger('click')
      await wrapper.get('textarea').setValue('טיוטה')
      await button(wrapper, 'כיתוב 2').trigger('click')
      expect(wrapper.find('form').exists()).toBe(false)
      expect(global.fetch.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(false)
    })

    it('an open caption form holds the advance', async () => {
      await setup({ players: { 3: { ...PLAYER, highlights: [yt(1), yt(2)], can_edit_briefing: true } } })
      const wrapper = await open()
      const current = () => wrapper.get('[aria-current]').text()
      await wrapper.get(EDIT).trigger('click')
      wrapper.findComponent({ name: 'VideoCard' }).vm.$emit('ended')
      await flushPromises()
      expect(current()).toContain('כיתוב 1')
      await button(wrapper, 'ביטול').trigger('click')
      await flushPromises()
      expect(current()).toContain('כיתוב 2')
    })

    it("the studio link goes to the clip's own game, or the team studio without a game", async () => {
      await setup({ players: { 3: { ...PLAYER, highlights: [yt(1), yt(2, { game_id: null })], can_edit_briefing: true } } })
      const wrapper = await open()
      const studio = (n) => wrapper.get(`[aria-label="סרטון ${n} בסטודיו"]`).attributes('href')
      expect(studio(1)).toBe('/team_a/games/5/studio?clip=1')
      await button(wrapper, 'כיתוב 2').trigger('click')
      expect(studio(2)).toBe('/team_a/studio?clip=2')
    })

    it("the editor on a page reused for another player follows that player's flag", async () => {
      await setup({
        players: {
          3: { ...PLAYER, highlights: [yt(1)], can_edit_briefing: true },
          4: { ...PLAYER, id: 4, highlights: [yt(1)], can_edit_briefing: false },
        },
      })
      const wrapper = await open()
      expect(wrapper.find(EDIT).exists()).toBe(true)
      await wrapper.vm.$router.push('/players/4')
      await flushPromises()
      expect(wrapper.find(EDIT).exists()).toBe(false)
    })
  })

  const row = (game_id, day, player_id, points) => ({
    game_id, scheduled_at: `2026-03-${day}T18:00:00`, opponent_name: `יריבה ${game_id}`, player_id, name: 'x', jersey_number: 1, points,
  })
  const withScorers = (rows) => {
    const base = okFetch()
    global.fetch = vi.fn((url) =>
      url === '/api/teams/1/games/scorers' ? Promise.resolve({ ok: true, status: 200, json: async () => rows }) : base(url),
    )
  }

  it('1 game shows stat tiles (1 / points / avg) and no chart', async () => {
    withScorers([row(1, '01', 3, 12), row(1, '01', 4, 30)])
    const wrapper = await mountAt('/players/3')
    expect(wrapper.findAll('.stat-value').map((v) => v.text())).toEqual(['1', '12', '12.0'])
    expect(wrapper.find('svg[role=img]').exists()).toBe(false)
  })

  it('2+ games shows the scoring chart', async () => {
    withScorers([row(1, '01', 3, 12), row(2, '08', 3, 7), row(2, '08', 4, 30)])
    const wrapper = await mountAt('/players/3')
    expect(wrapper.findAll('.stat-value').map((v) => v.text())).toEqual(['2', '19', '9.5'])
    expect(wrapper.findAll('svg[role=img] polyline')).toHaveLength(1)
  })

  it('0 games hides the statistics section', async () => {
    withScorers([row(1, '01', 4, 30)])
    const wrapper = await mountAt('/players/3')
    expect(wrapper.find('.stat-value').exists()).toBe(false)
  })
})
