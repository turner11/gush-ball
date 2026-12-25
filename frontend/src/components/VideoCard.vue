<script>
// The embedded player now playing, shared by every card on the page so starting one pauses the other.
let playingPlayer = null
</script>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { formatTimestamp, loadYouTubeApi, videoSegment, youtubeEmbedUrl, youtubeId, youtubeWatchUrl } from '../lib/youtube'
import AppIcon from './AppIcon.vue'

// level: the heading level, so a card nests under whatever heading its page has
// showTitle: false when a parent heading already names the card (iframe title and link label stay)
// A changed video.url is cued in the same player (nothing plays); the exposed play(url) loads and starts a clip.
// Emits `ready` with the YT player, `playing`, and `ended` once per finished clip.
const props = defineProps({ video: { type: Object, required: true }, level: { type: Number, default: 3 }, showTitle: { type: Boolean, default: true } })
const emit = defineEmits(['ready', 'playing', 'ended'])

const segment = computed(() => videoSegment(props.video.url))
const frame = useTemplateRef('frame')
// Never change `src` once a YT.Player is attached: that reloads the iframe and loses fullscreen and the visitor's permission to play with sound.
const src = ref(youtubeEmbedUrl(props.video.url))
let player = null
let ready = false
let shown = props.video.url // the clip now in the player
let started = false // the shown clip has played, so its ENDED is real (YouTube repeats the old ENDED after loadVideoById)
let pending = null // the latest request made before the player was ready

function request(url, play) {
  shown = url
  started = false
  if (!ready) {
    pending = { url, play }
    if (!player) src.value = youtubeEmbedUrl(url) // no API: the plain iframe still switches clips
    return
  }
  if (play) player.loadVideoById(clipOf(url))
  else player.cueVideoById(clipOf(url))
}

// The arguments YT.Player takes to load or cue the clip at `url`.
function clipOf(url) {
  const { start, end } = videoSegment(url)
  return { videoId: youtubeId(url), startSeconds: start ?? 0, ...(end !== null && { endSeconds: end }) }
}

watch(() => props.video.url, (url) => url !== shown && request(url, false))
defineExpose({ play: (url) => request(url, true) })

function onReady({ target }) {
  ready = true
  emit('ready', target)
  if (!pending) return
  const { url, play } = pending
  pending = null
  request(url, play)
}

// Player states: 0 = ended, 1 = playing.
function onStateChange({ data, target }) {
  if (data === 1) {
    if (playingPlayer && playingPlayer !== target) playingPlayer.pauseVideo?.()
    playingPlayer = target
    started = true
    emit('playing')
  } else if (data === 0 && started) {
    emit('ended')
    if (!started) return // the parent started another clip
    started = false
    const { start, end } = videoSegment(shown)
    // YouTube's replay would restart the whole video; re-cue so the next play is the same clip.
    if (start !== null || end !== null) target.cueVideoById(clipOf(shown))
  }
}

// Progressive enhancement: if the API fails to load, the plain iframe still plays.
onMounted(async () => {
  if (!frame.value) return
  try {
    await loadYouTubeApi()
  } catch {
    return
  }
  if (!frame.value) return
  player = new window.YT.Player(frame.value, { events: { onStateChange, onReady } })
})

onBeforeUnmount(() => {
  if (playingPlayer === player) playingPlayer = null
  player?.destroy?.()
})
</script>

<template>
  <article class="space-y-2">
    <iframe
      ref="frame"
      v-if="youtubeEmbedUrl(video.url)"
      :src="src"
      :title="video.title"
      loading="lazy"
      allow="autoplay"
      allowfullscreen
      class="aspect-video w-full rounded-2xl border-0 bg-black"
    ></iframe>
    <a v-else :href="video.url" target="_blank" rel="noopener" class="card flex items-center justify-between gap-2 hover:underline">{{ video.title }}<AppIcon name="external" /></a>
    <div v-if="youtubeEmbedUrl(video.url)" class="flex items-baseline justify-between gap-2">
      <component :is="'h' + level" v-if="showTitle" class="min-w-0 break-words font-bold">{{ video.title }}</component>
      <a
        :href="youtubeWatchUrl(video.url)"
        target="_blank"
        rel="noopener"
        class="section-link shrink-0"
        :aria-label="`צפייה ביוטיוב: ${video.title} (נפתח בלשונית חדשה)`"
      >יוטיוב<AppIcon name="external" /></a>
    </div>
    <p v-if="youtubeEmbedUrl(video.url) && (segment.start !== null || segment.end !== null)" class="text-sm text-muted">
      <template v-if="segment.start !== null && segment.end !== null">קטע: <span dir="ltr">{{ formatTimestamp(segment.start) }}–{{ formatTimestamp(segment.end) }}</span></template>
      <template v-else-if="segment.start !== null">מ-<span dir="ltr">{{ formatTimestamp(segment.start) }}</span></template>
      <template v-else>עד <span dir="ltr">{{ formatTimestamp(segment.end) }}</span></template>
    </p>
    <p v-if="video.text" class="line-clamp-3 max-w-prose whitespace-pre-line text-sm text-muted">{{ video.text }}</p>
  </article>
</template>
