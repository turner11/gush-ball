<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'

import ImageLightbox from '../components/ImageLightbox.vue'
import LineChart from '../components/LineChart.vue'
import ClipUnavailable from '../components/ClipUnavailable.vue'
import LoadError from '../components/LoadError.vue'
import PlayerCard from '../components/PlayerCard.vue'
import PlayerProfileForm from '../components/PlayerProfileForm.vue'
import PlayerVideosEditor from '../components/PlayerVideosEditor.vue'
import VideoCard from '../components/VideoCard.vue'
import GameHighlightCaption from '../components/GameHighlightCaption.vue'
import HighlightsPlayer from '../components/HighlightsPlayer.vue'
import { groupBySection } from '../lib/clips'
import { canEditTeam, previewMode, useAuth, viewer } from '../composables/useAuth'
import { useClipLink } from '../composables/useClipLink'
import { teamSlug } from '../composables/useSelectedTeam'
import { apiFetch } from '../lib/api'
import { gameDayLabel, groupByGame, scoringByPlayer } from '../lib/games'
import { pageTitle, playerJsonLd, setJsonLd } from '../lib/head'
import { avatarImg, onPlayerImgError } from '../lib/playerPhoto'

const route = useRoute()
const { user } = useAuth()
const editing = ref(false)
const editButton = ref(null)
const isMine = computed(() => !!player.value && !!viewer.value?.player_ids?.includes(player.value.id))
// A linked player edits their own row; a team admin (unless previewing as a player) edits any row of the team (#468).
const canEdit = computed(() => isMine.value || (!!player.value && canEditTeam(player.value.team_id)))

function onSaved(updated) {
  player.value = { ...player.value, ...updated } // the profile PATCH has no `briefing`: keep it
}

const addingVideo = ref(false)
const videoError = ref('')
const addVideoButton = ref(null)
const addVideoLabel = computed(() => (isMine.value ? 'הוספת סרטון לעמוד שלי' : 'הוספת סרטון לשחקן'))

async function removeVideo(video) {
  videoError.value = ''
  try {
    await apiFetch(`/players/${player.value.id}/videos/${video.id}`, { method: 'DELETE' })
    onSaved({ videos: player.value.videos.filter((v) => v.id !== video.id) })
  } catch {
    videoError.value = 'שגיאה במחיקת הסרטון, נסו שוב'
  }
}

async function closeVideoForm() {
  addingVideo.value = false
  await nextTick()
  addVideoButton.value?.focus()
}

async function closeEditor() {
  editing.value = false
  await nextTick()
  editButton.value?.focus()
}
const player = ref(null)
// Private briefing (#670): the API sends it only to those allowed (player, coach, team admins); viewer honours the anonymous preview.
const canSeeBriefing = computed(() => !!player.value?.briefing && !!viewer.value && (!previewMode.value || isMine.value))
const team = ref(null)
const loading = ref(true)
// A shared ?clip= link: ready once this route's player has loaded. On player -> player the old player is still in `player` meanwhile.
const { target, missing } = useClipLink(() =>
  !loading.value && player.value?.id === Number(route.params.id)
    ? { highlights: player.value.highlights ?? [], briefing: canSeeBriefing.value ? player.value.briefing : [] }
    : null,
)
const linked = (list) => (target.value?.list === list ? target.value.id : null)
const notFound = ref(false)
// Own first photo only: tagged team images aren't portraits and carry no face focus.
const avatar = computed(() => player.value?.images?.[0])
const taggedImages = ref([])
const scoring = ref([]) // this player's scorer rows, oldest game first
const totalPoints = computed(() => scoring.value.reduce((sum, r) => sum + r.points, 0))
const average = computed(() => (totalPoints.value / scoring.value.length).toFixed(1))
const taggedVideos = ref([])
// Personal videos first; the key prefix keeps personal and team ids apart.
const videos = computed(() => [
  ...(player.value?.videos ?? []).map((v) => ({ ...v, key: 'p' + v.id, own: true })),
  ...taggedVideos.value.map((v) => ({ ...v, key: 't' + v.id })),
])

// ponytail: tags live on the team's media (#131), so fetch the team's lists and filter here;
// move the filter server-side if a team's media grows large. Highest id = newest, as in MediaView.
const taggedNewestFirst = (items, playerId) =>
  items.filter((i) => i.player_ids.includes(playerId)).sort((a, b) => b.id - a.id)

// The player's own photos first, then team images they're tagged in.
const images = computed(() => [
  ...(player.value?.images ?? []).map((i) => ({ key: `p${i.id}`, url: i.url, alt: player.value.name })),
  ...taggedImages.value.map((i) => ({ key: `t${i.id}`, url: i.url, alt: i.title || player.value.name })),
])

// API roster order (number, then name), the same order RosterView renders: deliberately not re-sorted.
const teammates = ref([])
const neighbours = computed(() => {
  const i = teammates.value.findIndex((t) => t.id === player.value?.id)
  return i === -1 ? {} : { prev: teammates.value[i - 1], next: teammates.value[i + 1] }
})

// The player's highlights, one group per game. Labelled by the *other* tagged players: this page's own player would repeat on every row.
const games = ref([])
const highlightGroups = computed(() => groupByGame(player.value?.highlights ?? [], games.value))
const briefingGroups = computed(() => groupBySection(player.value?.briefing ?? []))
const otherPlayers = computed(() => teammates.value.filter((t) => t.id !== player.value?.id))

// Caption editing (#739): the API says who may (team writers and coaches); the admin preview hides it, as on the game page.
const canEditCaption = computed(() => !!player.value?.can_edit_briefing && !previewMode.value)
const captionSaved = ref(false)
// Each studio lists only its own clips: go to the clip's game, or the team studio for a clip without one.
const clipStudioRoute = (clip) =>
  clip.game_id ? { name: 'game-studio', params: { slug: teamSlug(team.value), id: clip.game_id } } : { name: 'team-studio', params: { slug: teamSlug(team.value) } }
// Set the note in place on every copy of the clip: replacing the briefing array would reset its video player.
function onCaptionUpdated(updated) {
  for (const list of [player.value.highlights, player.value.briefing]) list?.filter((c) => c.id === updated.id).forEach((c) => (c.note = updated.note))
  captionSaved.value = true
}
function onCaptionEditing(open, hold) {
  hold(open)
  if (open) captionSaved.value = false
}

const lightbox = ref(null)

// #750: the linked player opening their briefing clears the account-menu cue. Silent on error: the next visit retries.
let markingSeen = false // the watch can re-fire while the POST is in flight
async function markBriefingSeen(p) {
  if (markingSeen || !isMine.value || !p?.briefing?.length || !user.value?.unread_briefing_player_ids?.includes(p.id)) return
  markingSeen = true
  try {
    await apiFetch(`/players/${p.id}/briefing/seen`, { method: 'POST', body: { clip_ids: p.briefing.map((c) => c.id) } })
    user.value.unread_briefing_player_ids = user.value.unread_briefing_player_ids.filter((id) => id !== p.id)
  } catch {
    // a hint only
  } finally {
    markingSeen = false
  }
}
// Driven by a watch, not load(): on a hard load /auth/me can resolve after the player.
watch([player, isMine], () => markBriefingSeen(player.value), { immediate: true })

async function load() {
  const id = route.params.id
  captionSaved.value = false
  loading.value = true
  notFound.value = false
  try {
    const p = await apiFetch(`/players/${id}`)
    const [t, teamImages, teamVideos, teamPlayers, scorerRows, teamGames] = await Promise.all([
      apiFetch(`/teams/${p.team_id}`),
      apiFetch(`/teams/${p.team_id}/images`),
      apiFetch(`/teams/${p.team_id}/videos`),
      apiFetch(`/teams/${p.team_id}/players`),
      apiFetch(`/teams/${p.team_id}/games/scorers`),
      p.highlights?.length ? apiFetch(`/teams/${p.team_id}/games`).catch(() => []) : [], // only to head the highlights per game
    ])
    if (id !== route.params.id) return // navigated away mid-load: don't clobber the new page's title/JSON-LD
    taggedImages.value = taggedNewestFirst(teamImages, p.id)
    taggedVideos.value = taggedNewestFirst(teamVideos, p.id)
    teammates.value = teamPlayers
    games.value = teamGames
    scoring.value = scoringByPlayer(scorerRows).get(p.id) ?? []
    player.value = p
    team.value = t
    document.title = pageTitle(`${p.name} · ${t.name}`, p.name_en)
    setJsonLd(playerJsonLd(p, t, location.origin + route.path, `${location.origin}/${teamSlug(t)}`))
    await nextTick()
    if (route.hash) document.getElementById(route.hash.slice(1))?.scrollIntoView({ block: 'start' }) // router scrolls before the async load
  } catch (e) {
    if (id !== route.params.id) return
    player.value = null
    setJsonLd(null)
    document.title = pageTitle('שחקן')
    notFound.value = e.status === 404
  } finally {
    if (id === route.params.id) loading.value = false
  }
}

watch(() => route.params.id, load, { immediate: true })
</script>

<template>
  <section class="space-y-6">
    <h1 v-if="loading || !player" class="sr-only">שחקן</h1>
    <div v-if="loading" class="card flex flex-col items-center gap-4 sm:flex-row sm:gap-8" aria-busy="true">
      <div class="skeleton size-28 rounded-full sm:size-40" />
      <div class="space-y-3">
        <div class="skeleton h-10 w-16" />
        <div class="skeleton h-9 w-48" />
        <div class="skeleton h-5 w-32" />
      </div>
    </div>
    <template v-else-if="player">
      <ClipUnavailable v-if="missing" />
      <header class="card flex flex-col items-center gap-4 text-center sm:flex-row sm:items-center sm:gap-8 sm:text-start">
        <div class="size-28 shrink-0 overflow-hidden rounded-full ring-4 ring-sunken sm:size-40">
          <img
            v-bind="avatarImg(avatar)"
            alt=""
            data-testid="player-avatar"
            class="size-full object-cover object-top"
            @error="onPlayerImgError"
          />
        </div>
        <div class="min-w-0 flex-1 space-y-2">
          <p v-if="player.is_coach || player.jersey_number != null" class="w-fit rounded-xl bg-team px-3 py-1 text-3xl font-black leading-none tabular-nums text-on-team max-sm:mx-auto sm:text-5xl">
            <template v-if="player.is_coach">מאמן</template>
            <template v-else>#{{ player.jersey_number }}</template>
          </p>
          <h1 class="page-title">{{ player.name }}</h1>
          <p v-if="player.name_en" class="text-lg font-semibold text-muted"><bdi lang="en">{{ player.name_en }}</bdi></p>
          <p v-if="player.minor" class="text-muted">גיל: מתחת 16</p>
          <p v-else-if="player.birth_date" class="text-muted">
            תאריך לידה: <time :datetime="player.birth_date">{{ player.birth_date.split('-').reverse().join('.') }}</time> · גיל {{ player.age }}
          </p>
          <RouterLink :to="'/' + teamSlug(team)" class="section-link">
            <img :src="team.logo_url || '/logo.jpg'" alt="" class="size-8 rounded-lg bg-white object-contain p-0.5" />
            {{ team.name }}
          </RouterLink>
          <div class="flex flex-wrap justify-center gap-x-4 gap-y-2 sm:justify-start">
            <button
              v-if="canEdit"
              ref="editButton"
              type="button"
              class="btn-secondary"
              :aria-expanded="editing"
              aria-controls="profile-form"
              @click="editing = !editing"
            >
              {{ isMine ? 'עריכת הפרופיל שלי' : 'עריכת מדיה' }}
            </button>
            <RouterLink v-if="canEditTeam(player.team_id)" :to="{ name: 'admin-players', params: { slug: String(player.team_id) }, query: { edit: player.id } }" class="btn-secondary">ניהול שחקן</RouterLink>
            <RouterLink :to="{ name: 'roster', params: { slug: String(player.team_id) } }" class="section-link">כל השחקנים של {{ team.name }}</RouterLink>
          </div>
        </div>
      </header>
      <PlayerProfileForm v-if="canEdit && editing" :player="player" :with-name="isMine" @saved="onSaved" @cancel="closeEditor" />
      <section v-if="scoring.length" class="card space-y-4">
        <h2 class="section-title">סטטיסטיקה</h2>
        <div class="grid grid-cols-3 gap-3">
          <div class="stat">
            <span class="stat-value">{{ scoring.length }}</span>
            <span class="stat-label">משחקים</span>
          </div>
          <div class="stat">
            <span class="stat-value">{{ totalPoints }}</span>
            <span class="stat-label">נקודות</span>
          </div>
          <div class="stat">
            <span class="stat-value">{{ average }}</span>
            <span class="stat-label">ממוצע למשחק</span>
          </div>
        </div>
        <LineChart
          v-if="scoring.length >= 2"
          :labels="scoring.map((r) => gameDayLabel(r.scheduled_at))"
          :series="[{ key: 'points', name: 'נקודות', values: scoring.map((r) => r.points), emphasis: 'primary' }]"
          :aria-label="`נקודות של ${player.name} לאורך העונה`"
        />
      </section>
      <section class="space-y-2">
        <h2 class="section-title">תמונות</h2>
        <template v-if="images.length">
          <ul class="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            <li v-for="(image, index) in images" :key="image.key">
              <button
                type="button"
                class="card image-pop block w-full cursor-zoom-in overflow-hidden"
                :aria-label="`הגדלת תמונה: ${image.alt}`"
                @click="lightbox.open(index, $event)"
              >
                <img :src="image.url" :alt="image.alt" loading="lazy" class="aspect-square w-full object-cover object-top" />
              </button>
            </li>
          </ul>
          <ImageLightbox ref="lightbox" :images="images" />
        </template>
        <div v-else-if="canEdit" class="empty-state space-y-3">
          <p>{{ isMine ? 'עדיין אין תמונות בפרופיל שלך.' : 'עדיין אין תמונות לשחקן.' }}</p>
          <button v-if="!editing" type="button" class="btn-primary" aria-controls="profile-form" @click="editing = true">הוספת תמונות</button>
        </div>
        <p v-else class="text-sm text-muted">אין תמונות עדיין.</p>
      </section>
      <section v-if="canSeeBriefing" id="player-briefing" class="card scroll-mt-24 space-y-3">
        <div class="section-header flex-wrap">
          <h2 class="section-title">תדריך וידאו אישי</h2>
          <span class="badge badge-muted">{{ player.briefing.length }}</span>
        </div>
        <p class="text-sm text-muted">גלוי רק לשחקן, למאמנים ולמנהלי הקבוצה</p>
        <p v-if="!player.briefing.length" class="empty-state">עדיין אין תדריך וידאו.</p>
        <HighlightsPlayer v-else list="briefing" :groups="briefingGroups" :players="otherPlayers" :linked-id="linked('briefing')" />
      </section>
      <section v-if="player.highlights?.length" class="card space-y-3">
        <div class="section-header flex-wrap">
          <h2 class="section-title">היילייטס</h2>
          <span class="badge badge-muted">{{ player.highlights.length }}</span>
          <p v-if="canEditCaption" aria-live="polite" data-test="highlights-saved" class="ms-auto text-sm text-muted">{{ captionSaved ? 'הכיתוב נשמר' : '' }}</p>
        </div>
        <HighlightsPlayer :groups="highlightGroups" :players="otherPlayers" :linked-id="linked('highlight')">
          <template v-if="canEditCaption" #note="{ clip, number, hold }">
            <GameHighlightCaption
              :key="clip.id"
              :clip="clip"
              :number="number"
              :team-id="player.team_id"
              :studio-route="clipStudioRoute(clip)"
              :removable="false"
              @editing="onCaptionEditing($event, hold)"
              @updated="onCaptionUpdated"
            />
          </template>
        </HighlightsPlayer>
      </section>
      <section v-if="videos.length || canEdit" class="space-y-2">
        <div class="section-header flex-wrap">
          <h2 class="section-title">סרטונים</h2>
          <button
            v-if="canEdit && videos.length"
            ref="addVideoButton"
            type="button"
            class="btn-secondary"
            :aria-expanded="addingVideo"
            aria-controls="player-video-form"
            @click="addingVideo = !addingVideo"
          >
            {{ addVideoLabel }}
          </button>
        </div>
        <p v-if="videoError" class="error-text" role="alert">{{ videoError }}</p>
        <PlayerVideosEditor
          v-if="canEdit && addingVideo"
          id="player-video-form"
          class="card max-w-xl"
          :player="player"
          @change="(videos) => onSaved({ videos })"
          @close="closeVideoForm"
        />
        <ul v-if="videos.length" class="grid gap-6 sm:grid-cols-2">
          <li v-for="video in videos" :key="video.key">
            <VideoCard :video="video" />
            <div v-if="canEdit" class="mt-1 flex justify-end">
              <button
                v-if="video.own"
                type="button"
                class="btn-danger-ghost"
                :aria-label="`הסרת סרטון — ${video.title}`"
                @click="removeVideo(video)"
              >
                הסרה
              </button>
              <span v-else class="badge-muted">מקושר מסרטוני הקבוצה</span>
            </div>
          </li>
        </ul>
        <div v-else class="empty-state space-y-3">
          <p>{{ isMine ? 'עדיין אין סרטונים בפרופיל שלך.' : 'עדיין אין סרטונים לשחקן.' }}</p>
          <button
            v-if="!addingVideo"
            ref="addVideoButton"
            type="button"
            class="btn-primary"
            aria-controls="player-video-form"
            @click="addingVideo = true"
          >
            {{ addVideoLabel }}
          </button>
        </div>
      </section>
      <nav v-if="neighbours.prev || neighbours.next" aria-label="ניווט בין שחקני הקבוצה" class="card flex items-center justify-between gap-4">
        <RouterLink
          v-if="neighbours.prev"
          :to="`/players/${neighbours.prev.id}`"
          :aria-label="`השחקן הקודם: ${neighbours.prev.name}`"
          class="flex min-h-11 items-center gap-3 rounded-xl p-2 transition-colors hover:bg-sunken"
        >
          <span class="eyebrow" aria-hidden="true">→ הקודם</span>
          <div class="w-20"><PlayerCard :player="neighbours.prev" compact /></div>
        </RouterLink>
        <RouterLink
          v-if="neighbours.next"
          :to="`/players/${neighbours.next.id}`"
          :aria-label="`השחקן הבא: ${neighbours.next.name}`"
          class="ms-auto flex min-h-11 items-center gap-3 rounded-xl p-2 transition-colors hover:bg-sunken"
        >
          <div class="w-20"><PlayerCard :player="neighbours.next" compact /></div>
          <span class="eyebrow" aria-hidden="true">הבא ←</span>
        </RouterLink>
      </nav>
    </template>
    <template v-else-if="notFound">
      <p class="empty-state">השחקן לא נמצא.</p>
      <RouterLink :to="{ name: 'teams' }" class="section-link">לכל הקבוצות</RouterLink>
    </template>
    <LoadError v-else message="שגיאה בטעינת השחקן" @retry="load" />
  </section>
</template>
