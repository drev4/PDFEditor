<template>
  <!-- The five field glyphs from the Editor artboard. PrimeIcons has no
       equivalent: its pencil and chevron say "edit" and "expand", and the same
       pencil is the Text tool's, which writes on the page rather than adding a
       field. -->
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.4"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="flex-shrink-0"
    aria-hidden="true"
  >
    <template v-if="type === 'text'">
      <rect x="1.9" y="4.6" width="12.2" height="6.8" rx="1.4" />
      <path d="M4.6 6.8v2.4" />
    </template>
    <template v-else-if="type === 'textarea'">
      <rect x="1.9" y="2.9" width="12.2" height="10.2" rx="1.4" />
      <path d="M4.3 5.9h7.4M4.3 8h7.4M4.3 10.1h4.4" />
    </template>
    <template v-else-if="type === 'checkbox'">
      <rect x="2.4" y="2.4" width="11.2" height="11.2" rx="2" />
      <path d="m5.2 8.1 2 2 3.6-4" />
    </template>
    <template v-else-if="type === 'radio'">
      <circle cx="8" cy="8" r="5.6" />
      <circle cx="8" cy="8" r="2.2" fill="currentColor" stroke="none" />
    </template>
    <template v-else>
      <rect x="1.9" y="4.6" width="12.2" height="6.8" rx="1.4" />
      <path d="m9.2 7.2 1.6 1.6 1.6-1.6" />
    </template>
  </svg>
</template>

<script setup lang="ts">
import type { FieldType } from '@/stores/formFields.store'

defineProps<{ type: FieldType }>()
</script>
