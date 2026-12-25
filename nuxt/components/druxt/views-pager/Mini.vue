<template>
  <nav v-if="previous || next" aria-label="Pages" class="flex justify-between gap-4 text-14px font-600">
    <NuxtLink v-if="previous" :to="previous.to" class="text-accent" @click.native="$emit('input', previous.page)">&larr; Previous page</NuxtLink>
    <NuxtLink v-if="next" :to="next.to" class="text-accent ml-auto" @click.native="$emit('input', next.page)">Next page &rarr;</NuxtLink>
  </nav>
</template>

<script>
import { DruxtViewsPagerMixin } from 'druxt-views'

// Any View's mini pager. Its own labels are bare arrows, which say nothing to
// a screen reader and little to anyone else.
export default {
  name: 'DruxtViewsPagerMini',

  mixins: [DruxtViewsPagerMixin],

  computed: {
    previous: ({ target }) => target('prev'),
    next: ({ target }) => target('next'),
  },

  methods: {
    /** The page a link in the View's answer leads to, or null without one. */
    target(rel) {
      const link = ((this.resource || {}).links || {})[rel]
      if (!link) return null
      const page = Number(new URLSearchParams(link.href.split('?')[1]).get('page')) || 0
      return { page, to: { query: { ...this.$route.query, page } } }
    },
  },
}
</script>
