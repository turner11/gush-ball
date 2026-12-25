import { describe, expect, it } from 'vitest'

import { appendFootage, groupByGame, homeFirst, liveStatsUrl, played, result, scoringTotals, sheetCopyUrl, teamMedia } from './games'

describe('played', () => {
  it('needs both scores', () => {
    expect(played({ team_score: 0, opponent_score: 0 })).toBe(true)
    expect(played({ team_score: 80, opponent_score: null })).toBe(false)
    expect(played({ team_score: null, opponent_score: null })).toBe(false)
  })
})

describe('homeFirst', () => {
  it('puts the home side first', () => {
    expect(homeFirst({ is_home: true }, 'us', 'them')).toEqual(['us', 'them'])
    expect(homeFirst({ is_home: false }, 'us', 'them')).toEqual(['them', 'us'])
  })
})

describe('groupByGame', () => {
  const games = [{ id: 5, scheduled_at: '2026-01-10T18:00:00', opponent: { name: 'הפועל' } }]
  it('heads each game with opponent and date, keeps API order, game-less last', () => {
    const clips = [{ id: 1, game_id: 5 }, { id: 2, game_id: null }, { id: 3, game_id: 5 }, { id: 4, game_id: 9 }]
    const groups = groupByGame(clips, games)
    expect(groups.map((g) => g.clips.map((c) => c.id))).toEqual([[1, 3], [2], [4]])
    expect(groups[0].section).toMatch(/^נגד הפועל · 10 /)
    expect(groups[1].section).toBe('כללי')
    expect(groups[2].section).toBeNull()
  })
})

describe('result', () => {
  it('returns W, L or null', () => {
    expect(result({ team_score: 80, opponent_score: 70 })).toBe('W')
    expect(result({ team_score: 70, opponent_score: 80 })).toBe('L')
    expect(result({ team_score: null, opponent_score: 80 })).toBeNull()
    expect(result({ team_score: 80, opponent_score: null })).toBeNull()
    expect(result({ team_score: 70, opponent_score: 70 })).toBeNull()
  })
})

describe('liveStatsUrl', () => {
  const game = { team_id: 3, stats_url: 'https://docs.google.com/spreadsheets/d/X/edit' }
  const admin = { team_ids: null, stats_app_url: 'https://app.streamlit.app' }
  const origin = 'https://gush.example'

  it('gives a full admin the app link with the sheet and team players api', () => {
    const url = new URL(liveStatsUrl(game, admin, origin))
    expect(url.origin).toBe('https://app.streamlit.app')
    expect(url.searchParams.get('data')).toBe(game.stats_url)
    expect(url.searchParams.get('team_api')).toBe('https://gush.example/api/teams/3/players')
  })

  it('keeps the gid in data', () => {
    const tab = 'https://docs.google.com/spreadsheets/d/X/edit?gid=5#gid=5'
    const url = new URL(liveStatsUrl({ ...game, stats_url: tab }, admin, origin))
    expect(url.searchParams.get('data')).toBe(tab)
  })

  it('adds an encoded return_url back to the schedule', () => {
    const link = liveStatsUrl(game, admin, origin)
    expect(new URL(link).searchParams.get('return_url')).toBe('https://gush.example/schedule')
    expect(link).toContain('return_url=https%3A%2F%2Fgush.example%2Fschedule')
  })

  it('scopes team admins to their own team', () => {
    expect(liveStatsUrl(game, { ...admin, team_ids: [3] }, origin)).not.toBeNull()
    expect(liveStatsUrl(game, { ...admin, team_ids: [4] }, origin)).toBeNull()
  })

  it('is null without a user, a sheet, or an app url', () => {
    expect(liveStatsUrl(game, null, origin)).toBeNull()
    expect(liveStatsUrl({ ...game, stats_url: null }, admin, origin)).toBeNull()
    expect(liveStatsUrl(game, { ...admin, stats_app_url: '' }, origin)).toBeNull()
  })
})

describe('sheetCopyUrl', () => {
  it('turns a sheet url into its make-a-copy url', () => {
    const copy = 'https://docs.google.com/spreadsheets/d/ID/copy'
    expect(sheetCopyUrl('https://docs.google.com/spreadsheets/d/ID/edit?usp=sharing#gid=0')).toBe(copy)
    expect(sheetCopyUrl('https://docs.google.com/spreadsheets/d/ID')).toBe(copy)
  })

  it('accepts a bare sheet id', () => {
    expect(sheetCopyUrl('1xvl_T-s')).toBe('https://docs.google.com/spreadsheets/d/1xvl_T-s/copy')
  })

  it('returns null for anything else', () => {
    expect(sheetCopyUrl('https://example.com/x')).toBeNull()
    expect(sheetCopyUrl('STATS_TEMPLATE_URL=https://docs.google.com/spreadsheets/d/ID')).toBeNull()
    expect(sheetCopyUrl('')).toBeNull()
  })
})

describe('scoringTotals', () => {
  it('totals played games overall and by result, ignoring unplayed ones', () => {
    const g = (team_score, opponent_score) => ({ team_score, opponent_score })
    const a = scoringTotals([g(80, 70), g(90, 60), g(50, 70), g(null, null)])
    expect(a.all).toEqual({ n: 3, for: 220, against: 200 })
    expect(a.W).toEqual({ n: 2, for: 170, against: 130 })
    expect(a.L).toEqual({ n: 1, for: 50, against: 70 })
  })
  it('is all zeros for no games', () => {
    const a = scoringTotals([])
    expect([a.all.n, a.W.n, a.L.n]).toEqual([0, 0, 0])
  })
})

describe('teamMedia', () => {
  const v = (title) => ({ url: `https://youtu.be/${title}`, title })
  const clip = (title) => ({ id: title, section: title, source_url: v(title).url, start: null, end: null, note: null })
  const older = { id: 1, scheduled_at: '2026-01-01T18:00:00', highlights: [clip('g-old')], images: [] }
  const newer = { id: 2, scheduled_at: '2026-02-01T18:00:00', highlights: [clip('g-new1'), clip('g-new2')], images: [] }

  it('merges team and game videos by date, undated team videos last in API order', () => {
    const team = [
      { id: 3, ...v('t-mid'), created_at: '2026-01-15T10:00:00Z' },
      { id: 2, ...v('t-undated2') },
      { id: 1, ...v('t-undated1') },
    ]
    const { videos } = teamMedia(team, [], [older, newer])
    expect(videos.map((x) => x.title)).toEqual(['g-new1', 'g-new2', 't-mid', 'g-old', 't-undated2', 't-undated1'])
  })

  it("puts a game's highlight clips in its videos, with their segment, skipping text-only notes", () => {
    const game = {
      ...older,
      highlights: [
        { id: 1, section: 'סל', note: 'd', source_url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', start: 5, end: 9 },
        { id: 2, section: 'הערה', note: 'x', source_url: null },
        { id: 3, section: null, note: null, source_url: 'https://vimeo.com/1' },
      ],
    }
    const { videos } = teamMedia([], [], [game])
    expect(videos.map((x) => x.title)).toEqual(['סל', 'היילייטס'])
    expect(videos.map((x) => x.text)).toEqual(['d', null])
    expect(videos[0].url).toContain('t=5')
    expect(videos[0].url).toContain('end=9')
    expect(videos[1].url).toBe('https://vimeo.com/1')
    expect(new Set(videos.map((x) => x.id)).size).toBe(2)
  })

  it('gives game items unique string ids', () => {
    const { videos } = teamMedia([{ id: 1, ...v('t1') }], [], [older, newer])
    const ids = videos.map((x) => x.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.filter((id) => typeof id === 'string')).toHaveLength(3)
  })

  it('merges game images by date, undated team images last', () => {
    const game = { id: 1, scheduled_at: '2026-01-10T18:00:00', images: [{ url: '/g.jpg', title: null }] }
    const team = [
      { id: 5, url: '/new.jpg', created_at: '2026-03-01T10:00:00Z' },
      { id: 4, url: '/old.jpg' },
    ]
    const { images } = teamMedia([], team, [game])
    expect(images.map((x) => x.url)).toEqual(['/new.jpg', '/g.jpg', '/old.jpg'])
  })

  it('tolerates games without media fields', () => {
    expect(teamMedia([], [], [{ id: 1, scheduled_at: '2026-01-01T18:00:00' }])).toEqual({ videos: [], images: [] })
  })
})

describe('appendFootage', () => {
  const A = 'https://www.youtube.com/watch?v=abcdefghijk'
  it('appends a new YouTube URL', () => {
    expect(appendFootage([A], 'https://youtu.be/bbbbbbbbbbb')).toEqual([A, 'https://youtu.be/bbbbbbbbbbb'])
  })
  it('returns the same array when the video is already listed in another URL form', () => {
    const urls = [A]
    expect(appendFootage(urls, 'https://youtu.be/abcdefghijk')).toBe(urls)
  })
})
