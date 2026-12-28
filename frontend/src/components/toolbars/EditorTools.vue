<template>
  <!--
    What acts on the page itself, in one fixed row.

    It replaces a floating toolbar that sat on top of the document and a 380px
    side panel that offered text, image and search a second time. The field types
    are not here: the rail is their only home, as the Editor artboard draws it.
  -->
  <div class="flex items-center gap-1 mx-auto sm:mx-0" role="toolbar" aria-label="Editing tools">
    <button
      v-for="tool in tools"
      :key="tool.id"
      type="button"
      class="tool"
      :class="{ 'tool-on': tool.id === 'select' && formFieldsStore.isSelectMode }"
      :aria-label="tool.hint"
      :aria-pressed="tool.id === 'select' ? formFieldsStore.isSelectMode : undefined"
      v-tooltip.bottom="tool.hint"
      :data-testid="`tool-${tool.id}`"
      @click="selectTool(tool.id)"
    >
      <i :class="tool.icon" />
      <span class="hidden 2xl:inline">{{ tool.label }}</span>
    </button>

    <div class="w-px h-[18px] mx-1 bg-line" />

    <button
      type="button"
      class="tool"
      aria-label="Undo"
      v-tooltip.bottom="nextUndoLabel ? `Undo ${nextUndoLabel.toLowerCase()}` : 'Nothing to undo'"
      data-testid="undo-button"
      :disabled="!canUndo"
      @click="undo"
    >
      <i class="pi pi-undo" />
    </button>
    <button
      type="button"
      class="tool"
      :class="{ 'tool-on': drawingStore.gridEnabled }"
      :aria-pressed="drawingStore.gridEnabled"
      aria-label="Show grid"
      v-tooltip.bottom="'Show grid'"
      data-testid="toggle-grid"
      @click="drawingStore.toggleGrid()"
    >
      <i class="pi pi-th-large" />
    </button>
    <button
      type="button"
      class="tool"
      :class="{ 'tool-on': drawingStore.snapToGrid }"
      :aria-pressed="drawingStore.snapToGrid"
      aria-label="Snap to grid"
      v-tooltip.bottom="'Snap to grid'"
      data-testid="toggle-snap"
      @click="drawingStore.toggleSnapToGrid()"
    >
      <!-- A magnet; PrimeIcons has none. -->
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M2.8 2.5h3v5.7a2.2 2.2 0 0 0 4.4 0V2.5h3v5.7a5.2 5.2 0 0 1-10.4 0zM2.8 5.3h3M10.2 5.3h3" />
      </svg>
    </button>
  </div>
</template>

<script setup lang="ts">
import { useFormFieldsStore } from '@/stores/formFields.store'
import { useDrawingStore } from '@/stores/drawing.store'
import { useEditorUndo } from '@/composables/useEditorUndo'

type ToolId = 'select' | 'text' | 'image' | 'search'

const formFieldsStore = useFormFieldsStore()
const drawingStore = useDrawingStore()
const { canUndo, nextUndoLabel, undo } = useEditorUndo()

const tools: { id: ToolId; label: string; hint: string; icon: string }[] = [
  // Arms the marquee (features/0050). It borrows the pointer from the text layer
  // for as long as somebody is selecting, and places nothing.
  { id: 'select', label: 'Select', hint: 'Select several fields', icon: 'pi pi-expand' },
  { id: 'text', label: 'Text', hint: 'Write text on the page', icon: 'pi pi-pencil' },
  { id: 'image', label: 'Image', hint: 'Place an image', icon: 'pi pi-image' },
  { id: 'search', label: 'Search', hint: 'Search the document', icon: 'pi pi-search' }
]

const emit = defineEmits<{ 'select-tool': [toolId: string] }>()

const selectTool = (toolId: ToolId) => {
  formFieldsStore.cancelAddingField()

  // Select is a mode rather than an action, so pressing it again turns it off —
  // the same way an armed field type disarms itself in the rail.
  if (toolId === 'select') {
    formFieldsStore.setSelectMode(!formFieldsStore.isSelectMode)
    return
  }

  formFieldsStore.setSelectMode(false)
  emit('select-tool', toolId)
}
</script>

<style scoped>
.tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 32px;
  min-width: 32px;
  padding: 0 8px;
  border-radius: 7px;
  color: theme('colors.muted');
  font-size: 13px;
  transition: background-color 0.15s, color 0.15s;
}

.tool i {
  font-size: 13px;
}

.tool:hover:not(:disabled) {
  background: theme('colors.surface.sunken');
  color: theme('colors.ink');
}

.tool:focus-visible {
  outline: none;
  box-shadow: theme('boxShadow.focus');
}

.tool:disabled {
  color: theme('colors.disabled');
}

.tool-on,
.tool-on:hover:not(:disabled) {
  background: theme('colors.accent.soft');
  color: theme('colors.accent.DEFAULT');
}
</style>
