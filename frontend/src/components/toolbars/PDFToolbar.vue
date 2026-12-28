<template>
  <!-- One bar above the page, shared with the public form. The editor puts its
       tools in the `tools` slot; a respondent gets only what is needed to read. -->
  <div class="viewer-toolbar flex flex-wrap items-center gap-x-3 gap-y-1.5 min-h-[44px] px-3 sm:px-4 py-1.5 bg-surface border-b border-line">
    <slot name="tools" />

    <div class="flex-grow hidden sm:block" />

    <div class="flex items-center gap-2 mx-auto sm:mx-0">
      <div class="viewer-group">
        <Button
          icon="pi pi-chevron-left"
          class="viewer-button"
          aria-label="Previous page"
          v-tooltip.bottom="'Previous page'"
          text
          severity="secondary"
          :disabled="currentPage <= 1"
          @click="$emit('previous-page')"
        />
        <span class="num px-1 text-mono whitespace-nowrap">{{ currentPage }} / {{ numPages }}</span>
        <Button
          icon="pi pi-chevron-right"
          class="viewer-button"
          aria-label="Next page"
          v-tooltip.bottom="'Next page'"
          text
          severity="secondary"
          :disabled="currentPage >= numPages"
          @click="$emit('next-page')"
        />
      </div>

      <div class="viewer-group">
        <Button
          icon="pi pi-minus"
          class="viewer-button"
          aria-label="Zoom out"
          v-tooltip.bottom="'Zoom out'"
          text
          severity="secondary"
          @click="$emit('zoom-out')"
        />
        <span class="num px-1 min-w-[38px] text-center text-mono">{{ Math.round(scale * 100) }}%</span>
        <Button
          icon="pi pi-plus"
          class="viewer-button"
          aria-label="Zoom in"
          v-tooltip.bottom="'Zoom in'"
          text
          severity="secondary"
          @click="$emit('zoom-in')"
        />
      </div>

      <div class="viewer-group">
        <Button
          icon="pi pi-refresh"
          class="viewer-button"
          aria-label="Rotate 90°"
          v-tooltip.bottom="'Rotate 90°'"
          text
          severity="secondary"
          @click="$emit('rotate')"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import Button from 'primevue/button'

defineProps<{
  currentPage: number
  numPages: number
  scale: number
}>()

defineEmits<{
  'previous-page': []
  'next-page': []
  'zoom-in': []
  'zoom-out': []
  'rotate': []
}>()
</script>

<style scoped>
.viewer-toolbar {
  position: relative;
  z-index: 20;
}

.viewer-group {
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 3px;
  border: 1px solid theme('colors.line.DEFAULT');
  border-radius: 7px;
}

.viewer-group :deep(.viewer-button) {
  width: 24px;
  height: 24px;
  padding: 0;
}

.viewer-group :deep(.viewer-button .p-button-icon) {
  font-size: 11px;
}
</style>
