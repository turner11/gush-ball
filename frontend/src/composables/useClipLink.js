import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { useAuth } from './useAuth'

const RELEASE_EVENTS = ['pointerdown', 'wheel', 'keydown']

// Resolves the page's ?clip=<id> against what this viewer sees and reveals it once per link.
// page: a getter returning { highlights, briefing } as this viewer sees them, or null while the page is not ready.
// Returns { target: { list: 'highlight' | 'briefing', id } | null, missing }. A highlight wins over a briefing copy of the same clip.
export function useClipLink(page) {
  const route = useRoute()
  const { checked } = useAuth()
  const asked = computed(() => !!route.query.clip)

  const found = computed(() => {
    const clips = page()
    if (!clips || !asked.value) return null
    const id = Number(route.query.clip) // NaN matches nothing
    if (clips.highlights.some((clip) => clip.id === id)) return { list: 'highlight', id }
    if (clips.briefing.some((clip) => clip.id === id)) return { list: 'briefing', id }
    return null
  })
  // Not tied to `target`: the anonymous preview shows an admin what a guest sees.
  const missing = computed(() => asked.value && !!page() && checked.value && !found.value)

  let stopHold = () => {} // ends the hold below
  // Set once per link, so an edit, a refetch or a preview change never moves the page again.
  const target = ref(null)
  let link = null
  watch([() => route.params.id, () => route.query.clip, found], ([id, clip, now]) => {
    if (link !== `${id}|${clip}`) {
      link = `${id}|${clip}`
      target.value = null
      stopHold()
    }
    if (!now || target.value) return
    target.value = now
    reveal(now)
  }, { immediate: true })

  async function reveal({ list, id }) {
    await nextTick()
    // Coming back: the visitor's own position wins. The top is no position: a reload there (say, after signing in) still reveals.
    if (route.meta.savedScroll?.top) return window.scrollTo(route.meta.savedScroll)
    const el = document.getElementById(`${list}-${id}`)
    if (!el) return
    const card = el.closest('details')
    if (card) card.open = true
    el.scrollIntoView({ block: 'start' })
    el.focus({ preventScroll: true })
    hold(el)
  }

  // Browsers without scroll anchoring (iOS before 27) lose the position when content above (the averages) grows after the reveal.
  // ponytail: delete when iOS 26 no longer matters.
  function hold(el) {
    stopHold()
    if (window.CSS?.supports?.('overflow-anchor', 'auto') || !window.ResizeObserver) return
    const observer = new ResizeObserver(() => el.scrollIntoView({ block: 'start' }))
    observer.observe(document.body)
    const timer = setTimeout(release, 3000)
    function release() {
      observer.disconnect()
      clearTimeout(timer)
      for (const event of RELEASE_EVENTS) window.removeEventListener(event, release)
      stopHold = () => {}
    }
    for (const event of RELEASE_EVENTS) window.addEventListener(event, release, { passive: true })
    stopHold = release
  }
  onUnmounted(() => stopHold())

  return { target, missing }
}
