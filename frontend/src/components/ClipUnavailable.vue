<script setup>
import { RouterLink, useRoute } from 'vue-router'

import { viewer } from '../composables/useAuth'

// One message for a deleted, private or invalid ?clip=, so a link never reveals which. A guest may be allowed in, so offer to sign in.
const route = useRoute()
</script>

<template>
  <section class="card space-y-3" role="status" data-test="clip-unavailable">
    <p v-if="viewer">הקטע לא זמין. ייתכן שהוסר, או שאין לכם הרשאה לצפות בו.</p>
    <template v-else>
      <p>הקטע לא זמין. אם הוא מתוך תדריך, התחברו כדי לצפות.</p>
      <RouterLink :to="{ name: 'admin-login', query: { next: route.fullPath } }" class="btn-primary">כניסה / הרשמה</RouterLink>
    </template>
  </section>
</template>
