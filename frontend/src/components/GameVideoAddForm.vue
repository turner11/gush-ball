<script setup>
import { ref } from 'vue'
import { RouterLink } from 'vue-router'

import { apiFetch } from '../lib/api'
import { appendFootage } from '../lib/games'
import { youtubeId } from '../lib/youtube'

// One "add a video" flow for a game: a whole-video highlight (a clip) or full-game footage (Game.video_urls).
const props = defineProps({
  teamId: { type: Number, required: true },
  gameId: { type: Number, required: true },
  videoUrls: { type: Array, required: true },
  studioRoute: { type: Object, required: true },
})
const emit = defineEmits(['highlight', 'footage', 'cancel'])

const url = ref('')
const kind = ref('highlight')
const caption = ref('')
const saving = ref(false)
const error = ref('')

const ERRORS = {
  highlight: { 422: 'קישור לא תקין' },
  footage: { 422: 'הקישור לא נשמר (רק YouTube, עד 10 סרטונים)' },
}

async function addHighlight() {
  const body = { game_id: props.gameId, source_url: url.value.trim(), is_highlight: true, note: caption.value.trim() || null }
  emit('highlight', await apiFetch(`/teams/${props.teamId}/clips`, { method: 'POST', body }))
}

async function addFootage() {
  const link = url.value.trim()
  if (!youtubeId(link)) throw new Error('רק קישורי YouTube')
  const list = appendFootage(props.videoUrls, link)
  if (list === props.videoUrls) throw new Error('הסרטון כבר ברשימת הצילומים')
  emit('footage', await apiFetch(`/teams/${props.teamId}/games/${props.gameId}/video-urls`, { method: 'PUT', body: list }))
}

async function onSubmit() {
  saving.value = true
  error.value = ''
  try {
    await (kind.value === 'highlight' ? addHighlight() : addFootage())
  } catch (e) {
    error.value = e.status ? (ERRORS[kind.value][e.status] ?? (e.status === 403 ? 'אין הרשאה' : 'שגיאה בהוספת הסרטון, נסו שוב')) : e.message
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="space-y-4" @submit.prevent="onSubmit">
    <div>
      <label for="game-video-url" class="field-label">קישור YouTube</label>
      <input id="game-video-url" v-model="url" type="url" class="field-input w-full" dir="ltr" inputmode="url" required />
    </div>
    <fieldset>
      <legend class="field-label">מה זה?</legend>
      <label class="flex min-h-11 items-center gap-2">
        <input v-model="kind" type="radio" name="game-video-kind" value="highlight" class="size-5" />
        היילייט – יוצג בעמוד המשחק
      </label>
      <label class="flex min-h-11 items-center gap-2">
        <input v-model="kind" type="radio" name="game-video-kind" value="footage" class="size-5" />
        המשחק המלא – לעריכה בסטודיו
      </label>
    </fieldset>
    <div v-if="kind === 'highlight'">
      <label for="game-video-note" class="field-label">כיתוב (לא חובה)</label>
      <input id="game-video-note" v-model="caption" type="text" class="field-input w-full" />
    </div>
    <RouterLink :to="studioRoute" class="section-link">לעריכה מתקדמת בסטודיו →</RouterLink>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <div class="flex justify-end gap-2">
      <button type="button" class="btn-ghost" @click="emit('cancel')">ביטול</button>
      <button type="submit" class="btn-primary" :disabled="saving">הוספה</button>
    </div>
  </form>
</template>
