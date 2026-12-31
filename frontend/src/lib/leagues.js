// The league slug: last non-empty path segment, so a trailing slash does not matter.
export function leagueKey(url) {
  const segment = (url ?? '').split('/').filter(Boolean).pop()
  return segment ? decodeURIComponent(segment).toLowerCase() : null
}

// A season's start year as the label admins read: 2026 is "2026-27".
export function seasonLabel(season) {
  return `${season}-${String((season + 1) % 100).padStart(2, '0')}`
}
