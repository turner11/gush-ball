<script setup>
import { computed, nextTick, onMounted, reactive, ref } from 'vue'

import { apiFetch } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { splitGames } from '../lib/games'
import { renderMarkdown } from '../lib/markdown'
import { isExpired } from '../lib/posts'
import { useTeamContent } from '../composables/useTeamContent'
import AppIcon from './AppIcon.vue'
import FilterCombobox from './FilterCombobox.vue'
import ImageUpload from './ImageUpload.vue'
import VideoSegmentFields from './VideoSegmentFields.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import PlayerTagsInput from './PlayerTagsInput.vue'

const props = defineProps({
  owner: { type: String, default: 'teams' }, // 'teams' | 'clubs'
  ownerId: { type: [String, Number], required: true },
  resource: { type: String, required: true },
  heading: { type: String, required: true },
  fields: { type: Array, required: true },
  reorderable: Boolean,
})

const { error, list, create, update, delete: destroy, reorder } = useTeamContent(props.resource, props.owner)

const items = ref([])
const BLANKS = { players: () => [], checkbox: () => false, game: () => null } // null reaches PATCH and clears the link
const blank = (field) => BLANKS[field.type]?.() ?? ''
const form = reactive(Object.fromEntries(props.fields.map((f) => [f.key, blank(f)])))
// ponytail: appends at end; insert at selectionStart if admins ask
const insertImage = (key, url) => {
  form[key] += `${form[key] ? '\n\n' : ''}<img src="${url}" alt="תיאור התמונה" width="30%">`
}
// ponytail: one multiple field per section
const extraUrls = ref([]) // bulk-picked files beyond the url field; saved as sibling items on submit
const loading = ref(true)
const submitting = ref(false)
const editingId = ref(null)
const pendingDeleteId = ref(null)

async function load() {
  items.value = (await list(props.ownerId)) ?? []
  loading.value = false
}

function resetForm() {
  editingId.value = null
  extraUrls.value = []
  for (const field of props.fields) form[field.key] = blank(field)
}

const multipleField = computed(() => props.fields.find((f) => f.multiple))

function onUploaded(field, url) {
  if (field.multiple && !editingId.value && form[field.key]) extraUrls.value.push(url)
  else form[field.key] = url
}

// One item per picked image with the shared payload; the unsaved urls stay in the form for a retry.
async function createMany(payload) {
  const key = multipleField.value.key
  const urls = [payload[key], ...extraUrls.value]
  const failed = []
  for (const url of urls) {
    if (!(await create(props.ownerId, { ...payload, [key]: url }))) failed.push(url)
  }
  await load()
  if (!failed.length) return resetForm()
  form[key] = failed[0]
  extraUrls.value = failed.slice(1)
  error.value = `נשמרו ${urls.length - failed.length} מתוך ${urls.length} תמונות. התמונות שלא נשמרו נשארו בטופס, נסו שוב`
}

const formEl = ref(null)

async function onEdit(item) {
  editingId.value = item.id
  extraUrls.value = []
  for (const field of props.fields) {
    form[field.key] = item[field.key] ?? blank(field)
  }
  // the form sits below the whole list: focusing its first field scrolls it into view
  await nextTick()
  formEl.value?.querySelector('.field-input')?.focus()
}

function itemLabel(item) {
  return props.fields.filter((f) => !['players', 'checkbox', 'game', 'date'].includes(f.type)).map((f) => item[f.key]).filter(Boolean).join(' — ')
}

async function onSubmit() {
  submitting.value = true
  try {
    const nullable = new Set(props.fields.filter((f) => f.nullable).map((f) => f.key))
    const payload = Object.fromEntries(
      Object.entries(form)
        .map(([key, value]) => [key, value === '' && nullable.has(key) ? null : value]) // '' clears a nullable field
        .filter(([, value]) => value !== ''),
    )
    if (editingId.value) {
      const updated = await update(props.ownerId, editingId.value, payload)
      if (updated && !error.value) {
        await load() // the server order is the truth (e.g. pinned posts move up)
        resetForm()
      }
    } else if (extraUrls.value.length) {
      await createMany(payload)
    } else {
      const created = await create(props.ownerId, payload)
      if (created && !error.value) {
        await load()
        resetForm()
      }
    }
  } finally {
    submitting.value = false
  }
}

async function move(index, delta) {
  const next = [...items.value]
  ;[next[index], next[index + delta]] = [next[index + delta], next[index]]
  items.value = next
  await reorder(props.ownerId, next.map((item) => item.id))
  if (error.value) await load() // the server order is the truth
}

function confirmDelete(itemId) {
  pendingDeleteId.value = itemId
}

async function onDeleteConfirmed() {
  const itemId = pendingDeleteId.value
  pendingDeleteId.value = null
  await destroy(props.ownerId, itemId)
  if (error.value) return
  items.value = items.value.filter((item) => item.id !== itemId)
  if (editingId.value === itemId) resetForm()
}

const games = ref([])
const gamesFailed = ref(false)
const split = computed(() => splitGames(games.value))
const gameOptions = computed(() =>
  [...split.value.upcoming, ...split.value.past].map((g, i) => ({
    value: String(g.id),
    label: `${formatDateTime(g.scheduled_at)} · ${g.opponent.name}`,
    muted: i >= split.value.upcoming.length,
  })),
)
const quickPicks = computed(() =>
  [
    { text: 'המשחק הבא', game: split.value.upcoming[0] },
    { text: 'המשחק האחרון', game: split.value.past[0] },
  ].filter((p) => p.game),
)
async function loadGames() {
  try {
    games.value = (await apiFetch(`/teams/${props.ownerId}/games`)) ?? []
  } catch {
    gamesFailed.value = true // the picker keeps only "ללא משחק"
  }
}
onMounted(() => Promise.all([props.fields.some((f) => f.type === 'game') && loadGames(), load()]))
</script>

<template>
  <section class="card space-y-3">
    <div v-if="heading" class="section-header">
      <h2 class="section-title">{{ heading }}</h2>
    </div>

    <div v-if="loading" class="space-y-2" aria-hidden="true">
      <div class="skeleton h-11" />
      <div class="skeleton h-11" />
    </div>
    <ul v-else-if="items.length" class="divide-y divide-line">
      <li
        v-for="(item, index) in items"
        :key="item.id"
        class="flex items-center justify-between gap-2 py-2"
      >
        <span class="flex min-w-0 items-center gap-2">
          <template v-for="f in fields" :key="f.key">
            <img v-if="f.preview && item[f.key]" :src="item[f.key]" alt="" loading="lazy" class="size-16 shrink-0 rounded-xl object-cover" />
          </template>
          <span class="min-w-0 truncate">{{ itemLabel(item) }}</span>
          <template v-for="f in fields" :key="f.key">
            <span v-if="f.type === 'checkbox' && item[f.key]" class="badge badge-muted shrink-0">{{ f.label }}</span>
            <template v-else-if="f.type === 'date' && item[f.key]">
              <span v-if="isExpired({ expires_on: item[f.key] })" class="badge badge-loss shrink-0">פג תוקף</span>
              <span v-else class="badge badge-muted shrink-0">עד {{ item[f.key].split('-').reverse().join('.') }}</span>
            </template>
          </template>
        </span>
        <span class="inline-flex shrink-0 gap-1">
          <template v-if="reorderable">
            <button type="button" class="btn-ghost" aria-label="הזזה למעלה" :disabled="index === 0 || items[index - 1].pinned !== item.pinned" @click="move(index, -1)">
              <AppIcon name="chevron" class="rotate-180" />
            </button>
            <button type="button" class="btn-ghost" aria-label="הזזה למטה" :disabled="index === items.length - 1 || items[index + 1].pinned !== item.pinned" @click="move(index, 1)">
              <AppIcon name="chevron" />
            </button>
          </template>
          <button
            type="button"
            class="btn-ghost"
            :aria-label="'עריכה: ' + itemLabel(item)"
            @click="onEdit(item)"
          >
            עריכה
          </button>
          <button
            type="button"
            class="btn-danger-ghost"
            :aria-label="'מחיקה: ' + itemLabel(item)"
            @click="confirmDelete(item.id)"
          >
            מחיקה
          </button>
        </span>
      </li>
    </ul>
    <p v-else class="empty-state">אין פריטים עדיין.</p>

    <ConfirmDialog
      confirm-label="מחיקה"
      :open="pendingDeleteId !== null"
      message="למחוק פריט זה?"
      @update:open="(value) => !value && (pendingDeleteId = null)"
      @confirm="onDeleteConfirmed"
    />

    <form ref="formEl" class="space-y-2" @submit.prevent="onSubmit">
      <p v-if="editingId" class="text-sm text-muted">עורך: {{ fields.filter((f) => !['players', 'game'].includes(f.type)).map((f) => form[f.key]).filter(Boolean)[0] }}</p>
      <div v-for="field in fields" :key="field.key">
        <PlayerTagsInput v-if="field.type === 'players'" v-model="form[field.key]" :team-id="ownerId" />
        <label v-else-if="field.type === 'checkbox'" class="flex min-h-11 items-center gap-2">
          <input v-model="form[field.key]" type="checkbox" class="size-5" />
          <span class="field-label">{{ field.label }}</span>
        </label>
        <template v-else-if="field.type === 'game'">
          <FilterCombobox
            :id="`${resource}-${field.key}`"
            :label="field.label"
            all-label="ללא משחק"
            :options="gameOptions"
            :describedby="gamesFailed ? `${resource}-${field.key}-error` : undefined"
            :model-value="form[field.key] == null ? '' : String(form[field.key])"
            @update:model-value="(v) => (form[field.key] = v ? Number(v) : null)"
          />
          <div v-if="quickPicks.length" role="group" aria-label="בחירה מהירה" class="mt-2 flex flex-wrap gap-2">
            <button
              v-for="p in quickPicks"
              :key="p.text"
              type="button"
              class="btn-secondary flex-1 sm:flex-none"
              :aria-pressed="form[field.key] === p.game.id"
              :class="form[field.key] === p.game.id && 'ring-2 ring-team'"
              @click="form[field.key] = form[field.key] === p.game.id ? null : p.game.id"
            >
              {{ p.text }} · נגד {{ p.game.opponent.name }}
            </button>
          </div>
          <p v-if="gamesFailed" :id="`${resource}-${field.key}-error`" class="mt-1 text-sm text-muted">טעינת המשחקים נכשלה</p>
        </template>
        <template v-else>
        <label :for="`${resource}-${field.key}`" class="field-label">
          {{ field.label }}
        </label>
        <textarea
          v-if="field.type === 'textarea'"
          :id="`${resource}-${field.key}`"
          v-model="form[field.key]"
          :required="field.required"
          :maxlength="field.maxlength"
          :aria-describedby="field.markdown ? `${resource}-${field.key}-hint` : undefined"
          class="field-input"
        />
        <template v-if="field.type === 'textarea' && field.markdown">
          <p :id="`${resource}-${field.key}-hint`" class="mt-1 text-sm text-muted">ניתן לעצב ב-Markdown: **מודגש**, *נטוי*, - רשימה, [קישור](https://…), תמונה: &lt;img src="…" alt="…" width="30%"&gt; (שנו את width לשינוי הגודל)</p>
          <ImageUpload multiple label="הוספת תמונות לתוכן" @uploaded="(url) => insertImage(field.key, url)" />
          <details v-if="form[field.key]">
            <summary class="flex min-h-11 cursor-pointer items-center font-bold">תצוגה מקדימה</summary>
            <div class="post-body rounded-xl border border-line p-3 text-muted" v-html="renderMarkdown(form[field.key])" />
          </details>
        </template>
        <input
          v-else
          :id="`${resource}-${field.key}`"
          v-model="form[field.key]"
          :type="field.type"
          :required="field.required"
          class="field-input"
        />
        <VideoSegmentFields v-if="field.segment" v-model="form[field.key]" :id="`${resource}-${field.key}-segment`" />
        <ImageUpload v-if="field.upload" :multiple="field.multiple && !editingId" :label="field.multiple ? `העלאת ${field.label}` : field.label" :accept="field.accept" @uploaded="(url) => onUploaded(field, url)" />
        <!-- big enough to tell who is in the photo while tagging below -->
        <img v-if="field.preview && form[field.key]" :src="form[field.key]" alt="תצוגה מקדימה" class="mt-2 max-h-72 w-full rounded-xl bg-raised object-contain" />
                <div v-if="field.multiple && extraUrls.length" class="mt-2 space-y-2">
          <p class="text-sm text-muted">יתווספו עוד {{ extraUrls.length }} תמונות עם אותה כותרת{{ fields.some((f) => f.key === 'player_ids') ? ' ותיוגים' : '' }}</p>
          <div class="flex flex-wrap gap-2">
            <div v-for="(url, i) in extraUrls" :key="url" class="flex flex-col items-start gap-1">
              <img :src="url" alt="" class="size-16 rounded-xl object-cover" />
              <button type="button" class="btn-danger-ghost" :aria-label="`הסרת תמונה נוספת ${i + 1}`" @click="extraUrls.splice(i, 1)">הסרה</button>
            </div>
          </div>
        </div>
</template>
      </div>

      <p v-if="error" class="error-text" role="alert">{{ error }}</p>

      <div class="flex gap-2">
        <button type="submit" :disabled="submitting" class="btn-primary">
          {{ editingId ? 'עדכון' : extraUrls.length ? `הוספת ${extraUrls.length + 1} תמונות` : 'הוספה' }}
        </button>
        <button v-if="editingId" type="button" class="btn-secondary" @click="resetForm">
          ביטול
        </button>
      </div>
    </form>
  </section>
</template>
