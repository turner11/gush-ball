<script setup>
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import { clipLabel, clipUrl } from '../lib/clips'
import { formatTimestamp, youtubeId } from '../lib/youtube'
import AppIcon from './AppIcon.vue'
import ShareClipButton from './ShareClipButton.vue'
import VideoCard from './VideoCard.vue'

// One player plus a list of highlights; when a clip ends the next YouTube clip loads into the same player.
// groups: [{ section, clips }] as groupBySection / groupByGame return them (the displayed order is the play order).
// The `note` slot ({ clip, number, hold }) replaces the note under the player; call hold(true) while it is being edited
// to keep the advance from replacing it, and hold(false) when done. A clip that cannot play gets the slot in its own row.
// linkedId: a clip a shared link points to; it starts selected and cued (nothing plays), and its row or player is the reveal target.
// list: 'highlight' | 'briefing' (#746). A briefing never moves on to the next clip, and its ids and wording say "קטע".
const props = defineProps({ groups: { type: Array, required: true }, players: { type: Array, default: () => [] }, linkedId: { type: Number, default: null }, list: { type: String, default: 'highlight' } })
const noun = computed(() => (props.list === 'briefing' ? 'קטע' : 'היילייט'))

const rows = computed(() => {
  let number = 0
  return props.groups.map((group) => ({
    section: group.section,
    items: group.clips.map((clip) => {
      number += 1
      return { clip, number, url: clipUrl(clip), playable: !!youtubeId(clip.source_url), label: clipLabel(clip, number, props.players, noun.value) }
    }),
  }))
})
const all = computed(() => rows.value.flatMap((group) => group.items))
const playable = computed(() => all.value.filter((item) => item.playable))
const showList = computed(() => all.value.length > 1 || !playable.value.length)

const selectedId = ref(null)
const current = computed(() => playable.value.find((item) => item.clip.id === selectedId.value) ?? playable.value[0])

// The selected clip left the list: select the one now at its place (or the last).
watch(playable, (now, before) => {
  if (selectedId.value === null || now.some((item) => item.clip.id === selectedId.value)) return
  const index = before.findIndex((item) => item.clip.id === selectedId.value)
  selectedId.value = now[Math.min(index, now.length - 1)]?.clip.id ?? null
})

const card = useTemplateRef('card')
const noteEl = useTemplateRef('noteEl')
const listEl = useTemplateRef('listEl')
const held = ref(false) // a note editor is open: a finished clip waits instead of advancing
const waiting = ref(false) // a clip ended while held

function select(item, play) {
  selectedId.value = item.clip.id
  waiting.value = false
  if (play) card.value?.play(item.url)
}

// fromHold: the advance was waiting on a closing note editor, whose focused button is already gone (focus is on <body>).
async function advance(fromHold = false) {
  const active = document.activeElement
  const target = playable.value[playable.value.indexOf(current.value) + 1]
  const next = target ?? playable.value[0]
  const focusRow = next !== current.value && (noteEl.value?.contains(active) || (fromHold && active === document.body)) // the note is about to be replaced
  if (target) select(target, true)
  else select(next, false) // after the last clip the first is cued
  if (!focusRow) return
  await nextTick()
  listEl.value?.querySelector('[aria-current]')?.focus({ preventScroll: true })
}

function onEnded() {
  if (props.list === 'briefing') return // #746: a briefing is studied clip by clip, so it never moves on
  if (held.value) waiting.value = true
  else advance()
}
const hold = (value) => (held.value = value)
const noHold = () => {}
watch(held, (value) => {
  if (!value && waiting.value) {
    waiting.value = false
    advance(true)
  }
})

watch(() => props.linkedId, (id) => {
  const item = playable.value.find((i) => i.clip.id === id)
  if (item) select(item, false)
}, { immediate: true })

// Keep the current row inside the list's own scroll (not scrollIntoView, which would also move the page).
watch(() => current.value?.clip.id, async () => {
  await nextTick()
  const list = listEl.value
  const row = list?.querySelector('[aria-current]')
  if (!row) return
  if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
  else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
}, { immediate: true })

const revealClass = 'scroll-mt-24 outline-none'
const rowClass = 'flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-start transition-colors hover:bg-sunken'
</script>

<template>
  <div class="@container">
    <div class="grid gap-4" :class="showList && current && '@3xl:grid-cols-[2fr_1fr]'">
      <div :id="current && `${list}-${current.clip.id}`" tabindex="-1" class="min-w-0 space-y-3" :class="revealClass">
        <template v-if="current">
          <h3 v-if="!showList && rows[0].section" class="font-bold">{{ rows[0].section }}</h3>
          <VideoCard ref="card" :video="{ url: current.url, title: current.label }" :show-title="false" @ended="onEnded" @playing="waiting = false" />
          <div class="flex flex-wrap items-end gap-2">
            <div ref="noteEl" class="min-w-0 grow">
              <slot name="note" :clip="current.clip" :number="current.number" :hold="hold">
                <p v-if="current.clip.note" class="max-w-prose whitespace-pre-line">{{ current.clip.note }}</p>
              </slot>
            </div>
            <ShareClipButton :clip-id="current.clip.id" :label="`שיתוף ${noun} ${current.number}`" />
          </div>
        </template>
      </div>
      <div v-if="showList" ref="listEl" class="relative max-h-96 space-y-3 overflow-y-auto p-1">
        <section v-for="(group, i) in rows" :key="i" class="space-y-1">
          <h3 v-if="group.section" class="px-3 text-sm font-bold text-muted">{{ group.section }}</h3>
          <ul>
            <li
              v-for="item in group.items"
              :key="item.clip.id"
              :id="item.playable ? undefined : `${list}-${item.clip.id}`"
              :tabindex="item.playable ? undefined : -1"
              :class="!item.playable && [revealClass, item.clip.id === linkedId && 'rounded-xl ring-2 ring-inset ring-ink']"
            >
              <button
                v-if="item.playable"
                type="button"
                :class="[rowClass, item === current && 'bg-sunken font-bold']"
                :aria-current="item === current ? 'true' : undefined"
                @click="select(item, true)"
              >
                <AppIcon v-if="item === current" name="play" class="shrink-0" />
                <span class="min-w-0 flex-1 line-clamp-2 break-words">{{ item.label }}</span>
                <span v-if="item.clip.start !== null" dir="ltr" class="shrink-0 tabular-nums text-muted">{{ formatTimestamp(item.clip.start) }}</span>
              </button>
              <a
                v-else-if="item.clip.source_url"
                :href="item.clip.source_url"
                target="_blank"
                rel="noopener"
                :class="rowClass"
                :aria-label="`${item.label} (נפתח בלשונית חדשה)`"
              >
                <span class="min-w-0 flex-1 line-clamp-2 break-words">{{ item.label }}</span>
                <span v-if="item.clip.start !== null" dir="ltr" class="shrink-0 tabular-nums text-muted">{{ formatTimestamp(item.clip.start) }}</span>
                <AppIcon name="external" class="shrink-0" />
              </a>
              <p v-else :class="[rowClass, 'hover:bg-transparent']"><span class="min-w-0 flex-1 whitespace-pre-line break-words">{{ item.label }}</span></p>
              <div v-if="!item.playable" class="flex flex-wrap items-end gap-2 px-3 pb-2">
                <div v-if="$slots.note" class="min-w-0 grow">
                  <slot name="note" :clip="item.clip" :number="item.number" :hold="noHold" />
                </div>
                <ShareClipButton :clip-id="item.clip.id" :label="`שיתוף ${noun} ${item.number}`" />
              </div>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>
