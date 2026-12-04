<script setup>
import { onMounted, ref } from 'vue'

import { apiFetch } from '../lib/api'
import VideoSegmentFields from './VideoSegmentFields.vue'

const props = defineProps({ player: { type: Object, required: true } })
const emit = defineEmits(['change', 'close'])

const title = ref('')
const url = ref('')
const adding = ref(false)
const error = ref('')
const titleInput = ref(null)

onMounted(() => titleInput.value?.focus())

async function add() {
  if (adding.value || !title.value.trim() || !url.value.trim()) return
  adding.value = true
  error.value = ''
  try {
    const video = await apiFetch(`/players/${props.player.id}/videos`, {
      method: 'POST',
      body: { title: title.value, url: url.value },
    })
    emit('change', [...props.player.videos, video])
    title.value = ''
    url.value = ''
  } catch (e) {
    if (e.status === 409) error.value = e.message
    else error.value = e.status === 422 ? 'קישור יוטיוב לא תקין (youtube.com / youtu.be)' : 'שגיאה בהוספת סרטון, נסו שוב'
  } finally {
    adding.value = false
  }
}
</script>

<template>
  <div class="space-y-2">
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>

    <div>
      <label for="player-video-title" class="field-label">כותרת הסרטון</label>
      <input id="player-video-title" ref="titleInput" v-model="title" type="text" maxlength="200" class="field-input" @keydown.enter.prevent="add" />
    </div>
    <div>
      <label for="player-video-url" class="field-label">קישור יוטיוב</label>
      <input
        id="player-video-url"
        v-model="url"
        type="url"
        dir="ltr"
        inputmode="url"
        aria-describedby="player-video-hint"
        class="field-input"
        @keydown.enter.prevent="add"
      />
      <p id="player-video-hint" class="text-sm text-muted">youtube.com או youtu.be</p>
    </div>
    <VideoSegmentFields v-model="url" id="player-video-segment" />
    <div class="flex flex-wrap gap-2">
      <button type="button" class="btn-secondary" data-testid="add-video" :disabled="adding" @click="add">
        {{ adding ? 'מוסיף…' : 'הוספת סרטון' }}
      </button>
      <button type="button" class="btn-secondary" @click="emit('close')">סגירה</button>
    </div>
  </div>
</template>
