<script setup>
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

import ConfirmDialog from '../components/ConfirmDialog.vue'
import LoadError from '../components/LoadError.vue'
import { managesClubs } from '../composables/useAuth'
import { apiFetch } from '../lib/api'
import { seasonLabel } from '../lib/leagues'

const leagues = ref([])
const currentSeason = ref(null)
const loading = ref(true)
const loadError = ref(null)

const editing = ref(null)
const form = ref({ name: '', season: '' })
const saving = ref(false)
const formError = ref(null)
const listError = ref(null)
const pendingDelete = ref(null)
const formEl = ref(null)

// Only a 409 message is written for admins (it names the teams or the clash); a 422 detail is a pydantic list.
const messageFor = (err, fallback) => (err.status === 409 ? err.message : fallback)

async function load() {
  loading.value = true
  loadError.value = null
  try {
    const data = await apiFetch('/manual-leagues')
    leagues.value = data.leagues
    currentSeason.value = data.current_season
    if (form.value.season === '') form.value.season = currentSeason.value ?? '' // a retry prefills without touching what was typed
  } catch {
    loadError.value = 'שגיאה בטעינת הליגות'
  } finally {
    loading.value = false
  }
}

function resetForm() {
  editing.value = null
  formError.value = null
  form.value = { name: '', season: currentSeason.value ?? '' }
}

function startEdit(league) {
  editing.value = league
  form.value = { name: league.name, season: league.season }
  formError.value = null
  formEl.value?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
}

async function onSubmit() {
  saving.value = true
  formError.value = null
  const body = { name: form.value.name, season: Number(form.value.season) }
  try {
    await apiFetch(editing.value ? `/manual-leagues/${editing.value.id}` : '/manual-leagues', {
      method: editing.value ? 'PATCH' : 'POST',
      body,
    })
    resetForm()
    await load() // keeps the server's order
  } catch (err) {
    formError.value = messageFor(err, 'שגיאה בשמירת הליגה, נסו שוב')
  } finally {
    saving.value = false
  }
}

async function onDelete(league) {
  pendingDelete.value = null
  listError.value = null
  try {
    await apiFetch(`/manual-leagues/${league.id}`, { method: 'DELETE' })
    leagues.value = leagues.value.filter((l) => l.id !== league.id)
    if (editing.value?.id === league.id) resetForm()
  } catch (err) {
    listError.value = messageFor(err, 'שגיאה במחיקת הליגה, נסו שוב')
  }
}

onMounted(async () => {
  if (!managesClubs.value) return
  await load()
})
</script>

<template>
  <section class="space-y-6">
    <div class="page-header">
      <div>
        <h1 class="page-title">ליגות ידניות</h1>
        <p class="text-muted">ליגות לקבוצות שאינן ב-ibasketball.</p>
      </div>
      <RouterLink to="/admin/teams" class="section-link">→ כל הקבוצות</RouterLink>
    </div>

    <p v-if="!managesClubs" class="empty-state">רק מנהל מועדון או מנהל ראשי יכולים לנהל ליגות ידניות.</p>
    <LoadError v-else-if="loadError" :message="loadError" @retry="load" />
    <div v-else class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <div class="min-w-0 space-y-3">
        <p v-if="listError" class="error-text" role="alert">{{ listError }}</p>
        <div v-if="loading" class="space-y-2" aria-busy="true">
          <div v-for="n in 3" :key="n" class="skeleton h-14" />
        </div>
        <ul v-else-if="leagues.length" class="card divide-y divide-line p-0">
          <li v-for="league in leagues" :key="league.id" class="flex flex-wrap items-center gap-3 p-3">
            <span class="min-w-0 break-words font-bold">{{ league.name }}</span>
            <span class="badge-muted">{{ seasonLabel(league.season) }}</span>
            <span class="ms-auto inline-flex gap-1">
              <button type="button" class="btn-ghost" @click="startEdit(league)">עריכה</button>
              <button type="button" class="btn-danger-ghost" @click="pendingDelete = league">מחיקה</button>
            </span>
          </li>
        </ul>
        <p v-else class="empty-state">אין ליגות ידניות עדיין. הוסיפו ליגה בטופס.</p>
      </div>

      <form ref="formEl" class="card scroll-mt-24 space-y-3 lg:sticky lg:top-20" @submit.prevent="onSubmit">
        <h2 class="section-title">{{ editing ? 'עריכת ליגה' : 'ליגה חדשה' }}</h2>
        <p v-if="formError" class="error-text" role="alert">{{ formError }}</p>
        <div>
          <label for="league-name" class="field-label">שם</label>
          <input id="league-name" v-model="form.name" type="text" required maxlength="120" class="field-input" />
        </div>
        <div>
          <label for="league-season" class="field-label">עונה</label>
          <input
            id="league-season"
            v-model="form.season"
            type="number"
            required
            min="2000"
            max="2100"
            aria-describedby="league-season-hint"
            class="field-input"
          />
          <p id="league-season-hint" class="mt-1 text-sm text-muted">שנת פתיחת העונה: 2026 היא עונת 2026-27.</p>
        </div>
        <div class="flex gap-2">
          <button type="submit" class="btn-primary" :disabled="saving">{{ editing ? 'שמירה' : 'יצירה' }}</button>
          <button v-if="editing" type="button" class="btn-secondary" @click="resetForm">ביטול</button>
        </div>
      </form>
    </div>

    <ConfirmDialog
      confirm-label="מחיקה"
      :open="pendingDelete !== null"
      :message="`למחוק את הליגה ${pendingDelete?.name}? שורות הטבלה שלה נשמרות.`"
      @update:open="(value) => !value && (pendingDelete = null)"
      @confirm="onDelete(pendingDelete)"
    />
  </section>
</template>
