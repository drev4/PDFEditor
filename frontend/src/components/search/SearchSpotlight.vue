<template>
  <!-- Docked to the corner of the canvas, so the page being searched stays in
       view and usable. -->
  <div
    v-if="isVisible"
    class="spotlight-overlay absolute right-3 top-3 z-20 w-[320px] max-w-[calc(100%-24px)] rounded-card border border-line bg-surface shadow-menu"
    role="search"
  >
    <div class="flex items-center gap-2 h-11 pl-3 pr-2">
      <i class="pi pi-search text-[13px] text-faint" />
      <input
        ref="searchInput"
        v-model="searchQuery"
        type="text"
        class="spotlight-input flex-1 min-w-0 bg-transparent text-body outline-hidden placeholder:text-faint"
        placeholder="Search the document"
        aria-label="Search the document"
        @keydown.escape="close"
        @keydown.enter="performSearch"
      />
      <button
        v-if="searchQuery"
        type="button"
        class="clear-button h-7 px-2 rounded-input text-mono text-muted hover:bg-surface-sunken"
        @click="clearSearch"
      >
        Clear
      </button>
      <button
        type="button"
        class="flex items-center justify-center w-7 h-7 rounded-input text-faint hover:text-ink hover:bg-surface-sunken"
        aria-label="Close search"
        @click="close"
      >
        <i class="pi pi-times text-[12px]" />
      </button>
    </div>

    <div v-if="searchMatches.length > 0" class="search-results flex items-center justify-between h-10 pl-3 pr-2 border-t border-line">
      <span class="num text-mono text-muted">{{ currentMatchIndex + 1 }} of {{ searchMatches.length }}</span>
      <div class="flex gap-1">
        <button
          type="button"
          class="nav-button flex items-center justify-center w-7 h-7 rounded-input text-muted hover:text-ink hover:bg-surface-sunken"
          aria-label="Previous match"
          @click="previousMatch"
        >
          <i class="pi pi-chevron-up text-[11px]" />
        </button>
        <button
          type="button"
          class="nav-button flex items-center justify-center w-7 h-7 rounded-input text-muted hover:text-ink hover:bg-surface-sunken"
          aria-label="Next match"
          @click="nextMatch"
        >
          <i class="pi pi-chevron-down text-[11px]" />
        </button>
      </div>
    </div>

    <p v-else-if="hasSearched" class="no-results px-3 py-2.5 border-t border-line text-mono text-muted">
      No matches
    </p>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import { useSearchStore } from '@/stores/search.store'
import { storeToRefs } from 'pinia'

const props = defineProps<{
  isVisible: boolean
}>()

const emit = defineEmits<{
  'close': []
  'search': []
}>()

const searchStore = useSearchStore()
const { searchMatches, currentMatchIndex } = storeToRefs(searchStore)

const searchInput = ref<HTMLInputElement | null>(null)
const searchQuery = ref('')
const hasSearched = ref(false)

// Watch for visibility changes to focus input
watch(() => props.isVisible, async (visible) => {
  if (visible) {
    await nextTick()
    searchInput.value?.focus()
    searchQuery.value = searchStore.searchQuery
  } else {
    hasSearched.value = false
  }
})

const performSearch = () => {
  if (!searchQuery.value.trim()) return

  hasSearched.value = true
  searchStore.setSearchQuery(searchQuery.value)
  searchStore.setIsSearching(true)
  emit('search')
}

const clearSearch = () => {
  searchQuery.value = ''
  hasSearched.value = false
  searchStore.clearSearch()
  searchInput.value?.focus()
}

const close = () => {
  // Closing takes the highlights with it: with the box gone there would be
  // nothing left on screen to clear them.
  searchStore.clearSearch()
  emit('close')
}

const nextMatch = () => {
  searchStore.nextSearchMatch()
}

const previousMatch = () => {
  searchStore.previousSearchMatch()
}
</script>
