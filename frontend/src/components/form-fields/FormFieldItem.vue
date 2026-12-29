<template>
  <div
    class="form-field-item"
    :class="{
      'selected': isSelected,
      'field-text': field.type === 'text',
      'field-textarea': field.type === 'textarea',
      'field-checkbox': field.type === 'checkbox',
      'field-radio': field.type === 'radio',
      'field-dropdown': field.type === 'dropdown'
    }"
    :style="fieldStyle"
    :title="isRotated ? 'Rotate the page back to upright to move or resize this field' : undefined"
    @pointerdown.stop="onPointerDown"
    @click.stop="onClick"
  >
    <!-- The type tag. In the editor a field says what it is, because the author
         is placing geometry and needs to tell a checkbox from a dropdown at a
         glance. It is what replaces the old per-type colour coding: five hues
         competing with the page defeats the rule that accent is rationed. -->
    <div class="field-tag">{{ typeTag }}</div>

    <!-- Radio buttons options preview -->
    <div v-if="field.type === 'radio' && field.options" class="radio-options-preview">
      <div
        v-for="(option, index) in field.options"
        :key="index"
        class="radio-option-item"
        :style="{ marginBottom: index < field.options.length - 1 ? '5px' : '0' }"
      >
        <div class="radio-circle"></div>
        <span class="radio-option-label">{{ option }}</span>
      </div>
    </div>

    <!-- Field Label for non-radio fields (shown when not too small) -->
    <template v-if="field.type !== 'radio'">
      <span v-if="field.position.width > 60" class="field-label">
        {{ field.label || field.name }}
      </span>
    </template>

    <!-- Resize Handles (only when selected, and only upright) -->
    <template v-if="showHandles">
      <div class="resize-handle nw" @pointerdown.stop="startResize($event, 'nw')"></div>
      <div class="resize-handle ne" @pointerdown.stop="startResize($event, 'ne')"></div>
      <div class="resize-handle sw" @pointerdown.stop="startResize($event, 'sw')"></div>
      <div class="resize-handle se" @pointerdown.stop="startResize($event, 'se')"></div>
      <div class="resize-handle n" @pointerdown.stop="startResize($event, 'n')"></div>
      <div class="resize-handle s" @pointerdown.stop="startResize($event, 's')"></div>
      <div class="resize-handle e" @pointerdown.stop="startResize($event, 'e')"></div>
      <div class="resize-handle w" @pointerdown.stop="startResize($event, 'w')"></div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useFormFieldsStore, cloneFields, type FormField } from '@/stores/formFields.store'
import { useEditorStore } from '@/stores/editor.store'
import { rotateFieldRect } from '@/utils/pdfCoordinates'
import { snapToStep } from '@/utils/fieldGeometry'
import { trackPointer } from '@/utils/trackPointer'
import { useDrawingStore } from '@/stores/drawing.store'

const props = defineProps<{
  field: FormField
  pageWidth: number
  pageHeight: number
  rotation: number
  scaleFactor: number
  /**
   * The ratio the canvas is *drawn* at, `canvas.clientWidth / canvas.width`
   * (`PDFViewer.vue`). The overlay applies it as one `transform: scale(...)`, so
   * it is between this component's pixels and the pointer's (features/0053).
   */
  displayScale?: number
}>()

const formFieldsStore = useFormFieldsStore()
const editorStore = useEditorStore()
const drawingStore = useDrawingStore()

/**
 * The magnet, in the space a field is stored in (features/0051).
 *
 * The grid is drawn every `gridSize` **canvas** pixels (`useGridOverlay.ts`)
 * and a field is stored in base-scale units, so the step here is
 * `gridSize / scaleFactor`. Rounding the stored value to `gridSize` itself is
 * the version that looks right and puts the field on a grid nobody can see at
 * any zoom but the base one.
 */
const gridStep = computed(() =>
  drawingStore.snapToGrid && props.scaleFactor > 0
    ? drawingStore.gridSize / props.scaleFactor
    : 0
)

/** `value` on the grid, or `value` when the magnet is off (`gridStep` is 0). */
const snap = (value: number) => snapToStep(value, gridStep.value)

/**
 * The field list as it was when the gesture started.
 *
 * Undo commits when the pointer is let go, not at every movement. `moveField` runs dozens
 * of times during one drag, so pushing from there — or from a deep watcher —
 * would make one drag sixty undo steps and the user press Undo sixty times to
 * put one field back (features/0047).
 */
const fieldsBeforeGesture = ref<FormField[] | null>(null)

const beginGesture = () => {
  fieldsBeforeGesture.value = cloneFields(formFieldsStore.fields)
}

const commitGesture = (label: string, changed: boolean) => {
  const before = fieldsBeforeGesture.value
  fieldsBeforeGesture.value = null
  // A mouse-down that only selects a field is not an edit, and an undo step
  // that restores an identical list is a press that appears to do nothing.
  if (!before || !changed) return
  editorStore.pushFieldsUndo(before, formFieldsStore.selectedFieldId, label)
}

/**
 * What a pointer movement is worth in stored units (features/0053).
 *
 * A field is drawn at `stored × scaleFactor` inside an overlay that is then
 * scaled by `displayScale`, so one screen pixel is `1 / (scaleFactor ×
 * displayScale)` stored ones. `onDrag` and `onResize` used to add the screen
 * delta straight to a stored coordinate: at the default zoom in a wide window
 * both factors are 1 and it was exact, which is why it went unnoticed — zoomed
 * in the field crawled behind the cursor, and in a narrow window it ran ahead.
 *
 * **Both factors, not just the zoom.** `scaleFactor` is the one this component
 * already had, and using it alone leaves the drag wrong in exactly the
 * configuration most people use — default zoom, narrow window — while looking
 * fixed to anybody testing by zooming.
 *
 * A zero or missing factor means "not measured yet"; dividing by it would send
 * every field to `Infinity`, so it falls back to 1.
 */
const pointerToStored = computed(() => {
  const drawn = props.scaleFactor * (props.displayScale ?? 1)
  return drawn > 0 ? 1 / drawn : 1
})

const isSelected = computed(() => formFieldsStore.isFieldSelected(props.field.id))

/**
 * Resizing stays a single-field gesture (features/0048).
 *
 * Handles appear only when this field is the whole selection: resizing six
 * fields at once is a second geometry decision — do they keep their sizes, their
 * proportions, or their edges? — and offering the handles without answering it
 * would resize one field out of six and look broken.
 */
const showHandles = computed(
  () => isSelected.value && !formFieldsStore.hasMultiSelection && !isRotated.value
)

// Where the field is *drawn*. What is stored never changes when the page is
// turned — see rotateFieldRect in utils/pdfCoordinates.ts.
const fieldStyle = computed(() => {
  const rect = rotateFieldRect(
    props.field.position,
    props.pageWidth,
    props.pageHeight,
    props.rotation,
    props.scaleFactor
  )

  return {
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`
  }
})

/**
 * Dragging and resizing are turned off while the page is rotated.
 *
 * Both work in screen deltas, and on a turned page a screen delta is not a
 * stored delta — applying it unmapped writes a position that is wrong on the
 * printed PDF, silently and permanently. Refusing to move a field is a
 * nuisance; moving it somewhere the author did not point is data corruption.
 * Mapping the deltas per handle is the real fix and is in docs/BACKLOG.md.
 */
const isRotated = computed(() => props.rotation % 360 !== 0)

// What the tag above a placed field says. `Dropdown · required` is the shape
// the Editor artboard draws: the type, and the one property an author needs to
// see without opening the panel.
const typeTag = computed(() => {
  const names: Record<string, string> = {
    text: 'Text',
    textarea: 'Paragraph',
    checkbox: 'Checkbox',
    radio: 'Radio group',
    dropdown: 'Dropdown'
  }
  const name = names[props.field.type] || props.field.type
  return props.field.required ? `${name} · required` : name
})

// Drag state
const isDragging = ref(false)
const dragStart = ref({ x: 0, y: 0 })
const fieldStart = ref({ x: 0, y: 0 })

// Resize state
const isResizing = ref(false)
const resizeHandle = ref<string | null>(null)
const resizeStart = ref({ x: 0, y: 0, width: 0, height: 0, fieldX: 0, fieldY: 0 })

/** Shift, Ctrl or Cmd means "add this one", not "select only this one". */
const isMultiSelectClick = (e: MouseEvent) => e.shiftKey || e.ctrlKey || e.metaKey

/**
 * A finger pressed a field that was not selected.
 *
 * The same movement scrolls the page and moves a field, so the first tap selects
 * and only a selected field is dragged; `touch-action` in the styles below says
 * the same to the browser. It waits for the click because a press that turns
 * into a scroll never produces one.
 */
const tapped = ref(false)

/**
 * Selects what a finger tapped, and otherwise only stops the click.
 *
 * With a mouse the selection is settled on press (so a drag can start immediately) and
 * on release (so a click that did not drag collapses a multi-selection).
 * Selecting here as well would undo a modifier click the moment the button came
 * back up, and would collapse a selection that had just been dragged, because a
 * drag ending over the field still produces a `click`. The `.stop` is what keeps
 * the page's own click from clearing the selection.
 */
const onClick = () => {
  if (tapped.value) formFieldsStore.selectField(props.field.id)
  tapped.value = false
}

/**
 * Where every field being dragged started.
 *
 * A drag of a multi-selection moves all of them by one delta, so each field's
 * new corner is its own start plus that delta — never its current position plus
 * a step, which accumulates rounding over sixty movements.
 */
const dragIds = ref<string[]>([])
const dragStartPositions = ref<Map<string, { x: number; y: number }>>(new Map())

/**
 * Pressing an already-selected field keeps the set, so the whole set can be
 * dragged; letting go without having moved means it was a plain click, and a
 * plain click selects one field. Deciding this on press would make the set
 * impossible to drag at all.
 */
const collapseOnRelease = ref(false)

const onPointerDown = (e: PointerEvent) => {
  if (isResizing.value || isDragging.value) return

  const byHand = e.pointerType === 'touch' || e.pointerType === 'pen'
  tapped.value = byHand && !isSelected.value
  if (tapped.value) return

  if (isMultiSelectClick(e)) {
    formFieldsStore.toggleFieldSelection(props.field.id)
    return
  }

  if (isRotated.value) {
    formFieldsStore.selectField(props.field.id)
    return
  }

  // Pressing on a field that is already part of the selection drags the whole
  // set; pressing on any other field selects it alone first.
  collapseOnRelease.value = false
  if (!formFieldsStore.isFieldSelected(props.field.id)) {
    formFieldsStore.selectField(props.field.id)
  } else if (formFieldsStore.hasMultiSelection) {
    collapseOnRelease.value = true
  }

  dragIds.value = formFieldsStore.selectedFieldIds.includes(props.field.id)
    ? [...formFieldsStore.selectedFieldIds]
    : [props.field.id]

  dragStartPositions.value = new Map(
    formFieldsStore.fields
      .filter(f => dragIds.value.includes(f.id))
      .map(f => [f.id, { x: f.position.x, y: f.position.y }])
  )

  isDragging.value = true
  dragStart.value = { x: e.clientX, y: e.clientY }
  fieldStart.value = { x: props.field.position.x, y: props.field.position.y }
  beginGesture()

  trackPointer(e, onDrag, stopDrag)
}

const onDrag = (e: MouseEvent) => {
  if (!isDragging.value) return

  // Screen pixels to stored ones, once, before anything downstream — the edge
  // clamp, the grid snap and the per-field offsets all work in stored units.
  const dx = (e.clientX - dragStart.value.x) * pointerToStored.value
  const dy = (e.clientY - dragStart.value.y) * pointerToStored.value

  // The delta is clamped, not each field: stopping one field at the edge while
  // the rest keep going would deform the layout the author lined up.
  const starts = [...dragStartPositions.value.values()]
  let allowedDx = Math.max(dx, -Math.min(...starts.map(p => p.x)))
  let allowedDy = Math.max(dy, -Math.min(...starts.map(p => p.y)))

  // **The delta is snapped, not each field** (features/0051), which is the same
  // rule as the clamp above and for the same reason: snapping every field on
  // its own collapses six fields the author spaced 7px apart onto one line. The
  // field under the pointer is the one that lands on the grid, and the rest
  // keep their offsets from it.
  if (gridStep.value > 0) {
    allowedDx = snap(fieldStart.value.x + allowedDx) - fieldStart.value.x
    allowedDy = snap(fieldStart.value.y + allowedDy) - fieldStart.value.y

    // Snapping can push the set back over the edge the clamp just protected.
    allowedDx = Math.max(allowedDx, -Math.min(...starts.map(p => p.x)))
    allowedDy = Math.max(allowedDy, -Math.min(...starts.map(p => p.y)))
  }

  for (const [id, start] of dragStartPositions.value) {
    formFieldsStore.moveField(id, start.x + allowedDx, start.y + allowedDy)
  }
}

const stopDrag = () => {
  isDragging.value = false

  // By resolved id: a save that lands mid-drag renames the fields being dragged.
  const moved = [...dragStartPositions.value].some(([id, start]) => {
    const field = formFieldsStore.fields.find(f => f.id === formFieldsStore.resolveFieldId(id))
    return !!field && (field.position.x !== start.x || field.position.y !== start.y)
  })

  const count = dragStartPositions.value.size
  commitGesture(count > 1 ? `${count} fields moved` : 'Field moved', moved)

  if (!moved && collapseOnRelease.value) formFieldsStore.selectField(props.field.id)
  collapseOnRelease.value = false

  dragIds.value = []
  dragStartPositions.value = new Map()

  // Not saved here. `Save` is what writes field positions, the same as it
  // is for text and images — see formFields.store.ts.
  if (moved) formFieldsStore.markDirty()
}

const startResize = (e: MouseEvent, handle: string) => {
  if (isRotated.value || isResizing.value || isDragging.value) return
  isResizing.value = true
  resizeHandle.value = handle
  resizeStart.value = {
    x: e.clientX,
    y: e.clientY,
    width: props.field.position.width,
    height: props.field.position.height,
    fieldX: props.field.position.x,
    fieldY: props.field.position.y
  }
  beginGesture()

  trackPointer(e, onResize, stopResize)
}

const onResize = (e: MouseEvent) => {
  if (!isResizing.value || !resizeHandle.value) return

  // Converted before the `minSize` clamp below, which is 30 **stored** pixels:
  // clamping a screen delta against a stored minimum is the same mistake in a
  // different place (features/0053).
  const dx = (e.clientX - resizeStart.value.x) * pointerToStored.value
  const dy = (e.clientY - resizeStart.value.y) * pointerToStored.value

  let newWidth = resizeStart.value.width
  let newHeight = resizeStart.value.height
  let newX = resizeStart.value.fieldX
  let newY = resizeStart.value.fieldY

  const minSize = 30

  // Handle resize based on which handle is being dragged
  if (resizeHandle.value.includes('e')) {
    newWidth = Math.max(minSize, resizeStart.value.width + dx)
  }
  if (resizeHandle.value.includes('w')) {
    const widthChange = Math.min(dx, resizeStart.value.width - minSize)
    newWidth = resizeStart.value.width - widthChange
    newX = resizeStart.value.fieldX + widthChange
  }
  if (resizeHandle.value.includes('s')) {
    newHeight = Math.max(minSize, resizeStart.value.height + dy)
  }
  if (resizeHandle.value.includes('n')) {
    const heightChange = Math.min(dy, resizeStart.value.height - minSize)
    newHeight = resizeStart.value.height - heightChange
    newY = resizeStart.value.fieldY + heightChange
  }

  // Only the edges this handle moves, and **after** the `minSize` clamp above:
  // snapping first can round a width back under the minimum, so the field ends
  // up smaller than the one rule this code has (features/0051). The clamp is
  // re-applied for the same reason, since a snap down can cross it too.
  if (gridStep.value > 0) {
    if (resizeHandle.value.includes('e')) {
      newWidth = Math.max(minSize, snap(resizeStart.value.fieldX + newWidth) - resizeStart.value.fieldX)
    }
    if (resizeHandle.value.includes('w')) {
      const right = resizeStart.value.fieldX + resizeStart.value.width
      newX = Math.min(snap(newX), right - minSize)
      newWidth = right - newX
    }
    if (resizeHandle.value.includes('s')) {
      newHeight = Math.max(minSize, snap(resizeStart.value.fieldY + newHeight) - resizeStart.value.fieldY)
    }
    if (resizeHandle.value.includes('n')) {
      const bottom = resizeStart.value.fieldY + resizeStart.value.height
      newY = Math.min(snap(newY), bottom - minSize)
      newHeight = bottom - newY
    }
  }

  formFieldsStore.moveField(props.field.id, newX, newY)
  formFieldsStore.resizeField(props.field.id, newWidth, newHeight)
}

const stopResize = () => {
  isResizing.value = false
  resizeHandle.value = null

  const id = formFieldsStore.resolveFieldId(props.field.id)
  const position = (formFieldsStore.fields.find(f => f.id === id) ?? props.field).position
  const resized =
    position.width !== resizeStart.value.width ||
    position.height !== resizeStart.value.height ||
    position.x !== resizeStart.value.fieldX ||
    position.y !== resizeStart.value.fieldY

  commitGesture('Field resized', resized)

  if (resized) formFieldsStore.markDirty()
}
</script>

<style scoped>
/*
 * A field in the editor.
 *
 * The System artboard draws this as a bordered rectangle with a type tag —
 * the author is manipulating geometry here, so the field is allowed to look
 * like an object. Its counterpart on the public form is a single underline
 * (PublicFormFieldItem.vue), and the two are deliberately not the same.
 *
 * One field colour, not five. The previous version gave checkbox, radio and
 * dropdown their own hue, which put three saturated colours on top of a
 * document and left nothing for the selection to say with.
 */
.form-field-item {
  position: absolute;
  border: 1px solid var(--color-field-idle);
  background: rgba(53, 84, 209, 0.05);
  border-radius: 3px;
  cursor: move;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  transition: border-color 0.15s, background-color 0.15s, box-shadow 0.15s;
  user-select: none;
}

.form-field-item:hover {
  border-color: var(--color-accent);
}

/* Selection is one of the three things accent is spent on. */
.form-field-item.selected {
  border: 1.5px solid var(--color-accent);
  background: rgba(53, 84, 209, 0.08);
  box-shadow: var(--shadow-focus-field);
  touch-action: none;
}

.field-tag {
  position: absolute;
  left: -1px;
  top: -18px;
  height: 17px;
  padding: 0 5px;
  display: flex;
  align-items: center;
  border-radius: 3px;
  background: var(--color-field-idle);
  color: #ffffff;
  font-size: 9.5px;
  font-weight: 500;
  letter-spacing: 0.01em;
  white-space: nowrap;
  pointer-events: none;
  /* Only for the field being pointed at or edited. Printed labels usually sit
     right above their field, exactly where the tag goes, so showing them all at
     once hid the document from the person placing fields on it. */
  opacity: 0;
  transition: opacity 0.12s;
}

.form-field-item:hover .field-tag,
.form-field-item.selected .field-tag {
  opacity: 1;
}

.form-field-item.selected .field-tag {
  left: -1.5px;
  top: -19px;
  background: var(--color-accent);
}

.field-label {
  font-size: 11px;
  color: var(--color-muted);
  font-weight: 500;
  max-width: 88%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 7px squares with a white fill, as drawn on the artboard. */
.resize-handle {
  position: absolute;
  width: 7px;
  height: 7px;
  background: #ffffff;
  border: 1.5px solid var(--color-accent);
  border-radius: 1px;
  z-index: 10;
}

.resize-handle.nw { top: -3.5px; left: -3.5px; cursor: nw-resize; }
.resize-handle.ne { top: -3.5px; right: -3.5px; cursor: ne-resize; }
.resize-handle.sw { bottom: -3.5px; left: -3.5px; cursor: sw-resize; }
.resize-handle.se { bottom: -3.5px; right: -3.5px; cursor: se-resize; }
.resize-handle.n { top: -3.5px; left: 50%; transform: translateX(-50%); cursor: n-resize; }
.resize-handle.s { bottom: -3.5px; left: 50%; transform: translateX(-50%); cursor: s-resize; }
.resize-handle.e { right: -3.5px; top: 50%; transform: translateY(-50%); cursor: e-resize; }
.resize-handle.w { left: -3.5px; top: 50%; transform: translateY(-50%); cursor: w-resize; }

/*
 * For a finger: the corners only, each with a target that grows away from the
 * field. Eight of them, or targets growing inwards, would cover a checkbox and
 * leave nothing to drag it by.
 */
@media (pointer: coarse) {
  .resize-handle.n, .resize-handle.s, .resize-handle.e, .resize-handle.w { display: none; }

  .resize-handle::before {
    content: '';
    position: absolute;
    width: 32px;
    height: 32px;
  }

  .resize-handle.nw::before, .resize-handle.sw::before { right: 0; }
  .resize-handle.ne::before, .resize-handle.se::before { left: 0; }
  .resize-handle.nw::before, .resize-handle.ne::before { bottom: 0; }
  .resize-handle.sw::before, .resize-handle.se::before { top: 0; }
}

/* Radio Options Preview */
.radio-options-preview {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  width: 100%;
  height: 100%;
  padding: 6px 8px;
  gap: 5px;
  overflow: hidden;
}

.radio-option-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  color: var(--color-muted);
  white-space: nowrap;
}

.radio-circle {
  width: 11px;
  height: 11px;
  border: 1.5px solid var(--color-field-idle);
  border-radius: 50%;
  flex-shrink: 0;
  background: #ffffff;
}

.radio-option-label {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 150px;
}
</style>
