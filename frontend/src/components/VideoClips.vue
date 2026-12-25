<script setup>
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'

import { clipUrl, groupBySection } from '../lib/clips'
import ShareClipButton from './ShareClipButton.vue'
import VideoCard from './VideoCard.vue'

// Read-only clips of a game's or a player's briefing, grouped by section, one card per clip.
// linkedId: the clip a shared link points to; it is marked and is the reveal target.
const props = defineProps({ clips: { type: Array, required: true }, linkedId: { type: Number, default: null } })

const groups = computed(() => groupBySection(props.clips))
const isVideo = (clip) => !!clip.source_url
// What a clip is called: its section, numbered when the section has several clips.
const clipTitle = (group, j) => (group.section ?? 'קטע') + (group.clips.length > 1 ? ` ${j + 1}` : '')
const revealClass = 'scroll-mt-24 outline-none'
const marked = (clip) => clip.id === props.linkedId && 'rounded-2xl ring-2 ring-ink ring-offset-4 ring-offset-raised'

// A cross-origin iframe never reports a play, but clicking or tabbing into one blurs the window and makes it
// the active element: that is the video to enlarge. Keys are "group-clip", so they reset with the list.
const root = useTemplateRef('root')
const activeVideo = ref(null)
watch(() => props.clips, () => (activeVideo.value = null))
function syncActiveVideo() {
  const focused = document.activeElement
  if (focused?.tagName !== 'IFRAME' || !root.value?.contains(focused)) return // only a video: the share button blurs the window too, and the page can hold two lists
  const key = focused.closest?.('[data-video-key]')?.dataset.videoKey
  if (key) activeVideo.value = key
}
// Moving focus from one iframe to another fires no second window blur, so keep polling while the window is blurred.
let blurPoll = null
function onWindowBlur() {
  syncActiveVideo()
  blurPoll ??= setInterval(syncActiveVideo, 300)
}
function stopBlurPoll() {
  clearInterval(blurPoll)
  blurPoll = null
}
onMounted(() => {
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', stopBlurPoll)
})
onUnmounted(() => {
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', stopBlurPoll)
  stopBlurPoll()
})
</script>

<template>
  <ol ref="root" class="space-y-6">
    <li v-for="(group, i) in groups" :key="i" class="space-y-2">
      <!-- one video: its card carries the section as its title -->
      <div
        v-if="group.clips.length === 1 && isVideo(group.clips[0])"
        :id="`briefing-${group.clips[0].id}`"
        tabindex="-1"
        class="space-y-2"
        :class="[revealClass, marked(group.clips[0])]"
      >
        <VideoCard :video="{ url: clipUrl(group.clips[0]), title: group.section ?? 'קטע' }" :level="3" />
        <p v-if="group.clips[0].note" class="max-w-prose whitespace-pre-line">{{ group.clips[0].note }}</p>
        <ShareClipButton :clip-id="group.clips[0].id" :label="`שיתוף ${clipTitle(group, 0)}`" />
      </div>
      <template v-else>
        <h3 v-if="group.section" class="font-bold">{{ group.section }}</h3>
        <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <template v-for="(clip, j) in group.clips" :key="clip.id">
            <li
              v-if="isVideo(clip)"
              :id="`briefing-${clip.id}`"
              tabindex="-1"
              :data-video-key="`${i}-${j}`"
              class="space-y-2"
              :class="[revealClass, marked(clip), activeVideo === `${i}-${j}` && 'sm:order-first sm:col-span-full']"
            >
              <VideoCard :video="{ url: clipUrl(clip), title: `${group.section ?? 'קטע'} ${j + 1}` }" :show-title="false" />
              <p v-if="clip.note" class="max-w-prose whitespace-pre-line">{{ clip.note }}</p>
              <ShareClipButton :clip-id="clip.id" :label="`שיתוף ${clipTitle(group, j)}`" />
            </li>
            <li v-else :id="`briefing-${clip.id}`" tabindex="-1" class="space-y-2 sm:col-span-full" :class="[revealClass, marked(clip)]">
              <p class="max-w-prose whitespace-pre-line">{{ clip.note }}</p>
              <ShareClipButton :clip-id="clip.id" :label="`שיתוף ${clipTitle(group, j)}`" />
            </li>
          </template>
        </ul>
      </template>
    </li>
  </ol>
</template>
