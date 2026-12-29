<template>
  <div class="pdf-viewer-container h-full flex flex-col bg-surface-sunken">
    <!-- No PDF Loaded State -->
    <div v-if="!documentStore.activeDocument" class="flex items-center justify-center h-full">
      <div class="text-center">
        <i class="pi pi-file-pdf text-display text-faint mb-4"></i>
        <p class="text-muted text-section">No PDF loaded</p>
      </div>
    </div>

    <!-- PDF Viewer -->
    <div v-else class="flex flex-col h-full">
      <!-- Toolbar -->
      <PDFToolbar
        :current-page="currentPage"
        :num-pages="numPages"
        :scale="scale"
        @previous-page="previousPage"
        @next-page="nextPage"
        @zoom-in="zoomIn"
        @zoom-out="zoomOut"
        @rotate="rotate"
      >
        <template v-if="!readOnly" #tools>
          <EditorTools @select-tool="handleToolSelection" />
        </template>
      </PDFToolbar>

      <div class="relative flex flex-1 min-h-0">
        <!-- PDF Canvas Container -->
        <div
          class="pdf-viewport flex-1 min-w-0 overflow-auto flex p-4"
          :class="{ 'sm:p-7': !readOnly }"
          :style="{ '--zoom': scale / BASE_SCALE }"
        >
          <div class="pdf-document-container">
            <!-- No CSS rotation here. pdf.js already renders the page rotated
                 (`getViewport({ scale, rotation })` in usePDFRendering.ts), so
                 turning the wrapper as well rotated everything twice: at 90 the
                 page showed at 180, and the field overlay - positioned in
                 unrotated coordinates - sat nowhere near the page. -->
            <!-- A click that lands on the page rather than on a field clears the
                 selection (features/0048). It is bound here, not on the fields
                 overlay, because that overlay is `pointer-events: none` and sits
                 above `.text-layer` — making it take the pointer would take text
                 selection and search highlighting away from the whole canvas. -->
            <div class="pdf-canvas-wrapper" @click="clearFieldSelection">
              <!-- Grid Overlay -->
              <canvas
                ref="gridCanvasRef"
                class="grid-overlay"
              ></canvas>

              <!-- Main PDF Canvas -->
              <canvas
                ref="canvasRef"
                class="page-paper"
              ></canvas>

              <!-- Search Highlights Overlay -->
              <canvas
                ref="searchCanvasRef"
                class="search-overlay"
              ></canvas>

              <!-- Text Selection Layer -->
              <div
                ref="textLayerRef"
                class="text-layer"
                :style="{ transform: `scale(${canvasSize.displayScale})` }"
              ></div>

              <!-- Form Fields Overlay -->
              <slot
                name="fields-overlay"
                :width="canvasSize.width"
                :height="canvasSize.height"
                :display-scale="canvasSize.displayScale"
                :scale="scale"
              >
                <FormFieldsOverlay
                  v-if="canvasRef && !readOnly"
                  :canvas-width="canvasSize.width"
                  :canvas-height="canvasSize.height"
                  :display-scale="canvasSize.displayScale"
                />
              </slot>

              <!-- The previews are positioned in canvas pixels, like the fields, so
                   they are scaled as one with the canvas. Without it a preview
                   sat away from where it was about to be written. -->
              <div class="placement-layer" :style="{ transform: `scale(${canvasSize.displayScale})` }">
                <!-- Image Preview Overlay -->
                <div
                  v-if="editorStore.imagePreview && !readOnly"
                  class="image-preview-container"
                  :style="{
                    left: `${editorStore.imagePreview.x}px`,
                    top: `${editorStore.imagePreview.y}px`,
                    width: `${editorStore.imagePreview.width}px`,
                    height: `${editorStore.imagePreview.height}px`
                  }"
                >
                  <img
                    :src="editorStore.imagePreview.dataUrl"
                    class="image-preview"
                    :style="{
                      transform: `scaleX(${flipHorizontal ? -1 : 1}) scaleY(${flipVertical ? -1 : 1})`
                    }"
                    @mousedown.prevent
                    @pointerdown="startDrag"
                  />

                  <!-- Resize Handles -->
                  <div class="resize-handle nw" @mousedown.stop.prevent @pointerdown.stop="startResize($event, 'nw')"></div>
                  <div class="resize-handle ne" @mousedown.stop.prevent @pointerdown.stop="startResize($event, 'ne')"></div>
                  <div class="resize-handle sw" @mousedown.stop.prevent @pointerdown.stop="startResize($event, 'sw')"></div>
                  <div class="resize-handle se" @mousedown.stop.prevent @pointerdown.stop="startResize($event, 'se')"></div>
                </div>

                <!-- Text Preview Overlay (inside pdf-canvas-wrapper for correct coordinates) -->
                <div
                  v-if="editorStore.textPreview && !readOnly"
                  class="text-preview-container"
                  :style="{
                    left: `${editorStore.textPreview.x}px`,
                    top: `${editorStore.textPreview.y}px`
                  }"
                  @mousedown.prevent
                  @pointerdown="startTextDrag"
                >
                  <input
                    ref="textPreviewInput"
                    type="text"
                    class="text-preview-input"
                    :value="editorStore.textPreview.text"
                    @input="handleTextInput"
                    @mousedown.stop
                    @pointerdown.stop
                    @click.stop
                    placeholder="Type here..."
                    :style="{
                      fontSize: `${editorStore.textPreview.fontSize}px`,
                      color: editorStore.textPreview.color,
                      fontWeight: editorStore.textPreview.isBold ? 'bold' : 'normal',
                      fontStyle: editorStore.textPreview.isItalic ? 'italic' : 'normal'
                    }"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Search -->
        <SearchSpotlight
          :is-visible="showSearchSpotlight"
          @close="showSearchSpotlight = false"
          @search="performSpotlightSearch"
        />
      </div>

      <!-- Image Placement Controls -->
      <ImageControls
        v-if="editorStore.imagePreview && !readOnly"
        :maintain-aspect-ratio="editorStore.imagePreview.maintainAspectRatio"
        @toggle-aspect-ratio="editorStore.toggleMaintainAspectRatio()"
        @reset-size="editorStore.resetImageSize()"
        @flip-horizontal="toggleFlipHorizontal"
        @flip-vertical="toggleFlipVertical"
        @confirm="confirmImagePlacement"
        @cancel="cancelImagePlacement"
      />

      <!-- Text Placement Controls -->
      <TextControls
        v-if="editorStore.textPreview && !readOnly"
        :text="editorStore.textPreview.text"
        :font-size="editorStore.textPreview.fontSize"
        :color="editorStore.textPreview.color"
        :is-bold="editorStore.textPreview.isBold"
        :is-italic="editorStore.textPreview.isItalic"
        @update-font-size="editorStore.updateTextPreviewFontSize($event)"
        @update-color="editorStore.updateTextPreviewColor($event)"
        @toggle-bold="editorStore.toggleTextBold()"
        @toggle-italic="editorStore.toggleTextItalic()"
        @confirm="confirmTextPlacement"
        @cancel="cancelTextPlacement"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, onBeforeUnmount, nextTick, shallowRef } from 'vue'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { useDocumentStore } from '@/stores/document.store'
import { useDrawingStore } from '@/stores/drawing.store'
import { useEditorStore } from '@/stores/editor.store'
import { useSearchStore } from '@/stores/search.store'
import { usePDFRendering } from '@/composables/usePDFRendering'
import { usePDFSearch } from '@/composables/usePDFSearch'
import { useImagePlacement } from '@/composables/useImagePlacement'
import { useTextPlacement } from '@/composables/useTextPlacement'
import { useGridOverlay } from '@/composables/useGridOverlay'
import PDFToolbar from '../toolbars/PDFToolbar.vue'
import ImageControls from '../toolbars/ImageControls.vue'
import TextControls from '../toolbars/TextControls.vue'
import EditorTools from '../toolbars/EditorTools.vue'
import SearchSpotlight from '../search/SearchSpotlight.vue'
import FormFieldsOverlay from '../form-fields/FormFieldsOverlay.vue'
import { useFormFieldsStore } from '@/stores/formFields.store'
import { usePDFFieldsLoader } from '@/composables/usePDFFieldsLoader'
import { BASE_SCALE, displayScaleOf } from '@/utils/pdfCoordinates'

// Configure PDF.js worker. The legacy build, here and in every import: the
// default one needs `Map.getOrInsertComputed`, and respondents open public
// forms in browsers that do not have it.
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  import.meta.url
).href

const props = defineProps<{
  readOnly?: boolean
}>()

const documentStore = useDocumentStore()
const drawingStore = useDrawingStore()
const editorStore = useEditorStore()
const searchStore = useSearchStore()
const formFieldsStore = useFormFieldsStore()

const clearFieldSelection = () => {
  // A field stops the click itself, so anything arriving here came from the
  // page. The public form has no selection to clear.
  if (props.readOnly) return
  formFieldsStore.clearSelection()
}

// Use composables
const {
  pdfDoc,
  canvasRef,
  gridCanvasRef,
  textLayerRef,
  loadPDF,
  renderPage,
  renderTextLayer,
  cleanup
} = usePDFRendering()

const searchCanvasRef = shallowRef<HTMLCanvasElement | null>(null)
const {
  searchTextInPDF,
  drawSearchHighlights,
  clearSearchHighlights
} = usePDFSearch(pdfDoc, canvasRef, searchCanvasRef)

const {
  flipHorizontal,
  flipVertical,
  toggleFlipHorizontal,
  toggleFlipVertical,
  startDrag,
  startResize,
  confirmImagePlacement,
  cancelImagePlacement
} = useImagePlacement(canvasRef)

const {
  startDrag: startTextDrag,
  confirmTextPlacement,
  cancelTextPlacement
} = useTextPlacement(canvasRef)

const { loadFieldsFromPDF } = usePDFFieldsLoader()

const { drawGrid } = useGridOverlay(canvasRef, gridCanvasRef)

// Search spotlight state
const showSearchSpotlight = ref(false)

// Text preview input ref
const textPreviewInput = shallowRef<HTMLInputElement | null>(null)

// Handle text input
const handleTextInput = (event: Event) => {
  const target = event.target as HTMLInputElement
  editorStore.updateTextPreviewText(target.value)
}

// Computed properties
const currentPage = computed(() => documentStore.activeDocument?.currentPage || 1)
const numPages = computed(() => documentStore.activeDocument?.numPages || 0)
// The zoom, whose default is the same number as `BASE_SCALE` — see the note in
// `document.store.ts`. It is never the divisor for a stored position.
const scale = computed(() => documentStore.activeDocument?.scale || BASE_SCALE)
const rotation = computed(() => documentStore.activeDocument?.rotation || 0)

// Navigation methods
const nextPage = () => {
  if (currentPage.value < numPages.value) {
    documentStore.setCurrentPage(currentPage.value + 1)
  }
}

const previousPage = () => {
  if (currentPage.value > 1) {
    documentStore.setCurrentPage(currentPage.value - 1)
  }
}

const zoomIn = () => {
  documentStore.setScale(scale.value + 0.25)
}

const zoomOut = () => {
  documentStore.setScale(scale.value - 0.25)
}

const rotate = () => {
  documentStore.setRotation(rotation.value + 90)
}

// Handle toolbar tool selection
const handleToolSelection = (toolId: string) => {
  switch (toolId) {
    case 'search':
      showSearchSpotlight.value = true
      break
    case 'text':
      // Create a default text preview at center of canvas
      const canvasWidth = canvasRef.value?.width || 800
      const canvasHeight = canvasRef.value?.height || 1000
      editorStore.setTextPreview({
        text: '',
        x: canvasWidth / 2 - 100,
        y: canvasHeight / 2,
        fontSize: 16,
        color: '#000000',
        isBold: false,
        isItalic: false
      })
      // Focus input after next tick
      nextTick(() => {
        textPreviewInput.value?.focus()
      })
      break
    case 'image':
      // Trigger file input for image selection
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.onchange = async (e: Event) => {
        const target = e.target as HTMLInputElement
        const file = target.files?.[0]
        if (!file) return

        const reader = new FileReader()
        reader.onload = (event) => {
          const dataUrl = event.target?.result as string
          const img = new Image()
          img.onload = () => {
            const maxSize = 300
            let width = img.width
            let height = img.height

            if (width > maxSize || height > maxSize) {
              if (width > height) {
                height = (height / width) * maxSize
                width = maxSize
              } else {
                width = (width / height) * maxSize
                height = maxSize
              }
            }

            editorStore.setImagePreview({
              dataUrl,
              file,
              x: 100,
              y: 100,
              width,
              height,
              originalWidth: width,
              originalHeight: height,
              maintainAspectRatio: true
            })
          }
          img.src = dataUrl
        }
        reader.readAsDataURL(file)
      }
      input.click()
      break
  }
}

// Handle search from spotlight
const performSpotlightSearch = async () => {
  if (pdfDoc.value) {
    await searchTextInPDF()
  }
}

/**
 * The rendered canvas size, held reactively.
 *
 * `canvasRef.value.width` is a plain DOM property: assigning it does not tell
 * Vue anything, so bindings that read it never update on their own. It happened
 * to work while the wrapper had a `:style` binding on `rotation` forcing a
 * re-render on every turn - and the field overlay silently stopped following
 * the page the moment that binding was removed. Anything downstream that needs
 * the canvas size reads this instead.
 */
const canvasSize = ref({ width: 0, height: 0, displayScale: 1 })

/**
 * `canvas { max-width: 100%; height: auto }` means the canvas is often *drawn*
 * smaller than the pixels it holds — and always is once the page is turned a
 * quarter, because the rotated canvas is wider than the column. Field positions
 * are computed in canvas pixels, so without this ratio they drift further from
 * the page the narrower the window gets.
 */
const measureCanvas = () => {
  const canvas = canvasRef.value
  if (!canvas) return
  canvasSize.value = {
    width: canvas.width,
    height: canvas.height,
    displayScale: displayScaleOf(canvas)
  }
}

let canvasObserver: ResizeObserver | null = null

onMounted(() => {
  // The CSS box changes without any render happening — resizing the window is
  // enough — so this has to be observed rather than sampled after a draw.
  if (typeof ResizeObserver !== 'undefined') {
    canvasObserver = new ResizeObserver(measureCanvas)
    if (canvasRef.value) canvasObserver.observe(canvasRef.value)
  }
})

// The canvas is behind a `v-else` on the active document, so when the viewer
// mounts first — the public form does — there is nothing to observe in
// `onMounted`. Without this the overlay kept a display scale of 1 and every
// field sat off the page on any screen narrower than the document.
watch(canvasRef, (canvas, previous) => {
  if (previous) canvasObserver?.unobserve(previous)
  if (canvas) canvasObserver?.observe(canvas)
}, { flush: 'post' })

const loadAndMeasure = async () => {
  await loadPDF()
  measureCanvas()
  await drawOverlays()
}

onBeforeUnmount(() => {
  canvasObserver?.disconnect()
  canvasObserver = null
})

/**
 * Everything drawn over the page. `loadPDF` renders the page itself, so opening
 * a document needs this too: without it there was no text to select, and no
 * grid after an edit, until the zoom or the page changed.
 */
const drawOverlays = async () => {
  drawGrid()
  await renderTextLayer()
  if (searchStore.searchMatches.length > 0) await drawSearchHighlights()
}

// Render page with all overlays
const renderPageWithOverlays = async () => {
  const result = await renderPage()
  if (result) {
    measureCanvas()
    if (canvasObserver && canvasRef.value) canvasObserver.observe(canvasRef.value)
    await drawOverlays()
  }
}

// Watchers
watch(() => documentStore.activeDocument?.id, async (newId, oldId) => {
  if (newId !== oldId && newId) {
    await loadAndMeasure()

    // SIEMPRE intentar cargar campos del PDF cuando cambia el documento
    // SOLO si NO hay un formulario actual (para no sobrescribir campos de BD)
    if (!formFieldsStore.currentFormId) {
      // Esperamos un poco para asegurar que el documento está completamente cargado
      await nextTick()
      setTimeout(async () => {
        // Verificar de nuevo que no hay formulario antes de cargar
        if (!formFieldsStore.currentFormId) {
          console.log('Loading fields from PDF for document:', newId)
          await loadFieldsFromPDF()
        }
      }, 700)
    }
  }
}, { immediate: false })

watch([currentPage, scale, rotation], async () => {
  if (pdfDoc.value) {
    await renderPageWithOverlays()
  }
})

// Watch for PDF reload trigger (when PDF is edited)
watch(() => documentStore.pdfReloadTrigger, async () => {
  await loadAndMeasure()
})

// Watch for search query changes
watch(() => searchStore.searchQuery, async (newQuery) => {
  if (newQuery && pdfDoc.value) {
    await searchTextInPDF()
  } else {
    clearSearchHighlights()
  }
})

// Watch for current match index changes to update highlights
watch(() => searchStore.currentMatchIndex, async () => {
  if (searchStore.searchMatches.length > 0) {
    await drawSearchHighlights()

    // Navigate to page if current match is on different page
    const currentMatch = searchStore.searchMatches[searchStore.currentMatchIndex]
    if (currentMatch && currentMatch.pageIndex !== currentPage.value - 1) {
      documentStore.setCurrentPage(currentMatch.pageIndex + 1)
    }
  }
})

// Watch for grid enabled changes to update grid overlay immediately
watch(() => drawingStore.gridEnabled, () => {
  drawGrid()
})

// Watch for snap to grid changes
watch(() => drawingStore.snapToGrid, () => {
  // Grid visibility doesn't need to change, but we might want to provide visual feedback
})

// Watch for text preview creation to focus input
watch(() => editorStore.textPreview, async (newValue) => {
  if (newValue) {
    await nextTick()
    textPreviewInput.value?.focus()
  }
})

// Expose pdfDoc for parent components (like PageThumbnails)
defineExpose({
  pdfDoc
})

// Lifecycle hooks
onMounted(async () => {
  await loadAndMeasure()

  // Si ya hay un documento activo al montar, cargar sus campos
  // SOLO si NO hay un formulario actual
  if (documentStore.activeDocument?.id && !formFieldsStore.currentFormId) {
    await nextTick()
    setTimeout(async () => {
      // Verificar de nuevo antes de cargar
      if (!formFieldsStore.currentFormId) {
        console.log('Loading fields from PDF on mount for document:', documentStore.activeDocument?.id)
        await loadFieldsFromPDF()
      }
    }, 700)
  }
})

onUnmounted(async () => {
  await cleanup()
})
</script>

<style scoped>
.pdf-viewer-container {
  position: relative;
}

.pdf-canvas-wrapper {
  position: relative;
  transition: transform 0.3s ease;
}

/*
 * The page fits the column at the default zoom, and the zoom multiplies that.
 *
 * It used to be capped at 100% of the column at every zoom, so on any window
 * narrower than the page "zoom in" changed the number and nothing else. The cap
 * is in container units because a percentage would resolve against a wrapper
 * that is itself sized by this canvas.
 */
.pdf-viewport {
  container-type: inline-size;
}

canvas {
  display: block;
  max-width: calc(100cqw * var(--zoom, 1));
  height: auto;
}

/* `margin: auto` rather than `justify-content: center`, which cuts off the left
   edge of a page wider than the column with no way to scroll to it. */
.pdf-document-container {
  position: relative;
  flex-shrink: 0;
  margin: 0 auto;
  height: max-content;
}

.page-paper {
  background: #ffffff;
  outline: 1px solid var(--color-line-paper);
  box-shadow: var(--shadow-paper);
}

.grid-overlay {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  z-index: 5;
}

.search-overlay {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  z-index: 6;
  display: block;
}

.placement-layer {
  position: absolute;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  transform-origin: 0 0;
  z-index: 10;
}

.text-layer {
  transform-origin: 0 0;
  position: absolute;
  top: 0;
  left: 0;
  overflow: hidden;
  line-height: 1;
  z-index: 7;
  pointer-events: auto;
  user-select: text;
  opacity: .4;
  color: transparent;
}

.text-layer > span {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0% 0%;
  user-select: text;
}

.text-layer ::selection {
  background: rgba(0, 123, 255, 0.4);
  color: transparent;
}

.image-preview-container {
  touch-action: none;
  position: absolute;
  border: 2px dashed #3554d1;
  z-index: 10;
  user-select: none;
  box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
}

.image-preview-container:hover {
  border-color: #3554d1;
}

.image-preview {
  width: 100%;
  height: 100%;
  object-fit: fill;
  cursor: move;
  opacity: 0.8;
  pointer-events: auto;
}

.image-preview:hover {
  opacity: 0.9;
}

.resize-handle {
  position: absolute;
  width: 12px;
  height: 12px;
  background: #3554d1;
  border: 2px solid white;
  border-radius: 50%;
  z-index: 11;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
}

.resize-handle:hover {
  background: #3554d1;
  transform: scale(1.2);
}

.resize-handle.nw {
  top: -6px;
  left: -6px;
  cursor: nw-resize;
}

.resize-handle.ne {
  top: -6px;
  right: -6px;
  cursor: ne-resize;
}

.resize-handle.sw {
  bottom: -6px;
  left: -6px;
  cursor: sw-resize;
}

.resize-handle.se {
  bottom: -6px;
  right: -6px;
  cursor: se-resize;
}

.text-preview-container {
  touch-action: none;
  position: absolute;
  padding: 8px 12px;
  background: rgba(255, 255, 255, 0.2);
  border: 1px dashed #7a90e2;
  border-radius: 4px;
  z-index: 10;
  cursor: move;
  box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
  min-width: 150px;
  font-family: Helvetica, Arial, sans-serif;
}

.text-preview-container:hover {
  border-color: #3554d1;
  background: rgba(255, 255, 255, 0.5);
}

.text-preview-input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-family: inherit;
  cursor: text;
  padding: 0;
}

.text-preview-input::placeholder {
  color: #9ba1ac;
}
</style>
