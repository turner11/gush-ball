import { formatGameDate } from './format'
import { clipUrl } from './clips'
import { youtubeId } from './youtube'

// Comparator: earliest game first.
export const byDate = (a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at)

export const isPast = (g, now = new Date()) => new Date(g.scheduled_at) < now

// Split a team's games into upcoming (soonest first) and past (latest first).
export function splitGames(games, now = new Date()) {
  return {
    upcoming: games.filter((g) => !isPast(g, now)).sort(byDate),
    past: games.filter((g) => isPast(g, now)).sort((a, b) => byDate(b, a)),
  }
}

export const STATUS_LABELS = {
  scheduled: 'מתוכנן',
  final: 'הסתיים',
  postponed: 'נדחה',
  cancelled: 'בוטל',
}

export const gameStatsRoute = (g) => ({ name: 'stats', query: { game: g.id } })

// Where the game is played: our court at home, the opponent's address away.
export const gameAddress = (g, team) => (g.is_home ? team?.home_court_address : g.opponent?.address)

export const played = (g) => g.team_score != null && g.opponent_score != null

// Scoreboard order, home side first (rightmost in RTL). Pass what each side shows: scores, names, logos...
export const homeFirst = (g, ours, theirs) => (g.is_home ? [ours, theirs] : [theirs, ours])

// 'W' / 'L' for a played game, null when unscored or tied (no ties in basketball).
export function result(game) {
  const { team_score: a, opponent_score: b } = game
  if (a == null || b == null || a === b) return null
  return a > b ? 'W' : 'L'
}

// Point totals and game counts over played games: overall and split by W / L. Display via formatAverage.
export function scoringTotals(games) {
  const sums = { all: { n: 0, for: 0, against: 0 }, W: { n: 0, for: 0, against: 0 }, L: { n: 0, for: 0, against: 0 } }
  for (const g of games.filter(played)) {
    for (const bucket of [sums.all, sums[result(g)]].filter(Boolean)) {
      bucket.n += 1
      bucket.for += g.team_score
      bucket.against += g.opponent_score
    }
  }
  return sums
}

// BBStats Streamlit link for an admin who can edit this game's team; null when any piece is missing.
export function liveStatsUrl(game, user, origin = window.location.origin) {
  if (!user?.stats_app_url || !game.stats_url) return null
  if (user.team_ids && !user.team_ids.includes(game.team_id)) return null
  const query = new URLSearchParams({
    data: game.stats_url,
    team_api: `${origin}/api/teams/${game.team_id}/players`,
    return_url: `${origin}/schedule`, // BBStats shows a "Back to the game" link to it
  })
  return `${user.stats_app_url}?${query}`
}

// Google Sheets "make a copy" link for a sheet URL or bare sheet ID; null for anything else.
export function sheetCopyUrl(value) {
  const v = value.trim()
  const id = v.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([^/?#]+)/)?.[1] ?? v.match(/^[\w-]+$/)?.[0]
  return id ? `https://docs.google.com/spreadsheets/d/${id}/copy` : null
}

// Short "05 ינו׳" label for chart axes and picker options.
export function gameDayLabel(value) {
  const { day, month } = formatGameDate(value)
  return `${day} ${month}`
}

// [{ section, clips }] one group per game in the clips' order (the API sends newest game first, game-less last).
// section: "נגד <opponent> · <day>", "כללי" for a clip without a game, null when the game isn't in `games`.
export function groupByGame(clips, games) {
  const byGame = new Map() // not Map.groupBy: Safari < 17.4 lacks it
  for (const clip of clips) {
    const gameId = clip.game_id ?? null
    if (!byGame.has(gameId)) byGame.set(gameId, [])
    byGame.get(gameId).push(clip)
  }
  return [...byGame].map(([gameId, group]) => {
    const game = games.find((g) => g.id === gameId)
    const section = gameId === null ? 'כללי' : game ? `נגד ${game.opponent.name} · ${gameDayLabel(game.scheduled_at)}` : null
    return { section, clips: group }
  })
}

// Scorer rows (oldest game first, as the API returns them) grouped by player.
export function scoringByPlayer(rows) {
  const byPlayer = new Map()
  for (const r of rows) byPlayer.set(r.player_id, [...(byPlayer.get(r.player_id) ?? []), r])
  return byPlayer
}

// A team's videos and images with its games' media merged in, newest first.
// Game items are dated by their game; undated (pre-audit) team items keep API order, last.
// A game's videos are its highlight clips that have a source (#665, #667, #682); text-only clips have no video.
export function teamMedia(teamVideos, teamImages, games) {
  const newestGameFirst = [...games].sort((a, b) => byDate(b, a))
  const fromGames = (field, itemsOf = (g) => g[field] ?? []) =>
    newestGameFirst.flatMap((g) =>
      itemsOf(g).map((item, i) => ({ ...item, id: `game-${g.id}-${field}-${i}`, created_at: g.scheduled_at })),
    )
  const highlightVideos = (g) =>
    (g.highlights ?? []).filter((c) => c.source_url).map((c) => ({ url: clipUrl(c), title: c.section ?? 'היילייטס', text: c.note }))
  const time = (x) => (x.created_at ? new Date(x.created_at).getTime() : -Infinity)
  const newestFirst = (items) => items.sort((a, b) => time(b) - time(a)) // stable
  return {
    videos: newestFirst([...teamVideos, ...fromGames('videos', highlightVideos)]),
    images: newestFirst([...teamImages, ...fromGames('images')]),
  }
}

// Footage list plus one more video; the very same array when that YouTube video is already listed.
export const appendFootage = (urls, url) => (urls.some((u) => youtubeId(u) === youtubeId(url)) ? urls : [...urls, url])
