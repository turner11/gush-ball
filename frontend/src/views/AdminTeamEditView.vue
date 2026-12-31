<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'

import ImageUpload from '../components/ImageUpload.vue'
import TeamAdminsSection from '../components/TeamAdminsSection.vue'
import TeamContentSection from '../components/TeamContentSection.vue'
import TeamColorFields from '../components/TeamColorFields.vue'
import { clubAdmin, fullAdmin, managesClubs } from '../composables/useAuth'
import { teamSlug } from '../composables/useSelectedTeam'
import { useTeams } from '../composables/useTeams'
import { apiFetch } from '../lib/api'
import { BACKGROUND_PRESETS, backgroundSrc, isPresetBackground } from '../lib/backgrounds'
import { seasonLabel } from '../lib/leagues'
import { CONTENT_SECTIONS } from '../lib/teamContent'

// Explicit list: CONTENT_SECTIONS also holds club-only sections (clubImages shares resource 'images').
const TEAM_SECTIONS = ['links', 'images', 'teamPosts'].map((k) => CONTENT_SECTIONS[k])

const route = useRoute()
const teamId = route.params.id

const { error, get, update } = useTeams()

// Each group is one fieldset; every field keeps its `team-${key}` input id.
const GROUPS = [
  {
    legend: 'פרטים',
    fields: [
      { key: 'name', label: 'שם', type: 'text', required: true },
      { key: 'name_en', label: 'שם (אנגלית)', type: 'text' },
      { key: 'club', label: 'מועדון', type: 'text' },
      { key: 'home_court_address', label: 'כתובת אולם הבית', type: 'text' },
    ],
  },
  {
    id: 'about',
    legend: 'על הקבוצה',
    fields: [
      { key: 'about', label: 'על הקבוצה', type: 'textarea', hint: 'מוצג בעמוד הבית של הקבוצה. השאירו ריק כדי להסתיר.' },
      { key: 'about_en', label: 'על הקבוצה (אנגלית)', type: 'textarea' },
    ],
  },
  { legend: 'מיתוג', fields: [{ key: 'logo_url', label: 'כתובת לוגו', type: 'url' }] },
  {
    id: 'social',
    legend: 'רשתות חברתיות',
    fields: [
      { key: 'facebook_url', label: 'פייסבוק', type: 'url', hint: 'הפוסטים מוצגים רק מדף פייסבוק ציבורי, ללא הגבלת גיל או מדינה.' },
      { key: 'instagram_url', label: 'אינסטגרם', type: 'url' },
      { key: 'youtube_url', label: 'יוטיוב', type: 'url' },
      { key: 'tiktok_url', label: 'טיקטוק', type: 'url' },
      { key: 'twitter_url', label: 'טוויטר (X)', type: 'url' },
      { key: 'wikipedia_url', label: 'ויקיפדיה', type: 'url' },
    ],
  },
  {
    legend: 'מקורות נתונים',
    fields: [
      { key: 'ibasketball_team_url', label: 'כתובת קבוצה ב-ibasketball', type: 'url' },
      { key: 'ibasketball_league_url', label: 'כתובת ליגה ב-ibasketball', type: 'url' },
    ],
  },
]

const team = ref(null)
const loading = ref(true)
const submitting = ref(false)
const saved = ref(false)
const allTeams = ref([])
const clubOptions = computed(() => [...new Set(allTeams.value.map((t) => t.club).filter(Boolean))].sort())
const previewFailed = ref(false)
const form = reactive({
  ...Object.fromEntries(GROUPS.flatMap((g) => g.fields).map((f) => [f.key, ''])),
  primary_color: '',
  secondary_color: '',
  background: 'hoop-1',
  manual_league_id: '', // '' = none; a league and the ibasketball URLs exclude each other
})

const manualLeagues = ref({ current_season: null, leagues: [] })
const manualLeaguesFailed = ref(false)
const manualLeaguesLoaded = ref(false)
// Current-season leagues, plus the one already attached so an old league stays visible and is never silently detached.
const leagueOptions = computed(() =>
  manualLeagues.value.leagues.filter(
    (l) => manualLeagues.value.current_season == null || l.season === manualLeagues.value.current_season || l.id === team.value?.manual_league_id,
  ),
)
const hasIbasketballUrl = computed(() => !!(form.ibasketball_team_url || form.ibasketball_league_url))
const hasManualLeague = computed(() => form.manual_league_id !== '')
const isLeagueSourceField = (key) => key.startsWith('ibasketball_')

async function load() {
  team.value = (await get(teamId)) ?? null
  if (team.value) {
    for (const key of Object.keys(form)) {
      if (team.value[key] != null) form[key] = team.value[key]
    }
  }
  loading.value = false
  if (team.value) await revealHashTarget()
}

// The router's scrollBehavior runs before the team has loaded, so scroll to and focus the #hash section here.
async function revealHashTarget() {
  await nextTick()
  const target = document.getElementById(route.hash.slice(1))
  if (!target) return
  target.scrollIntoView({ block: 'start' })
  target.querySelector('.field-input')?.focus({ preventScroll: true })
}

const LEAGUE_SOURCE_KEYS = ['ibasketball_team_url', 'ibasketball_league_url', 'manual_league_id']

// Only what the admin changed: a tab opened before a league swap must not undo it by re-sending the old values.
function changedLeagueSource() {
  return Object.fromEntries(LEAGUE_SOURCE_KEYS.map((key) => [key, form[key] || null]).filter(([key, value]) => value !== (team.value[key] ?? null)))
}

async function onSubmit() {
  submitting.value = true
  saved.value = false
  try {
    const payload = {
      ...Object.fromEntries(Object.entries(form).filter(([key, value]) => value !== '' && !LEAGUE_SOURCE_KEYS.includes(key))),
      club: form.club || null, // null lets a full admin take a team out of its club
      ...changedLeagueSource(), // '' would be dropped above and a cleared URL ignored
      about: form.about || null, // null clears it; '' would be dropped by the filter above
      about_en: form.about_en || null,
    }
    const updated = await update(teamId, payload)
    if (updated && !error.value) {
      team.value = updated
      // Follow the server, or a league swapped elsewhere looks like an edit on the next save and gets undone.
      for (const key of LEAGUE_SOURCE_KEYS) form[key] = updated[key] ?? ''
      await nextTick() // watch(form) clears `saved`
      saved.value = true
    }
  } finally {
    submitting.value = false
  }
}

watch(form, () => {
  saved.value = false
  previewFailed.value = false
})

// ponytail: club backgrounds derived from teams' current values; add Club.backgrounds if admins need a persistent library
const customBackgrounds = computed(() => {
  const used = allTeams.value.filter((t) => t.club && t.club === team.value?.club).map((t) => t.background)
  return [...new Set([...used, form.background])].filter((b) => b && !isPresetBackground(b))
})
const backgroundUrl = computed({
  get: () => (isPresetBackground(form.background) ? '' : form.background),
  set: (value) => (form.background = value || 'hoop-1'),
})

async function loadClubOptions() {
  try {
    allTeams.value = await apiFetch('/teams')
  } catch {
    // only a suggestion list
  }
}

async function loadManualLeagues() {
  try {
    manualLeagues.value = await apiFetch('/manual-leagues')
    manualLeaguesLoaded.value = true
  } catch {
    manualLeaguesFailed.value = true // the form keeps the saved id, so a save does not detach the team
  }
}

onMounted(() => Promise.all([load(), loadClubOptions(), loadManualLeagues()]))
</script>

<template>
  <section class="space-y-8">
    <div class="page-header">
      <div>
        <p class="eyebrow">עריכת קבוצה</p>
        <h1 class="page-title">{{ team?.name ?? 'עריכת קבוצה' }}</h1>
      </div>
      <div class="flex gap-2">
        <RouterLink to="/admin/teams" class="section-link">→ כל הקבוצות</RouterLink>
        <RouterLink v-if="team" :to="'/' + teamSlug(team)" class="section-link">צפייה באתר</RouterLink>
      </div>
    </div>

    <template v-if="team">
      <form class="space-y-4" @submit.prevent="onSubmit">
        <fieldset v-for="group in GROUPS" :id="group.id" :key="group.legend" class="card scroll-mt-24 space-y-3">
          <legend class="section-title">{{ group.legend }}</legend>
          <div v-if="group.legend === 'פרטים'">
            <span class="field-label">מזהה (slug)</span>
            <p class="mt-1 text-muted">{{ teamSlug(team) }}</p>
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <template v-if="group.legend === 'מיתוג'">
              <TeamColorFields v-model:primary="form.primary_color" v-model:secondary="form.secondary_color" />
              <div>
                <label for="team-background" class="field-label">רקע</label>
                <select id="team-background" v-model="form.background" class="field-input">
                  <option v-for="preset in BACKGROUND_PRESETS" :key="preset.value" :value="preset.value">{{ preset.label }}</option>
                  <option v-for="(url, i) in customBackgrounds" :key="url" :value="url">תמונה מותאמת {{ i + 1 }}</option>
                </select>
                <label for="team-background-url" class="field-label mt-3">או כתובת תמונה</label>
                <input id="team-background-url" v-model.lazy="backgroundUrl" type="url" dir="ltr" class="field-input" />
                <ImageUpload label="העלאת תמונת רקע" @uploaded="(url) => (form.background = url)" />
                <img
                  v-if="!previewFailed"
                  :src="backgroundSrc(form.background)"
                  alt="תצוגה מקדימה של הרקע"
                  class="mt-2 h-20 w-full rounded-xl border border-line object-cover object-[50%_65%]"
                  @error="previewFailed = true"
                />
                <p v-else class="error-text" role="alert">לא ניתן לטעון את התמונה</p>
              </div>
            </template>
            <div v-for="field in group.fields" :key="field.key" :class="{ 'sm:col-span-2': field.type === 'textarea' }">
              <label :for="`team-${field.key}`" class="field-label">{{ field.label }}</label>
              <textarea
                v-if="field.type === 'textarea'"
                :id="`team-${field.key}`"
                v-model="form[field.key]"
                rows="6"
                maxlength="5000"
                :aria-describedby="field.hint ? `team-${field.key}-hint` : undefined"
                class="field-input"
              />
              <input
                v-else
                :id="`team-${field.key}`"
                v-model="form[field.key]"
                :type="field.type"
                :required="field.required"
                :list="field.key === 'club' ? 'club-options' : undefined"
                :disabled="(field.key === 'club' && !fullAdmin) || (isLeagueSourceField(field.key) && hasManualLeague)"
                :aria-describedby="
                  field.hint
                    ? `team-${field.key}-hint`
                    : field.key === 'club' && !fullAdmin
                      ? 'club-hint'
                      : isLeagueSourceField(field.key) && hasManualLeague
                        ? 'ibasketball-locked-hint'
                        : undefined
                "
                class="field-input"
              />
              <p v-if="field.hint" :id="`team-${field.key}-hint`" class="mt-1 text-sm text-muted">{{ field.hint }}</p>
              <template v-if="field.key === 'club'">
                <datalist id="club-options"><option v-for="name in clubOptions" :key="name" :value="name" /></datalist>
                <p v-if="!fullAdmin" id="club-hint" class="mt-1 text-sm text-muted">רק מנהל ראשי יכול לשנות מועדון</p>
              </template>
              <div
                v-if="field.key === 'ibasketball_league_url' && team?.league_url_suggestion && !hasManualLeague && form.ibasketball_league_url !== team.league_url_suggestion"
                id="league-suggestion"
                class="mt-2 flex flex-wrap items-center gap-2 text-sm"
              >
                <span class="text-muted">הליגה העדכנית שזוהתה:</span>
                <bdi dir="ltr" class="break-all">{{ team.league_url_suggestion }}</bdi>
                <button type="button" class="btn-secondary" @click="form.ibasketball_league_url = team.league_url_suggestion">
                  השתמש בכתובת
                </button>
              </div>
              <template v-if="field.key === 'logo_url'">
                <ImageUpload label="העלאת לוגו" @uploaded="(url) => (form.logo_url = url)" />
                <img v-if="form.logo_url" :src="form.logo_url" alt="" class="mt-2 size-16 object-contain" />
              </template>
            </div>
            <div v-if="group.legend === 'מקורות נתונים'" class="sm:col-span-2">
              <p v-if="hasManualLeague" id="ibasketball-locked-hint" class="mb-3 text-sm text-muted">
                כדי לקשר ל-ibasketball, בחרו "ללא" בליגה הידנית.
              </p>
              <label for="team-manual_league_id" class="field-label">ליגה ידנית</label>
              <select
                id="team-manual_league_id"
                v-model="form.manual_league_id"
                :disabled="hasIbasketballUrl || manualLeaguesFailed"
                aria-describedby="manual-league-hint"
                class="field-input"
              >
                <option value="">ללא</option>
                <option v-for="league in leagueOptions" :key="league.id" :value="league.id">
                  {{ league.name }}{{ league.season !== manualLeagues.current_season ? ` (${seasonLabel(league.season)})` : '' }}
                </option>
              </select>
              <p v-if="manualLeaguesFailed" class="error-text" role="alert">שגיאה בטעינת הליגות הידניות</p>
              <p id="manual-league-hint" class="mt-1 text-sm text-muted">
                <template v-if="hasIbasketballUrl">כדי לבחור ליגה ידנית, נקו את שתי כתובות ibasketball.</template>
                <template v-else-if="manualLeaguesLoaded && !leagueOptions.length">אין ליגות ידניות לעונה הנוכחית. מנהל מועדון או מנהל ראשי יכולים ליצור ליגה.</template>
                <template v-else>לקבוצות שאינן ב-ibasketball.</template>
              </p>
              <RouterLink v-if="managesClubs" to="/admin/leagues" class="section-link">ניהול ליגות ידניות →</RouterLink>
            </div>
          </div>
        </fieldset>

        <p v-if="error" class="error-text" role="alert">{{ error }}</p>

        <div class="sticky-actions flex flex-wrap items-center gap-x-3 gap-y-1">
          <button type="submit" :disabled="submitting" class="btn-primary w-full sm:w-auto">
            שמירה
          </button>
          <span class="text-sm text-muted" aria-live="polite">{{ saved ? 'נשמר' : '' }}</span>
        </div>
      </form>

      <h2 class="page-title">תוכן הקבוצה</h2>
      <!-- grid-cols-1 = minmax(0,1fr): an implicit track grows to fit a long truncated item and overflows the page -->
      <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <TeamContentSection
          v-for="section in TEAM_SECTIONS"
          :id="section.resource"
          :key="section.resource"
          class="scroll-mt-24"
          :owner-id="teamId"
          :resource="section.resource"
          :heading="section.heading"
          :fields="section.fields"
          :reorderable="section.reorderable"
        />
      </div>
      <section class="card space-y-3">
        <h2 class="section-title">סרטונים ופלייבוק</h2>
        <div class="grid gap-3 sm:grid-cols-2">
          <RouterLink class="section-link" :to="`/${teamSlug(team)}/media?tab=videos`">ניהול בעמוד המדיה →</RouterLink>
          <RouterLink class="section-link" :to="`/${teamSlug(team)}/playbook`">ניהול בעמוד הפלייבוק →</RouterLink>
        </div>
      </section>
      <TeamAdminsSection v-if="fullAdmin || clubAdmin(team.club)" :team-id="teamId" :club="team.club" />
    </template>
    <div v-else-if="loading" class="space-y-3" aria-busy="true">
      <div class="skeleton h-32" />
      <div class="skeleton h-32" />
    </div>
    <p v-else class="error-text" role="alert">{{ error || 'הקבוצה לא נמצאה' }}</p>
  </section>
</template>
