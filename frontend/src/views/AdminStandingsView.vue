<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'

import AppIcon from '../components/AppIcon.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import FilterCombobox from '../components/FilterCombobox.vue'
import SyncStatus from '../components/SyncStatus.vue'
import { fullAdmin, ownTeams, useAuth } from '../composables/useAuth'
import { useFavorites } from '../composables/useFavorites'
import { apiFetch } from '../lib/api'
import { seasonLabel } from '../lib/leagues'
import { teamRows } from '../lib/standings'

// `column` is the (shorter) table header; `numeric` fields are sent as numbers.
const FIELDS = [
  { key: 'league_name', label: 'ליגה', column: 'ליגה', type: 'text' },
  { key: 'team_name', label: 'קבוצה', column: 'קבוצה', type: 'text' },
  { key: 'rank', label: 'דירוג', column: 'דירוג', type: 'number' },
  { key: 'played', label: 'משחקים', column: 'משחקים', type: 'number' },
  { key: 'won', label: 'נצחונות', column: 'נצחונות', type: 'number' },
  { key: 'lost', label: 'הפסדים', column: 'הפסדים', type: 'number' },
  { key: 'points_for', label: 'נקודות זכות', column: "נק' זכות", type: 'number' },
  { key: 'points_against', label: 'נקודות חובה', column: "נק' חובה", type: 'number' },
  { key: 'points', label: 'נקודות', column: 'נקודות', type: 'number' },
]

// Every row in the table shares the selected league, so the table skips that column.
const TABLE_FIELDS = FIELDS.filter((f) => f.key !== 'league_name')

function emptyForm(league = '') {
  return { ...Object.fromEntries(FIELDS.map((f) => [f.key, ''])), league_name: league }
}

// A full admin writes any league (free-text name). A team or club admin sees their own team's league(s) (club admins every
// league) and writes only the manual leagues their teams are attached to; the server enforces the same rule (#759).
const { user } = useAuth()

const rows = ref([])
const team = ref(null)
const loading = ref(true)
const loadError = ref(null)
const selectedLeague = ref(null) // null = not chosen yet, '' = all leagues
const editing = ref(null)
const form = ref(emptyForm())
const error = ref(null)
const pendingDelete = ref(null)

const { sortGroups } = useFavorites()
const teams = ref([]) // fetched once in loadRows, so the default league is ranked before it is picked; also puts the leagues holding the user's teams first
const manualLeagues = ref({ current_season: null, leagues: [] }) // scoped admins only: decides which leagues they may write
const syncLeagues = ref([]) // synced ibasketball leagues; fail-soft (the server still refuses a clashing name)

const ownManualLeagues = computed(() => {
  const ids = new Set(ownTeams(teams.value).map((t) => t.manual_league_id))
  return manualLeagues.value.leagues.filter((l) => ids.has(l.id))
})
// A name shared with a synced league stays full-admin only: the nightly sync could write that table.
const writableLeagues = computed(() => ownManualLeagues.value.filter((l) => !syncLeagues.value.some((s) => s.name === l.name)))
const canWrite = (leagueName) => fullAdmin.value || writableLeagues.value.some((l) => l.name === leagueName)
// New rows go only to current-season leagues; old ones stay editable (same rule as the team page's picker).
const isCurrent = (l) => manualLeagues.value.current_season == null || l.season === manualLeagues.value.current_season
const currentLeagues = computed(() => writableLeagues.value.filter(isCurrent))
const formLeagues = computed(() => {
  const own = writableLeagues.value.find((l) => l.name === editing.value?.league_name)
  return own && !currentLeagues.value.includes(own) ? [...currentLeagues.value, own] : currentLeagues.value
})
const showForm = computed(() => fullAdmin.value || formLeagues.value.length > 0)
const leagueOptionLabel = (l) => (isCurrent(l) ? l.name : `${l.name} (${seasonLabel(l.season)})`)

// A full admin starts on the selected league; a scoped admin on it only if writable, else their one league, else a forced choice.
function defaultLeague() {
  const selected = selectedLeague.value ?? ''
  if (fullAdmin.value) return selected
  const names = currentLeagues.value.map((l) => l.name)
  if (names.includes(selected)) return selected
  return names.length === 1 ? names[0] : ''
}

watch([selectedLeague, () => currentLeagues.value.map((l) => l.name).join('|')], () => {
  if (!editing.value) form.value.league_name = defaultLeague()
})

const leagueNote = computed(() => {
  const name = selectedLeague.value
  if (fullAdmin.value || !name) return null
  if (ownManualLeagues.value.some((l) => l.name === name) && !canWrite(name))
    return { text: 'גם ב-ibasketball יש ליגה בשם הזה, ולכן רק מנהל ראשי יכול לערוך את הטבלה. שינוי שם הליגה הידנית יחזיר את העריכה.' }
  if (canWrite(name) && !currentLeagues.value.some((l) => l.name === name))
    return {
      text: 'הליגה הידנית היא מעונה קודמת. אפשר לתקן שורות קיימות; כדי להוסיף שורות, שייכו את הקבוצה לליגה של העונה הנוכחית.',
      link: true,
    }
  return null
})

const leagues = computed(() => {
  const visible = !fullAdmin.value && team.value ? teamRows(rows.value, team.value) : rows.value
  const names = [...new Set([...visible.map((r) => r.league_name), ...ownManualLeagues.value.map((l) => l.name)])]
  return sortGroups(
    names,
    (name) => {
      const inLeague = rows.value.filter((r) => r.league_name === name)
      return teams.value.filter((t) => teamRows(inLeague, t).length || ownManualLeagues.value.some((l) => l.name === name && l.id === t.manual_league_id))
    },
    (name) => name,
  )
})
const leagueRows = computed(() =>
  selectedLeague.value
    ? rows.value.filter((r) => r.league_name === selectedLeague.value)
    : rows.value.filter((r) => leagues.value.includes(r.league_name)), // all: stays within a team admin's scope
)
// Whether a scoped admin can add a row to what the filter shows ("all leagues": to any of theirs).
const canAddHere = computed(() => currentLeagues.value.some((l) => !selectedLeague.value || l.name === selectedLeague.value))
const showActions = computed(() => leagueRows.value.some((r) => canWrite(r.league_name)))
const tableFields = computed(() => (selectedLeague.value ? TABLE_FIELDS : FIELDS))

// Pick the first league on load, and recover when the selected league's last row is deleted.
watch(
  leagues,
  (ls) => {
    const missing = selectedLeague.value && !ls.includes(selectedLeague.value)
    if (missing || (selectedLeague.value === null && ls.length)) selectedLeague.value = ls[0] ?? ''
  },
  { immediate: true },
)

async function loadRows() {
  try {
    const scoped = !fullAdmin.value
    ;[rows.value, team.value, teams.value, manualLeagues.value] = await Promise.all([
      apiFetch('/standings'),
      user.value?.team_id ? apiFetch(`/teams/${user.value.team_id}`) : null,
      // fail-soft for a full admin (only the sort and the sync button need it); a scoped admin's write access depends on it
      scoped ? apiFetch('/teams') : apiFetch('/teams').catch(() => []),
      scoped ? apiFetch('/manual-leagues') : manualLeagues.value,
    ])
  } catch {
    loadError.value = 'שגיאה בטעינת הטבלה, נסו שוב'
  } finally {
    loading.value = false
  }
}

// Fail-soft: without these the league sync button is just hidden and a name clash is left to the server.
async function loadSyncTargets() {
  try {
    syncLeagues.value = await apiFetch('/leagues')
  } catch {
    syncLeagues.value = []
  }
}
// The selected league, if an in-scope team with a scrape url belongs to it (the url also tells duplicate names apart).
const syncLeague = computed(() => {
  const urls = new Set(ownTeams(teams.value).filter((t) => t.ibasketball_team_url).map((t) => t.ibasketball_league_url))
  return syncLeagues.value.find((l) => l.name === selectedLeague.value && urls.has(l.url)) ?? null
})

onMounted(() => {
  loadRows()
  loadSyncTargets()
})

function resetForm() {
  editing.value = null
  form.value = emptyForm(defaultLeague())
}

const formEl = ref(null)

async function startEdit(row) {
  editing.value = row
  form.value = { ...row }
  await nextTick() // an old-season league's form is only mounted once editing starts
  formEl.value?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
}

function buildPayload() {
  return Object.fromEntries(
    FIELDS.map(({ key, type }) => {
      const value = form.value[key]
      return [key, type === 'number' ? Number(value || 0) : value]
    }),
  )
}

async function onSubmit() {
  const payload = buildPayload()

  error.value = null
  try {
    if (editing.value) {
      const updated = await apiFetch(`/standings/${editing.value.id}`, { method: 'PATCH', body: payload })
      const idx = rows.value.findIndex((r) => r.id === updated.id)
      if (idx !== -1) rows.value[idx] = updated
    } else {
      const created = await apiFetch('/standings', { method: 'POST', body: payload })
      rows.value.push(created)
    }

    selectedLeague.value = payload.league_name
    resetForm()
  } catch {
    error.value = 'שגיאה בשמירת השורה, נסו שוב'
  }
}

async function onDelete(row) {
  pendingDelete.value = null
  error.value = null
  try {
    await apiFetch(`/standings/${row.id}`, { method: 'DELETE' })
    rows.value = rows.value.filter((r) => r.id !== row.id)
  } catch {
    error.value = 'שגיאה במחיקת השורה, נסו שוב'
  }
}
</script>

<template>
  <section class="space-y-6">
    <div class="page-header">
      <h1 class="page-title">ניהול טבלת ליגה</h1>
      <FilterCombobox
        v-if="leagues.length"
        id="league-select"
        :model-value="selectedLeague ?? ''"
        @update:model-value="selectedLeague = $event"
        label="ליגה"
        all-label="כל הליגות"
        :options="leagues.map((name) => ({ value: name, label: name }))"
        class="w-full sm:w-64"
      />
    </div>

    <SyncStatus v-if="syncLeague" v-slot="{ start, busy }" @finished="loadRows">
      <button type="button" class="btn-secondary w-full sm:w-auto" :disabled="busy" @click="start(`/sync/league/${syncLeague.ibasketball_id}`)">
        סנכרן תוצאות וטבלה
      </button>
    </SyncStatus>

    <div v-if="loading" class="space-y-3" aria-busy="true">
      <div class="skeleton h-10 w-64" />
      <div class="skeleton h-64" />
    </div>
    <p v-else-if="loadError" class="error-text" role="alert">{{ loadError }}</p>

    <div v-else :class="['grid gap-6 lg:items-start', { 'lg:grid-cols-[minmax(0,1fr)_22rem]': showForm }]">
      <div class="min-w-0">
        <p v-if="leagueNote" class="mb-3 text-sm text-muted">
          {{ leagueNote.text }}
          <RouterLink v-if="leagueNote.link" :to="{ name: 'admin-teams' }" class="section-link">לקבוצות</RouterLink>
        </p>
        <p v-if="error && !showForm" class="error-text mb-3" role="alert">{{ error }}</p>
        <div v-if="leagueRows.length" class="table-wrap">
          <table class="data-table">
            <thead>
              <tr class="table-header-row">
                <th v-for="field in tableFields" :key="field.key">{{ field.column }}</th>
                <th v-if="showActions"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in leagueRows" :key="row.id" class="table-body-row">
                <td v-for="field in tableFields" :key="field.key" :data-label="field.column">{{ row[field.key] }}</td>
                <td v-if="showActions" class="justify-end">
                  <span v-if="canWrite(row.league_name)" class="inline-flex gap-1">
                    <button type="button" class="btn-ghost" @click="startEdit(row)">עריכה</button>
                    <button type="button" class="btn-danger-ghost" @click="pendingDelete = row">מחיקה</button>
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else-if="!fullAdmin && !ownManualLeagues.length" class="empty-state">
          לא נמצאה טבלת ליגה עבור הקבוצה. הריצו סנכרון טבלת ליגה בעמוד הראשי.
          <RouterLink :to="{ name: 'admin-home' }" class="section-link">לסנכרון</RouterLink>
        </p>
        <p v-else-if="!fullAdmin" class="empty-state">אין שורות טבלה עדיין.{{ canAddHere ? ' הוסיפו שורה בטופס.' : '' }}</p>
        <p v-else class="empty-state">אין שורות טבלה עדיין. הוסיפו שורה או הריצו סנכרון בעמוד הראשי.</p>
      </div>

      <form v-if="showForm" id="standing-form" ref="formEl" class="card scroll-mt-24 space-y-3 lg:sticky lg:top-20" @submit.prevent="onSubmit">
        <h2 class="section-title">{{ editing ? 'עריכת שורה' : 'הוספת שורה' }}</h2>

        <p v-if="error" class="error-text" role="alert">{{ error }}</p>

        <div class="grid grid-cols-2 gap-3">
          <div v-for="field in FIELDS" :key="field.key" :class="{ 'col-span-2': ['league_name', 'team_name'].includes(field.key) }">
            <label :for="`standing-${field.key.replaceAll('_', '-')}`" class="field-label">{{ field.label }}</label>
            <select
              v-if="field.key === 'league_name' && !fullAdmin"
              :id="`standing-${field.key.replaceAll('_', '-')}`"
              v-model="form.league_name"
              required
              class="field-input"
            >
              <option value="" disabled>בחרו ליגה</option>
              <option v-for="l in formLeagues" :key="l.id" :value="l.name">{{ leagueOptionLabel(l) }}</option>
            </select>
            <input
              v-else
              :id="`standing-${field.key.replaceAll('_', '-')}`"
              v-model="form[field.key]"
              :type="field.type"
              required
              :aria-describedby="field.key === 'team_name' && !fullAdmin ? 'standing-team-hint' : undefined"
              class="field-input"
            />
            <p v-if="field.key === 'team_name' && !fullAdmin" id="standing-team-hint" class="mt-1 text-sm text-muted">
              כתבו את שם הקבוצה שלכם בדיוק כמו באתר, כדי שהטבלה תופיע בעמוד שלה.
            </p>
          </div>
        </div>

        <div class="flex gap-2">
          <button type="submit" class="btn-primary">
            {{ editing ? 'שמירה' : 'הוספה' }}
          </button>
          <button v-if="editing" type="button" class="btn-secondary" @click="resetForm">
            ביטול
          </button>
        </div>
      </form>
    </div>
    <a v-if="showForm" href="#standing-form" class="fab lg:hidden" aria-label="הוספת שורה"><AppIcon name="plus" /></a>

    <ConfirmDialog
      confirm-label="מחיקה"
      :open="pendingDelete !== null"
      :message="`למחוק את השורה של ${pendingDelete?.team_name}?`"
      @update:open="(value) => !value && (pendingDelete = null)"
      @confirm="onDelete(pendingDelete)"
    />
  </section>
</template>
