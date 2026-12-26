import { describe, expect, it } from 'vitest'

import { clipLabel, clipsAt, clipUrl, groupBySection, momentRange, nearestClip, nudge, studioAction, studioPrefs, videoHighlights } from './clips'

const YT = 'https://www.youtube.com/watch?v=abcdefghijk'

describe('clipUrl', () => {
  it('puts a YouTube clip segment in the URL', () => {
    expect(clipUrl({ source_url: YT, start: 90, end: 120 })).toBe(`${YT}&t=90&end=120`)
  })
  it('leaves a clip without a segment, a text note and a non-YouTube link alone', () => {
    expect(clipUrl({ source_url: YT, start: null, end: null })).toBe(YT)
    expect(clipUrl({ source_url: null, start: null, end: null })).toBeNull()
    expect(clipUrl({ source_url: 'https://vimeo.com/1', start: 5, end: 9 })).toBe('https://vimeo.com/1')
  })
})

describe('clipLabel', () => {
  const players = [{ id: 1, name: 'דן' }, { id: 2, name: 'רון' }]
  it('is the note, else the tagged players, else the number', () => {
    expect(clipLabel({ note: ' סל ', player_ids: [1] }, 3, players)).toBe('סל')
    expect(clipLabel({ note: null, player_ids: [1, 2] }, 3, players)).toBe('דן, רון')
    expect(clipLabel({ note: null, player_ids: [] }, 3, players)).toBe('היילייט 3')
  })
  it('takes the fallback noun', () => {
    expect(clipLabel({ note: null, player_ids: [] }, 2, [], 'קטע')).toBe('קטע 2')
  })
  it('ignores unknown players and a blank note', () => {
    expect(clipLabel({ note: '  ', player_ids: [9, 2] }, 3, players)).toBe('רון')
    expect(clipLabel({ note: '', player_ids: [9] }, 4, players)).toBe('היילייט 4')
  })
})

describe('groupBySection', () => {
  it('groups in order of first appearance, sectionless clips together', () => {
    const clips = [{ id: 1, section: 'b' }, { id: 2, section: null }, { id: 3, section: 'a' }, { id: 4, section: 'b' }, { id: 5 }]
    expect(groupBySection(clips).map((g) => [g.section, g.clips.map((c) => c.id)])).toEqual([
      ['b', [1, 4]],
      [null, [2, 5]],
      ['a', [3]],
    ])
  })
})

describe('groupBySection across games', () => {
  it('keeps one section of two games apart, in the order given', () => {
    const clips = [{ id: 1, game_id: 9, section: 'a' }, { id: 2, game_id: 8, section: 'a' }, { id: 3, game_id: 9, section: 'a' }]
    expect(groupBySection(clips).map((g) => g.clips.map((c) => c.id))).toEqual([[1, 3], [2]])
  })
})

describe('momentRange', () => {
  it('is 8s before to 3s after, never before 0', () => {
    expect(momentRange(100.9)).toEqual({ start: 92, end: 103 })
    expect(momentRange(3)).toEqual({ start: 0, end: 6 })
  })
  it('takes a custom window', () => {
    expect(momentRange(100, 5, 2)).toEqual({ start: 95, end: 102 })
    expect(momentRange(3, 5, 2)).toEqual({ start: 0, end: 5 })
  })
})

describe('studioPrefs', () => {
  it('keeps valid values', () => {
    expect(studioPrefs({ shortcutsOpen: true, before: 5, after: 2 })).toEqual({ shortcutsOpen: true, theater: false, before: 5, after: 2 })
    expect(studioPrefs({ theater: true }).theater).toBe(true)
    expect(studioPrefs({ before: 0 }).before).toBe(0)
  })
  it('falls back per field on missing, non-integer or out-of-range values', () => {
    expect(studioPrefs(undefined)).toEqual({ shortcutsOpen: false, theater: false, before: 8, after: 3 })
    expect(studioPrefs({ before: 1.5, after: 0 })).toMatchObject({ before: 8, after: 3 })
    expect(studioPrefs({ before: -1, after: 61 })).toMatchObject({ before: 8, after: 3 })
    expect(studioPrefs({ before: '5', after: null })).toMatchObject({ before: 8, after: 3 })
  })
})

describe('nudge', () => {
  it('moves one bound by delta', () => {
    expect(nudge({ start: 10, end: 20 }, 'start', -1)).toEqual({ start: 9, end: 20 })
    expect(nudge({ start: 10, end: 20 }, 'end', 1)).toEqual({ start: 10, end: 21 })
  })
  it('refuses a start below 0 or an end that is not after the start', () => {
    expect(nudge({ start: 0, end: 5 }, 'start', -1)).toBeNull()
    expect(nudge({ start: 10, end: 11 }, 'end', -1)).toBeNull()
    expect(nudge({ start: 10, end: 11 }, 'start', 1)).toBeNull()
  })
})

describe('studioAction', () => {
  const key = (init, target = document.body) => studioAction({ target, ...init })
  it('maps layout-independent key codes', () => {
    expect(key({ code: 'KeyM', key: 'צ' })).toEqual({ name: 'moment' })
    expect(key({ code: 'Space', key: ' ' })).toEqual({ name: 'toggle' })
    expect(key({ code: 'KeyH', key: 'h' })).toEqual({ name: 'toggleHighlight' })
    expect(key({ code: 'KeyA', key: 'ש' })).toEqual({ name: 'togglePersonal' })
    expect(key({ code: 'Delete', key: 'Delete' })).toEqual({ name: 'delete' })
    expect(key({ code: 'KeyR', key: 'ר' })).toEqual({ name: 'preview' })
  })
  it('confirms on keypad Enter as well as Return', () => {
    expect(key({ code: 'NumpadEnter', key: 'Enter' })).toEqual({ name: 'confirm' })
    expect(key({ code: 'Enter', key: 'Enter' })).toEqual({ name: 'confirm' })
  })
  it('maps C to clearing the tagged players', () => {
    expect(key({ code: 'KeyC', key: 'c' })).toEqual({ name: 'clearPlayers' })
  })
  it('a pending jersey number takes Enter from a focused button', () => {
    const button = document.createElement('button')
    expect(key({ code: 'Enter', key: 'Enter' }, button)).toBeNull()
    expect(studioAction({ target: button, code: 'Enter', key: 'Enter' }, true)).toEqual({ name: 'confirm' })
    expect(studioAction({ target: button, code: 'NumpadEnter', key: 'Enter' }, true)).toEqual({ name: 'confirm' })
    expect(studioAction({ target: document.createElement('input'), code: 'Enter', key: 'Enter' }, true)).toBeNull()
  })
  it('maps ? to the shortcuts panel, but not typed in a field', () => {
    expect(key({ code: 'Slash', key: '?', shiftKey: true })).toEqual({ name: 'shortcuts' })
    expect(key({ code: 'Slash', key: '?', shiftKey: true }, document.createElement('input'))).toBeNull()
  })
  it('Esc cancels even typed in a field, but not with ctrl', () => {
    const esc = { code: 'Escape', key: 'Escape' }
    expect(key(esc, document.createElement('input'))).toEqual({ name: 'cancel' })
    expect(key(esc, document.createElement('textarea'))).toEqual({ name: 'cancel' })
    expect(key({ ...esc, ctrlKey: true }, document.createElement('input'))).toBeNull()
  })
  it('nudges start with brackets and end with shift', () => {
    expect(key({ code: 'BracketLeft', key: '[' })).toEqual({ name: 'nudgeStart', delta: -1 })
    expect(key({ code: 'BracketRight', key: '}', shiftKey: true })).toEqual({ name: 'nudgeEnd', delta: 1 })
  })
  it('reads digits for the jersey buffer', () => {
    expect(key({ code: 'Digit1', key: '1' })).toEqual({ name: 'digit', digit: '1' })
  })
  it('ignores keys typed in a field and with ctrl held', () => {
    expect(key({ code: 'KeyM', key: 'm' }, document.createElement('input'))).toBeNull()
    expect(key({ code: 'KeyM', key: 'm', ctrlKey: true })).toBeNull()
    expect(key({ code: 'KeyZ', key: 'z' })).toBeNull()
    expect(key({ code: 'ArrowLeft', key: 'ArrowLeft' }, document.createElement('input'))).toBeNull()
  })
  it('maps arrows to 10s and comma/period to 3s seeks', () => {
    expect(key({ code: 'ArrowLeft', key: 'ArrowLeft' })).toEqual({ name: 'seek', delta: -10 })
    expect(key({ code: 'ArrowRight', key: 'ArrowRight' })).toEqual({ name: 'seek', delta: 10 })
    expect(key({ code: 'Comma', key: 'ת' })).toEqual({ name: 'seek', delta: -3 })
    expect(key({ code: 'Period', key: '>', shiftKey: true })).toEqual({ name: 'seek', delta: 3 })
  })
  it('maps minus/equal to slower/faster', () => {
    expect(key({ code: 'Minus', key: '-' })).toEqual({ name: 'rate', step: -1 })
    expect(key({ code: 'Equal', key: '+', shiftKey: true })).toEqual({ name: 'rate', step: 1 })
  })
  it('leaves Space and Enter to a focused button', () => {
    const button = document.createElement('button')
    expect(key({ code: 'Space', key: ' ' }, button)).toBeNull()
    expect(key({ code: 'KeyM', key: 'm' }, button)).toEqual({ name: 'moment' })
  })
})

describe('clipsAt', () => {
  const clip = { source_url: YT, start: 1, end: 9 }
  it('returns the clips of that video whose range covers the time, bounds inclusive', () => {
    for (const t of [1, 5, 9]) expect(clipsAt([clip], YT, t)).toEqual([clip])
    for (const t of [0, 10]) expect(clipsAt([clip], YT, t)).toEqual([])
  })
  it('skips other videos, text notes, half-set clips and an empty url', () => {
    const other = { ...clip, source_url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz' }
    const note = { ...clip, source_url: null }
    const open = { ...clip, end: null }
    expect(clipsAt([other, note, open], YT, 5)).toEqual([])
    expect(clipsAt([clip, note], '', 5)).toEqual([])
  })
})

describe('videoHighlights', () => {
  it('keeps the clips of that video across URL forms, sorted by start', () => {
    const a = { source_url: 'https://youtu.be/abcdefghijk', start: 50, end: 60 }
    const b = { source_url: YT, start: null, end: 5 }
    const other = { source_url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz', start: 1, end: 2 }
    const note = { source_url: null, start: null, end: null }
    const vimeo = { source_url: 'https://vimeo.com/123', start: 1, end: 2 }
    expect(videoHighlights([a, b, other, note, vimeo], YT)).toEqual([{ ...b, start: 0 }, a])
    expect(videoHighlights([a, b], '')).toEqual([])
  })
})

describe('nearestClip', () => {
  const a = { id: 'a', start: 100, end: 160 }
  const b = { id: 'b', start: 300, end: null }
  const nested = { id: 'n', start: 120, end: 130 }
  it('picks the nearest clip within the tolerance', () => {
    expect(nearestClip([a, b], 130, 10)).toBe(a) // inside
    expect(nearestClip([a, b], 165, 10)).toBe(a) // near the end edge
    expect(nearestClip([a, b], 95, 10)).toBe(a) // near the start edge
    expect(nearestClip([a, b], 200, 10)).toBeNull() // beyond the tolerance
    expect(nearestClip([a, b], 305, 10)).toBe(b) // no end: counts as a point
    expect(nearestClip([], 5, 10)).toBeNull()
  })
  it('keeps a clip nested in a longer one reachable', () => {
    expect(nearestClip([a, nested], 125, 10)).toBe(nested) // both inside: the nearer start
    expect(nearestClip([a, nested], 105, 10)).toBe(a)
  })
})
