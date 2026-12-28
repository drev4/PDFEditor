<template>
  <div class="placement-bar" data-testid="image-controls">
    <Button
      :label="maintainAspectRatio ? 'Ratio locked' : 'Free resize'"
      :icon="maintainAspectRatio ? 'pi pi-lock' : 'pi pi-lock-open'"
      text
      severity="secondary"
      size="small"
      @click="$emit('toggle-aspect-ratio')"
    />
    <Button label="Reset" text severity="secondary" size="small" @click="$emit('reset-size')" />
    <Button icon="pi pi-arrows-h" aria-label="Flip horizontally" v-tooltip.top="'Flip horizontally'" text severity="secondary" size="small" @click="$emit('flip-horizontal')" />
    <Button icon="pi pi-arrows-v" aria-label="Flip vertically" v-tooltip.top="'Flip vertically'" text severity="secondary" size="small" @click="$emit('flip-vertical')" />

    <div class="w-px h-[18px] bg-line" />

    <Button label="Cancel" text severity="secondary" size="small" @click="$emit('cancel')" />
    <Button label="Place image" size="small" @click="$emit('confirm')" />
  </div>
</template>

<script setup lang="ts">
import Button from 'primevue/button'

defineProps<{
  maintainAspectRatio: boolean
}>()

defineEmits<{
  'toggle-aspect-ratio': []
  'reset-size': []
  'flip-horizontal': []
  'flip-vertical': []
  'confirm': []
  'cancel': []
}>()
</script>
