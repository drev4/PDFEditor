<template>
  <!-- The text itself is typed on the page, in the preview; this bar only
       styles it and places it. -->
  <div class="placement-bar" data-testid="text-controls">
    <label class="flex items-center gap-2 text-mono text-muted">
      Size
      <input
        type="number"
        min="8"
        max="72"
        class="num w-14 h-7 px-2 rounded-input border border-line-strong text-mono text-ink outline-hidden focus:border-accent focus:shadow-focus"
        :value="fontSize"
        @input="onSize"
      />
    </label>
    <input
      type="color"
      aria-label="Text colour"
      class="w-7 h-7 p-0.5 rounded-input border border-line-strong bg-surface cursor-pointer"
      :value="color"
      @input="$emit('update-color', ($event.target as HTMLInputElement).value)"
    />
    <button
      type="button"
      class="w-7 h-7 rounded-input text-body font-semibold"
      :class="isBold ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-sunken'"
      :aria-pressed="isBold"
      aria-label="Bold"
      @click="$emit('toggle-bold')"
    >B</button>
    <button
      type="button"
      class="w-7 h-7 rounded-input text-body italic"
      :class="isItalic ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-sunken'"
      :aria-pressed="isItalic"
      aria-label="Italic"
      @click="$emit('toggle-italic')"
    >I</button>

    <div class="w-px h-[18px] bg-line" />

    <Button label="Cancel" text severity="secondary" size="small" @click="$emit('cancel')" />
    <Button label="Place text" size="small" :disabled="!text.trim()" @click="$emit('confirm')" />
  </div>
</template>

<script setup lang="ts">
import Button from 'primevue/button'

defineProps<{
  text: string
  fontSize: number
  color: string
  isBold: boolean
  isItalic: boolean
}>()

const emit = defineEmits<{
  'update-font-size': [size: number]
  'update-color': [color: string]
  'toggle-bold': []
  'toggle-italic': []
  'confirm': []
  'cancel': []
}>()

// Half-typed numbers are ignored rather than applied: clearing the box to type
// a new size would otherwise collapse the text to nothing.
const onSize = (event: Event) => {
  const size = Number((event.target as HTMLInputElement).value)
  if (size >= 8 && size <= 72) emit('update-font-size', size)
}
</script>
