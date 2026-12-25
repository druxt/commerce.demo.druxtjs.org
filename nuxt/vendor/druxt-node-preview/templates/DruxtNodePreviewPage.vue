<template>
  <div
    class="druxt-node-preview"
    :data-view-mode="viewMode"
    :data-entity-type="entity && entity.type"
    :data-entity-uuid="entity && entity.id"
  >
    <div
      v-if="error"
      class="druxt-node-preview-error"
    >
      <h1>Preview unavailable</h1>
      <p>{{ error }}</p>
    </div>

    <DruxtNodePreview
      v-else-if="document"
      :key="entity.id"
      :document="document"
      :mode="viewMode"
    />

    <p v-else>
      Loading preview…
    </p>
  </div>
</template>

<script>
import DruxtNodePreview from './druxt-node-preview.vue'

/**
 * Renders a Drupal node preview.
 *
 * This page only works in the browser. The preview endpoint arrives in the
 * URL fragment, which never reaches the server, and the fetch uses the
 * editor's Drupal session cookie. A server render shows "Loading preview…".
 */
export default {
  name: 'DruxtNodePreviewPage',

  components: { DruxtNodePreview },

  /**
   * The layout named by `?layout=`, when the `layouts` option lists it.
   *
   * @param {object} context - The Nuxt context.
   *
   * @returns {string|undefined} The layout, or undefined for the default.
   */
  layout: ({ $druxtNodePreview, route }) => $druxtNodePreview.layout(route.query.layout),

  data: () => ({
    document: null,
    entity: null,
    error: null,
  }),

  computed: {
    viewMode() {
      return this.$route.query.vm || 'full'
    },
  },

  watch: {
    // Another endpoint in the same tab. Nuxt keeps this page for it.
    '$route.hash'() {
      return this.load()
    },
  },

  mounted() {
    return this.load()
  },

  methods: {
    /**
     * Shows the preview the URL fragment names.
     */
    async load() {
      // The one shown before goes first, so nothing reads what it seeded.
      this.document = null
      this.entity = null
      this.error = null
      const here = this.$druxtNodePreview.visit()
      try {
        const endpoint = this.$druxtNodePreview.endpoint()
        if (!endpoint) {
          this.error = 'No preview endpoint was provided in the URL fragment.'
          return
        }
        const document = await this.$druxtNodePreview.fetch(endpoint)
        // Seeded now, the unsaved data would show on the page the editor went to.
        if (!here()) return
        this.entity = this.$druxtNodePreview.seed(document)
        this.document = document
      }
      catch (error) {
        if (here()) this.error = error.message
      }
    },
  },
}
</script>
