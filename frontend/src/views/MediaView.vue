<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { useRoute } from 'vue-router'

import ImageGallery from '../components/ImageGallery.vue'
import LoadError from '../components/LoadError.vue'
import TeamContentSection from '../components/TeamContentSection.vue'
import VideoCard from '../components/VideoCard.vue'
import { canEditTeam } from '../composables/useAuth'
import { useInlineEditor } from '../composables/useInlineEditor'
import { useSelectedTeam } from '../composables/useSelectedTeam'
import { apiFetch } from '../lib/api'
import { teamMedia } from '../lib/games'
import { CONTENT_SECTIONS } from '../lib/teamContent'

const videos = ref([])
const images = ref([])
const games = ref([])
const loading = ref(false)
const loadError = ref(false)

// DefaultLayout picks the default team; this view only follows the selection.
const { selectedTeamId } = useSelectedTeam()

const media = computed(() => teamMedia(videos.value, images.value, games.value))

async function load() {
  loadError.value = false
  if (!selectedTeamId.value) {
    videos.value = images.value = games.value = []
    return
  }
  const id = selectedTeamId.value
  loading.value = true
  try {
    const [v, i, g] = await Promise.all([
      apiFetch(`/teams/${id}/videos`),
      apiFetch(`/teams/${id}/images`),
      apiFetch(`/teams/${id}/games`),
    ])
    if (id !== selectedTeamId.value) return // a newer team was selected meanwhile
    videos.value = v
    images.value = i
    games.value = g
  } catch {
    if (id === selectedTeamId.value) loadError.value = true
  } finally {
    if (id === selectedTeamId.value) loading.value = false
  }
}

watch(selectedTeamId, load, { immediate: true })

const canEdit = computed(() => !!selectedTeamId.value && canEditTeam(selectedTeamId.value))
const { editing, toggleEl: editToggle, toggle: toggleEditing } = useInlineEditor(canEdit, load) // closing shows what the editors changed

// The CTA unmounts when the editor opens, so move focus to the first field.
async function addVideo() {
  toggleEditing()
  await nextTick()
  document.getElementById('videos-title')?.focus()
}

// The home page's "all videos" link opens ?tab=videos.
const defaultTab = useRoute()?.query.tab === 'videos' ? 'videos' : 'images'
const tabs = [
  { value: 'images', label: 'תמונות' },
  { value: 'videos', label: 'סרטונים' },
]
</script>

<template>
  <section class="space-y-6">
    <div class="page-header">
      <h1 class="page-title">מדיה</h1>
      <button v-if="canEdit && !loadError" ref="editToggle" type="button" class="btn-secondary" :aria-expanded="editing" @click="toggleEditing">
        {{ editing ? 'סיום עריכה' : 'עריכת מדיה' }}
      </button>
    </div>

    <LoadError v-if="loadError" message="שגיאה בטעינת המדיה" @retry="load" />

    <TabsRoot v-else :default-value="defaultTab" dir="rtl" class="space-y-6">
      <TabsList class="segmented">
        <TabsTrigger
          v-for="tab in tabs"
          :key="tab.value"
          :value="tab.value"
          class="segmented-item"
        >
          {{ tab.label }}
        </TabsTrigger>
      </TabsList>

      <TabsContent value="images">
        <TeamContentSection v-if="editing" :key="selectedTeamId" :owner-id="selectedTeamId" v-bind="CONTENT_SECTIONS.images" />
        <div v-else-if="loading" class="skeleton h-32" aria-busy="true" />
        <ImageGallery v-else-if="media.images.length" :images="media.images" fallback-alt="תמונה של הקבוצה" />
        <p v-else class="empty-state">אין תמונות עדיין.</p>
      </TabsContent>

      <TabsContent value="videos">
        <TeamContentSection v-if="editing" :key="selectedTeamId" :owner-id="selectedTeamId" v-bind="CONTENT_SECTIONS.videos" />
        <div v-else-if="loading" class="space-y-3" aria-busy="true">
          <div class="skeleton h-32" />
          <div class="skeleton h-32" />
        </div>
        <ul v-else-if="media.videos.length" class="grid gap-6 sm:grid-cols-2">
          <li v-for="video in media.videos" :key="video.id"><VideoCard :video="video" :level="2" /></li>
        </ul>
        <div v-else-if="canEdit" class="empty-state space-y-3">
          <p>עדיין אין סרטונים לקבוצה.</p>
          <button type="button" class="btn-primary" @click="addVideo">הוספת סרטון</button>
        </div>
        <p v-else class="empty-state">אין סרטונים עדיין.</p>
      </TabsContent>
    </TabsRoot>
  </section>
</template>
