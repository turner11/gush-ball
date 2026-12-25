<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'

import { useInlineEditor } from '../composables/useInlineEditor'
import { apiFetch } from '../lib/api'

// The editor's version of one highlight's note line: edit the caption, un-highlight, or open it in the studio.
// Un-highlighting is a PATCH, not a DELETE: the game payload can't say whether the clip is also in a briefing.
const props = defineProps({
  clip: { type: Object, required: true },
  number: { type: Number, required: true },
  teamId: { type: Number, required: true },
  studioRoute: { type: Object, required: true },
  removable: { type: Boolean, default: true }, // the player page can fix a caption but not un-highlight
})
const emit = defineEmits(['updated', 'removed', 'editing'])

const { editing, toggleEl, toggle } = useInlineEditor(ref(true))
// `editing` tells the highlights player to hold its auto-advance while the form is open (and when this goes away).
watch(editing, (open) => emit('editing', open))
onBeforeUnmount(() => emit('editing', false))
const draft = ref('')
const error = ref('')

function startEdit() {
  draft.value = props.clip.note ?? ''
  toggle()
}

async function patch(body) {
  error.value = ''
  try {
    return await apiFetch(`/teams/${props.teamId}/clips/${props.clip.id}`, { method: 'PATCH', body })
  } catch (e) {
    error.value = e.status === 403 ? 'אין הרשאה' : 'שגיאה בשמירה, נסו שוב'
    return null
  }
}

async function saveCaption() {
  const updated = await patch({ note: draft.value.trim() || null })
  if (!updated) return
  toggle()
  emit('updated', updated)
}

async function remove() {
  if (await patch({ is_highlight: false })) emit('removed', props.clip.id)
}
</script>

<template>
  <div class="space-y-1">
    <form v-if="editing" class="flex flex-wrap items-end gap-2" @submit.prevent="saveCaption">
      <div class="min-w-0 grow">
        <label :for="`caption-${clip.id}`" class="field-label">כיתוב</label>
        <textarea :id="`caption-${clip.id}`" v-model="draft" rows="2" maxlength="2000" class="field-input w-full"></textarea>
      </div>
      <button type="submit" class="btn-primary">שמירה</button>
      <button type="button" class="btn-ghost" @click="toggle">ביטול</button>
    </form>
    <template v-else>
      <p v-if="clip.note" class="max-w-prose whitespace-pre-line">{{ clip.note }}</p>
      <div class="flex flex-wrap items-center gap-2">
        <button ref="toggleEl" type="button" class="btn-ghost" :aria-label="`עריכת כיתוב לסרטון ${number}`" @click="startEdit">עריכת כיתוב</button>
        <button v-if="removable" type="button" class="btn-danger-ghost" :aria-label="`הסרת סרטון ${number} מההיילייטס`" @click="remove">הסרה מההיילייטס</button>
        <RouterLink :to="{ ...studioRoute, query: { clip: clip.id } }" class="section-link" :aria-label="`סרטון ${number} בסטודיו`">בסטודיו</RouterLink>
      </div>
    </template>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
  </div>
</template>
