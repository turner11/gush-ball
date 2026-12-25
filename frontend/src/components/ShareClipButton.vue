<script setup>
import { ref, watch } from 'vue'

import AppIcon from './AppIcon.vue'

// Shares this page's own link to one clip: <page>?clip=<id>. Only the url goes in the share sheet, never a clip's note.
const props = defineProps({ clipId: { type: Number, required: true }, label: { type: String, required: true } })

const result = ref(null) // null | 'copied' | 'failed'
const link = ref('')
watch(() => props.clipId, () => (result.value = null))

async function share() {
  result.value = null
  link.value = `${location.origin}${location.pathname}?clip=${props.clipId}`
  if (navigator.share) {
    try {
      await navigator.share({ url: link.value })
      return
    } catch (e) {
      // cancelled, or a second click while the sheet is open
      if (e.name === 'AbortError' || e.name === 'InvalidStateError') return
    }
  }
  try {
    await navigator.clipboard.writeText(link.value) // undefined on http: the TypeError lands here too
    result.value = 'copied'
  } catch {
    result.value = 'failed'
  }
}
</script>

<template>
  <div>
    <button type="button" class="btn-ghost" data-test="share-clip" :aria-label="label" @click="share"><AppIcon name="share" />שיתוף</button>
    <p aria-live="polite" class="text-sm text-muted">
      <template v-if="result === 'copied'">הקישור הועתק</template>
      <template v-else-if="result === 'failed'">
        לא ניתן להעתיק, העתיקו ידנית:
        <code dir="ltr" class="select-all break-all">{{ link }}</code>
      </template>
    </p>
  </div>
</template>
