<script setup>
import { computed, ref, shallowRef, watchEffect } from 'vue'
import { nearestClip, videoHighlights } from '../lib/clips'
import { formatTimestamp } from '../lib/youtube'
import AppIcon from './AppIcon.vue'
import VideoCard from './VideoCard.vue'

// A full-game video with a scrub bar under it: one marker per highlight cut from this video (#738).
// Without highlights, a known duration or the YouTube API it is just the video.
const props = defineProps({ url: { type: String, required: true }, title: { type: String, required: true }, showTitle: { type: Boolean, default: true }, highlights: { type: Array, default: () => [] } })

const POLL_MS = 250
const HOLD_MS = 1000 // getCurrentTime is stale right after a seek
const SNAP_PX = 12
const DRAG_PX = 8
const RESTART_SECONDS = 3 // "previous" later than this into a highlight restarts it

const player = shallowRef(null) // the YT object: keep it out of Vue's proxies
const now = ref(0)
const duration = ref(0)
const pointedId = ref(null) // the hovered or focused marker; an id, so a removed highlight leaves no stale label
let press = null // { x, dragging } while a pointer is down on the bar
let holdUntil = 0 // ignore player readings until this time

const clips = computed(() => videoHighlights(props.highlights, props.url))
const markers = computed(() => clips.value.filter((c) => c.start < duration.value))
const nextMarker = computed(() => markers.value.find((c) => c.start > now.value))
const previousMarker = computed(() => markers.value.findLast((c) => c.start < now.value - RESTART_SECONDS))
const label = computed(() => markers.value.find((c) => c.id === pointedId.value) ?? markers.value.findLast((c) => c.start <= now.value && now.value <= (c.end ?? c.start + 10)))
const percent = (seconds) => `${(seconds / duration.value) * 100}%`
const time = (seconds) => formatTimestamp(Math.floor(seconds))

// Keep polling while paused too: a seek with YouTube's own controls must move the thumb. Vue stops this effect before VideoCard destroys the player.
watchEffect((onCleanup) => {
  const p = player.value
  if (!p || !clips.value.length) return
  const read = () => {
    if (Date.now() < holdUntil) return
    duration.value = p.getDuration() || 0
    now.value = p.getCurrentTime() || 0
  }
  read()
  const timer = setInterval(read, POLL_MS)
  onCleanup(() => clearInterval(timer))
})

function seek(seconds, play) {
  now.value = seconds
  holdUntil = Date.now() + HOLD_MS
  player.value.seekTo(seconds, true)
  if (play) player.value.playVideo()
}
const goTo = (clip) => clip && seek(clip.start, true) // aria-disabled buttons stay focusable, so a missing target is a no-op

function timeAt(event) {
  const box = event.currentTarget.getBoundingClientRect()
  return { seconds: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * duration.value, snap: (SNAP_PX / box.width) * duration.value }
}
function onDown(event) {
  if (event.isPrimary === false) return onCancel() // a second finger: a pinch, not a seek
  if (event.button > 0) return
  press = { x: event.clientX, dragging: false }
  event.currentTarget.setPointerCapture?.(event.pointerId)
}
function onMove(event) {
  if (press && event.buttons === 0) onCancel() // the pointerup was lost (released outside the window)
  const { seconds, snap } = timeAt(event)
  if (!press) {
    pointedId.value = nearestClip(markers.value, seconds, snap)?.id ?? null
    return
  }
  if (!press.dragging && Math.abs(event.clientX - press.x) > DRAG_PX) {
    press.dragging = true
    pointedId.value = null
    holdUntil = Infinity
  }
  if (press.dragging) now.value = seconds
}
function onUp(event) {
  if (!press) return
  const { seconds, snap } = timeAt(event)
  const tapped = !press.dragging && nearestClip(markers.value, seconds, snap)
  press = null
  if (tapped) goTo(tapped)
  else seek(seconds, false) // a drag lands exactly where it was released, a far tap where it was tapped
}
function onCancel() {
  press = null
  holdUntil = 0
}
</script>

<template>
  <div class="space-y-2">
    <VideoCard :video="{ url, title }" :level="3" :show-title="showTitle" @ready="player = $event" />
    <div v-if="markers.length" dir="ltr" class="space-y-1">
      <div
        data-test="bar"
        class="relative h-11 cursor-pointer touch-pan-y select-none"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onCancel"
        @pointerleave="pointedId = null"
      >
        <input
          type="range"
          min="0"
          :max="duration"
          step="5"
          :value="Math.floor(now)"
          class="peer sr-only"
          :aria-label="`ציר הזמן – ${title}`"
          :aria-valuetext="`${time(now)} מתוך ${time(duration)}`"
          @input="seek(Number($event.target.value), false)"
        />
        <div class="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-line"></div>
        <!-- ponytail: `left` is physical on purpose, the bar is LTR like the chart (#625); a marker is a button only so it can take focus. -->
        <button
          v-for="clip in markers"
          :key="clip.id"
          type="button"
          data-test="marker"
          class="pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-sm bg-ink"
          :class="label?.id === clip.id ? 'h-7' : 'h-5'"
          :style="{ left: percent(clip.start), width: percent((clip.end ?? clip.start) - clip.start), minWidth: '4px' }"
          :aria-label="`היילייט בזמן ${time(clip.start)}${clip.note ? `: ${clip.note}` : ''}`"
          @click="goTo(clip)"
          @focus="pointedId = clip.id"
          @blur="pointedId = null"
        ></button>
        <div
          data-test="thumb"
          class="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-4 border-ink bg-raised peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2"
          :style="{ left: percent(now) }"
        ></div>
      </div>
      <p data-test="readout" class="flex h-6 items-center gap-2 text-sm">
        <span class="shrink-0 tabular-nums text-muted">{{ time(now) }} / {{ time(duration) }}</span>
        <span dir="rtl" class="min-w-0 truncate" :class="label ? 'text-ink' : 'text-muted'">{{ label ? `היילייט ${time(label.start)}${label.note ? ` · ${label.note}` : ''}` : 'הסימונים על הסרגל: היילייטס' }}</span>
      </p>
      <div class="grid grid-cols-2 gap-2 sm:flex">
        <button type="button" data-test="prev" class="btn-secondary aria-disabled:cursor-not-allowed aria-disabled:opacity-50" :aria-disabled="!previousMarker" @click="goTo(previousMarker)">
          <AppIcon name="chevron" class="size-5 rotate-90" />היילייט קודם
        </button>
        <button type="button" data-test="next" class="btn-secondary aria-disabled:cursor-not-allowed aria-disabled:opacity-50" :aria-disabled="!nextMarker" @click="goTo(nextMarker)">
          היילייט הבא<AppIcon name="chevron" class="size-5 -rotate-90" />
        </button>
      </div>
    </div>
  </div>
</template>
