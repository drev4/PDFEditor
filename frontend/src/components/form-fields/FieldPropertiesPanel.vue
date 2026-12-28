<template>
  <!-- One root, so the layout classes the editor passes reach it. -->
  <aside class="flex-col bg-surface border-line min-h-0" aria-label="Field properties" data-testid="field-panel">
    <!--
      More than one field selected (features/0048).

      It deliberately carries **no per-field inputs**. A name or a pattern written
      into six fields at once is the properties-panel undo problem this repository
      has already decided not to solve by accident: one entry per keystroke floods
      the stack, one on blur records a rename and misses the four other properties
      touched in the same visit. What belongs here is what only makes sense on a
      set — geometry, and duplication.
    -->
    <template v-if="formFieldsStore.hasMultiSelection">
      <header class="panel-header">
        <h2 class="panel-title" data-testid="selection-count">
          {{ formFieldsStore.selectedFieldIds.length }} fields
        </h2>
        <button type="button" class="icon-button" aria-label="Duplicate the selected fields" v-tooltip.bottom="'Duplicate'" data-testid="duplicate-selection" @click="duplicateSelection()">
          <i class="pi pi-clone" />
        </button>
        <button type="button" class="icon-button icon-button-danger" aria-label="Remove the selected fields" v-tooltip.bottom="'Remove'" data-testid="remove-selection" @click="showRemoveSelectionConfirm = true">
          <i class="pi pi-trash" />
        </button>
        <button type="button" class="icon-button" aria-label="Clear the selection" @click="formFieldsStore.clearSelection()">
          <i class="pi pi-times" />
        </button>
      </header>

      <div class="panel-body">
        <div>
          <span class="col-label">Align</span>
          <div class="grid grid-cols-3 gap-1.5 mt-1.5">
            <button
              v-for="option in alignOptions"
              :key="option.mode"
              type="button"
              class="option-button"
              :data-testid="`align-${option.mode}`"
              :disabled="!canEditGeometry"
              :title="canEditGeometry ? undefined : rotatedHint"
              @click="alignSelection(option.mode)"
            >{{ option.label }}</button>
          </div>
        </div>

        <div>
          <span class="col-label">Distribute</span>
          <div class="grid grid-cols-2 gap-1.5 mt-1.5">
            <button
              v-for="option in distributeOptions"
              :key="option.axis"
              type="button"
              class="option-button"
              :data-testid="`distribute-${option.axis}`"
              :disabled="!canEditGeometry || formFieldsStore.selectedFieldIds.length < 3"
              :title="canEditGeometry ? undefined : rotatedHint"
              @click="distributeSelection(option.axis)"
            >{{ option.label }}</button>
          </div>
          <p v-if="formFieldsStore.selectedFieldIds.length < 3" class="mt-1.5 text-micro text-faint">
            Needs three fields or more.
          </p>
        </div>

        <p class="text-mono text-muted">
          Drag any one of them to move them together, or use the arrow keys.
        </p>
      </div>
    </template>

    <template v-else-if="formFieldsStore.selectedField">
      <header class="panel-header">
        <FieldTypeIcon :type="formFieldsStore.selectedField.type" class="text-accent" />
        <h2 class="panel-title" :title="fieldLabel || fieldName">{{ fieldLabel || fieldName }}</h2>
        <!-- Duplicate (features/0048). A configured field is worth more than an
             empty one, so copying it is the cheapest way to build the next. -->
        <button type="button" class="icon-button" aria-label="Duplicate field" v-tooltip.bottom="'Duplicate'" data-testid="duplicate-field" @click="duplicateSelection()">
          <i class="pi pi-clone" />
        </button>
        <button type="button" class="icon-button icon-button-danger" aria-label="Remove field" v-tooltip.bottom="'Remove'" data-testid="remove-field" @click="deleteField">
          <i class="pi pi-trash" />
        </button>
        <button type="button" class="icon-button" aria-label="Close" @click="formFieldsStore.selectField(null)">
          <i class="pi pi-times" />
        </button>
      </header>

      <div class="panel-body">
        <div>
          <label for="field-label" class="col-label">Label</label>
          <input
            id="field-label"
            v-model="fieldLabel"
            type="text"
            placeholder="What the respondent reads"
            class="text-field"
            @input="updateField"
          />
        </div>

        <div>
          <label for="field-name" class="col-label">Name</label>
          <input
            id="field-name"
            v-model="fieldName"
            type="text"
            spellcheck="false"
            class="text-field font-mono !text-mono"
            @input="updateField"
          />
          <p class="mt-1.5 text-micro text-faint">Identifies the field inside the PDF.</p>
        </div>

        <div v-if="hasOptions">
          <span class="col-label">Options</span>
          <div class="flex flex-col gap-1.5 mt-1.5">
            <div v-for="(_, index) in fieldOptions" :key="index" class="flex items-center gap-1">
              <input
                v-model="fieldOptions[index]"
                type="text"
                :aria-label="`Option ${index + 1}`"
                :placeholder="`Option ${index + 1}`"
                class="text-field !mt-0"
                @input="updateField"
              />
              <button type="button" class="icon-button icon-button-danger" :aria-label="`Remove option ${index + 1}`" @click="removeOption(index)">
                <i class="pi pi-times" />
              </button>
            </div>
            <button type="button" class="flex items-center gap-2 h-8 px-1 text-meta text-accent hover:text-accent-pressed" @click="addOption">
              <i class="pi pi-plus text-[11px]" />
              Add option
            </button>
          </div>
        </div>

        <div class="h-px bg-surface-track" />

        <label class="flex items-center justify-between gap-3 cursor-pointer">
          <span>
            <span class="block text-body">Required</span>
            <span class="block text-micro text-faint">Blocks submission if empty</span>
          </span>
          <input v-model="fieldRequired" type="checkbox" role="switch" class="switch" @change="updateField" />
        </label>

        <label class="flex items-center justify-between gap-3 cursor-pointer">
          <span class="text-body">Visible border</span>
          <input v-model="fieldBorder" type="checkbox" role="switch" class="switch" @change="updateField" />
        </label>

        <!-- Pattern (features/0036). Only for the two types `useFormValidation`
             actually applies a pattern to; on a checkbox it would be inert. -->
        <div v-if="supportsPattern">
          <label for="field-pattern" class="col-label">Pattern</label>
          <input
            id="field-pattern"
            v-model="fieldPattern"
            type="text"
            placeholder="^[0-9]{5}$"
            spellcheck="false"
            autocapitalize="off"
            autocorrect="off"
            data-testid="field-pattern-input"
            class="text-field font-mono !text-mono"
            :class="{ '!border-danger': patternState === 'invalid' }"
            @input="onPatternInput"
          />

          <p v-if="patternState === 'checking'" class="mt-1.5 text-micro text-faint" data-testid="field-pattern-checking">
            Checking…
          </p>
          <p v-else-if="patternState === 'invalid'" class="mt-1.5 text-micro text-danger" data-testid="field-pattern-invalid">
            {{ patternReason }}
          </p>
          <p v-else-if="patternState === 'slow'" class="mt-1.5 text-micro text-limit" data-testid="field-pattern-slow">
            This pattern is valid, but too slow to check in a respondent's browser — they
            will not see live feedback for it. The server still enforces it on submit.
          </p>
          <p v-else class="mt-1.5 text-micro text-faint">Optional regular expression the answer must match.</p>
        </div>

        <div class="h-px bg-surface-track" />

        <div>
          <span class="col-label">Position</span>
          <dl class="grid grid-cols-2 gap-x-4 gap-y-1.5 mt-1.5">
            <div v-for="item in geometry" :key="item.label" class="flex items-baseline justify-between">
              <dt class="text-mono text-faint">{{ item.label }}</dt>
              <dd class="num text-mono">{{ item.value }}</dd>
            </div>
          </dl>
        </div>
      </div>

      <footer
        v-if="saveStatus !== 'idle'"
        class="flex items-center gap-1.5 h-8 px-4 border-t border-line text-micro"
        :class="saveStatus === 'error' ? 'text-danger' : 'text-faint'"
        role="status"
      >
        <i class="pi text-[10px]" :class="saveStatusIcon" />
        {{ saveStatusText }}
      </footer>
    </template>

    <!-- Nothing selected: the fields themselves, as the way to select one. -->
    <template v-else>
      <header class="panel-header">
        <h2 class="panel-title">Fields on the form</h2>
        <span class="num text-micro text-faint pr-1">{{ formFieldsStore.fields.length }}</span>
      </header>

      <ul v-if="formFieldsStore.fields.length > 0" class="flex-1 min-h-0 overflow-y-auto p-2">
        <li v-for="field in formFieldsStore.fields" :key="field.id">
          <button
            type="button"
            class="flex items-center gap-2.5 w-full h-control-sm px-2 rounded-input text-left text-body hover:bg-surface-sunken transition-colors"
            @click="openField(field)"
          >
            <FieldTypeIcon :type="field.type" class="text-muted" />
            <span class="flex-1 min-w-0 truncate">{{ field.label || field.name }}</span>
            <span v-if="field.required" class="text-micro text-faint">Required</span>
          </button>
        </li>
      </ul>
      <p v-else class="p-4 text-body text-muted">
        Pick a field type on the left, then click the page to place it.
      </p>
    </template>

    <!--
      Removing a field is the one control here that can touch collected data, so
      it asks (features/0044). It deliberately does **not** show a count: the
      number would have to be fetched before this opens, and the form is published
      - a submission can land while the author reads. The server counts inside the
      transaction that removes, and the toast afterwards reports what it found.
    -->
    <Dialog
      :visible="showRemoveConfirm"
      modal
      :closable="false"
      :draggable="false"
      :style="{ width: '420px' }"
      :pt="{ header: { class: 'hidden' } }"
      @update:visible="showRemoveConfirm = false"
    >
      <div class="pt-1" data-testid="remove-field-confirm">
        <div class="flex items-center justify-center w-8 h-8 rounded-input bg-danger-soft text-danger mb-3.5">
          <i class="pi pi-trash text-[15px]" />
        </div>

        <h2 class="text-section">Remove &ldquo;{{ pendingFieldName }}&rdquo;?</h2>

        <p class="mt-2 text-body text-muted">
          It stops appearing on the form straight away. Responses already collected
          through this field are kept: the field is archived rather than deleted, so
          its column stays in the responses table and in the CSV.
        </p>
      </div>

      <template #footer>
        <div class="flex items-center justify-end gap-2">
          <Button label="Cancel" text severity="secondary" @click="showRemoveConfirm = false" />
          <Button
            label="Remove field"
            severity="danger"
            data-testid="remove-field-confirmed"
            :loading="removing"
            @click="confirmRemoveField"
          />
        </div>
      </template>
    </Dialog>

    <!--
      Removing a whole selection (features/0050). Same rule as the single-field
      dialog above and the same reason it shows no answer count: the split between
      archived and deleted is the server's answer, taken inside the transaction
      that removes, and the form is published - a submission can land while the
      author reads this. What it does say is how many fields are going, because
      that is the number the author can check against what they selected.

      A sibling of the multi-selection branch rather than a child of it: the
      branch is `v-if`/`v-else-if`/`v-else` on the selection, and a dialog living
      inside one of them would disappear mid-request the moment the fields it is
      removing left the selection.
    -->
    <Dialog
      :visible="showRemoveSelectionConfirm"
      modal
      :closable="false"
      :draggable="false"
      :style="{ width: '420px' }"
      :pt="{ header: { class: 'hidden' } }"
      @update:visible="showRemoveSelectionConfirm = false"
    >
      <div class="pt-1" data-testid="remove-selection-confirm">
        <div class="flex items-center justify-center w-8 h-8 rounded-input bg-danger-soft text-danger mb-3.5">
          <i class="pi pi-trash text-[15px]" />
        </div>

        <h2 class="text-section">Remove {{ pendingSelectionCount }} fields?</h2>

        <p class="mt-2 text-body text-muted">
          They stop appearing on the form straight away. Responses already collected
          through them are kept: those fields are archived rather than deleted, so
          their columns stay in the responses table and in the CSV.
        </p>
      </div>

      <template #footer>
        <div class="flex items-center justify-end gap-2">
          <Button label="Cancel" text severity="secondary" @click="showRemoveSelectionConfirm = false" />
          <Button
            label="Remove fields"
            severity="danger"
            data-testid="remove-selection-confirmed"
            :loading="removingSelection"
            @click="confirmRemoveSelection"
          />
        </div>
      </template>
    </Dialog>
  </aside>
</template>

<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { usePatternAuthoring } from '@/composables/usePatternAuthoring'
import {
  useFormFieldsStore,
  cloneFields,
  createLocalFieldId,
  isLocalFieldId,
  type FormField
} from '@/stores/formFields.store'
import { useEditorStore } from '@/stores/editor.store'
import { useDocumentStore } from '@/stores/document.store'
import FieldTypeIcon from './FieldTypeIcon.vue'
import { useFieldEditing } from '@/composables/useFieldEditing'
import type { AlignMode, DistributeAxis } from '@/utils/fieldGeometry'
import { useToast } from 'primevue/usetoast'
import Dialog from 'primevue/dialog'
import Button from 'primevue/button'

const formFieldsStore = useFormFieldsStore()
const editorStore = useEditorStore()
const documentStore = useDocumentStore()
const toast = useToast()

/**
 * The set operations (features/0048). They live in `useFieldEditing` because the
 * keyboard reaches for the same three, and each of them is one undo entry.
 */
const { canEditGeometry, duplicateSelection, alignSelection, distributeSelection } = useFieldEditing()

const rotatedHint = 'Rotate the page back to upright to move these fields'

const alignOptions: Array<{ mode: AlignMode; label: string }> = [
  { mode: 'left', label: 'Left' },
  { mode: 'center-x', label: 'Centre' },
  { mode: 'right', label: 'Right' },
  { mode: 'top', label: 'Top' },
  { mode: 'center-y', label: 'Middle' },
  { mode: 'bottom', label: 'Bottom' }
]

const distributeOptions: Array<{ axis: DistributeAxis; label: string }> = [
  { axis: 'horizontal', label: 'Horizontally' },
  { axis: 'vertical', label: 'Vertically' }
]

// Local form state
const fieldName = ref('')
const fieldLabel = ref('')
const fieldRequired = ref(false)
const fieldBorder = ref(true)
const fieldOptions = ref<string[]>([])

// Save status tracking
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'
const saveStatus = ref<SaveStatus>('idle')
let statusTimeout: ReturnType<typeof setTimeout> | null = null

const saveStatusText = computed(() => {
  switch (saveStatus.value) {
    case 'saving': return 'Saving…'
    case 'saved': return 'Saved'
    case 'error': return 'Could not save'
    default: return ''
  }
})

// Debounce timer for auto-save
let saveTimeout: ReturnType<typeof setTimeout> | null = null

/**
 * The pattern (features/0036).
 *
 * It is the one property in this panel that cannot simply call `updateField`
 * on every keystroke. A pattern is invalid for most of the time somebody is
 * typing one — `^(a`, `[0-9` — and `pattern` is validated inside
 * `createFieldSchema`, so an invalid one fails the **whole** bulk save and
 * takes every other unsaved edit on the form with it. So it is checked first
 * and only reaches the store once it is storable.
 */
const fieldPattern = ref('')
const { state: patternState, reason: patternReason, check: checkPattern, reset: resetPattern } =
  usePatternAuthoring()

/** The two types `useFormValidation` applies a pattern to. */
const supportsPattern = computed(() => {
  const type = formFieldsStore.selectedField?.type
  return type === 'text' || type === 'textarea'
})

let patternTimeout: ReturnType<typeof setTimeout> | null = null
/** Which field the panel is currently showing, so the watcher can tell a real
 * selection change from the object being replaced by an edit. */
let lastFieldId: string | null = null

function onPatternInput() {
  if (patternTimeout) clearTimeout(patternTimeout)

  // Debounced separately from the save below, because this one asks the server
  // a question and probes a worker; it must not run per keystroke.
  patternTimeout = setTimeout(async () => {
    patternTimeout = null
    const storable = await checkPattern(fieldPattern.value)
    // `storable` is true for `slow` as well as `ok`: slow is a warning the
    // author may accept, not a refusal.
    if (storable) applyPattern()
  }, 400)
}

/** Writes the pattern to the field, dropping `validation` when it holds nothing. */
function applyPattern() {
  const field = formFieldsStore.selectedField
  if (!field) return

  const pattern = fieldPattern.value.trim()
  const rest = { ...field.validation }
  delete rest.pattern

  const validation = pattern ? { ...rest, pattern } : rest

  formFieldsStore.updateField(field.id, {
    // An empty object would still be truthy; the store drops it on save, but
    // keeping `undefined` here means the field never carries an empty rule.
    validation: Object.keys(validation).length > 0 ? validation : undefined
  })

  scheduleSave()
}

// Watch for selected field changes
watch(() => formFieldsStore.selectedField, (field) => {
  // Cancel pending save when switching fields
  if (saveTimeout) {
    clearTimeout(saveTimeout)
    saveTimeout = null
  }

  // **Only when a different field is selected**, not on every change to the
  // current one. `store.updateField` replaces the field object, so the
  // `selectedField` computed hands back a new reference and this watcher fires
  // again — writing a pattern would therefore clear the warning it had just
  // produced. Keying the reset on the id is what stops that.
  const changedField = field?.id !== lastFieldId
  lastFieldId = field?.id ?? null

  if (changedField) {
    if (patternTimeout) {
      clearTimeout(patternTimeout)
      patternTimeout = null
    }
    // Drop any in-flight verdict, or the previous field's error lands on this one.
    resetPattern()
  }

  if (field) {
    fieldName.value = field.name
    fieldLabel.value = field.label
    fieldRequired.value = field.required
    fieldBorder.value = field.border
    fieldOptions.value = field.options ? [...field.options] : []
    if (changedField) fieldPattern.value = field.validation?.pattern ?? ''
  }
}, { immediate: true })

const hasOptions = computed(() => {
  const type = formFieldsStore.selectedField?.type
  return type === 'radio' || type === 'dropdown'
})

const saveStatusIcon = computed(() => ({
  idle: '',
  saving: 'pi-spin pi-spinner',
  saved: 'pi-check',
  error: 'pi-exclamation-triangle'
}[saveStatus.value]))

const geometry = computed(() => {
  const position = formFieldsStore.selectedField?.position
  if (!position) return []
  return [
    { label: 'X', value: Math.round(position.x) },
    { label: 'Y', value: Math.round(position.y) },
    { label: 'W', value: Math.round(position.width) },
    { label: 'H', value: Math.round(position.height) }
  ]
})

// The list covers every page, so opening a field goes to the page it is on.
// Selecting one that is not on screen would look like nothing happened.
const openField = (field: FormField) => {
  if (documentStore.activeDocument?.currentPage !== field.position.page) {
    documentStore.setCurrentPage(field.position.page)
  }
  formFieldsStore.selectField(field.id)
}

const updateField = () => {
  if (!formFieldsStore.selectedField) return

  const fieldId = formFieldsStore.selectedField.id

  // Update local state immediately for responsive UI
  formFieldsStore.updateField(fieldId, {
    name: fieldName.value,
    label: fieldLabel.value,
    required: fieldRequired.value,
    border: fieldBorder.value,
    options: hasOptions.value ? fieldOptions.value.filter(o => o.trim()) : undefined
  })

  scheduleSave()
}

/**
 * The debounced save, shared by `updateField` and by the pattern input
 * (features/0036) — extracted rather than duplicated so both go through one
 * path and one status indicator.
 */
function scheduleSave() {
  const field = formFieldsStore.selectedField
  if (!field) return
  const fieldId = field.id

  // Clear previous status timeout
  if (statusTimeout) {
    clearTimeout(statusTimeout)
    statusTimeout = null
  }

  // Show saving status immediately
  saveStatus.value = 'saving'

  // Debounce server save (wait 1 second after last change)
  if (saveTimeout) {
    clearTimeout(saveTimeout)
  }

  saveTimeout = setTimeout(async () => {
    try {
      await formFieldsStore.saveField(fieldId)
      saveStatus.value = 'saved'

      // Hide "saved" message after 2 seconds
      statusTimeout = setTimeout(() => {
        saveStatus.value = 'idle'
      }, 2000)
    } catch (error) {
      console.error('Failed to save field:', error)
      saveStatus.value = 'error'

      toast.add({
        severity: 'error',
        summary: 'Could not save',
        detail: 'The field was not saved. Try again.',
        life: 3000
      })

      // Hide error status after 3 seconds
      statusTimeout = setTimeout(() => {
        saveStatus.value = 'idle'
      }, 3000)
    }
  }, 1000)
}

const addOption = () => {
  fieldOptions.value.push('')
  updateField()
}

const removeOption = (index: number) => {
  fieldOptions.value.splice(index, 1)
  updateField()
}

const showRemoveConfirm = ref(false)
const removing = ref(false)

const pendingFieldName = computed(() => {
  const field = formFieldsStore.selectedField
  return field ? (field.label || field.name) : ''
})

const deleteField = () => {
  if (!formFieldsStore.selectedField) return
  showRemoveConfirm.value = true
}

/**
 * Makes a removal undoable — or deliberately does not.
 *
 * The bulk save rejects the **whole** payload if it carries an id that is not a
 * live field of the form, so what may go back on the undo stack depends on what
 * the server actually did (features/0047):
 *
 * - **archived** — the field held responses, so its row is still there under
 *   `deletedAt` and its id is not live. Nothing is recorded, and the way back is
 *   the rail's Restore, which returns the row with its answers attached
 *   (features/0045). Every older entry forgets the field too, or undoing past
 *   this point would send the archived id and `400` the entire save.
 * - **hard-deleted** — the field held nothing, so there are no answers to orphan
 *   and it may come back as a **new local field**. Its dead id is rewritten
 *   everywhere on the stack, not just in this entry.
 * - **never saved** — a local id, gone from the browser only, and it returns
 *   exactly as it was.
 */
const recordRemovalForUndo = (
  field: FormField,
  fieldsBeforeRemoval: FormField[],
  removedIndex: number,
  archived: boolean
) => {
  if (archived) {
    editorStore.forgetFieldId(field.id, null)
    return
  }

  const revivedId = isLocalFieldId(field.id) ? field.id : createLocalFieldId()

  if (revivedId !== field.id) editorStore.forgetFieldId(field.id, revivedId)

  const restored = fieldsBeforeRemoval.map(f =>
    f.id === field.id ? { ...f, id: revivedId } : f
  )

  editorStore.pushFieldsUndo(
    restored,
    removedIndex === -1 ? null : revivedId,
    'Field removed'
  )
}

const showRemoveSelectionConfirm = ref(false)
const removingSelection = ref(false)

/**
 * How many fields the open dialog is about.
 *
 * Frozen when it opens rather than read live: the request empties the selection
 * as it succeeds, and a heading that counts down to "Remove 0 fields?" while the
 * button spins is the dialog telling the author the wrong thing at the worst
 * moment.
 */
const pendingSelectionCount = ref(0)

watch(showRemoveSelectionConfirm, open => {
  if (open) pendingSelectionCount.value = formFieldsStore.selectedFieldIds.length
})

/**
 * Removing a whole selection, as one undo entry (features/0050).
 *
 * The rule per field is `recordRemovalForUndo`'s, unchanged - it is what keeps
 * the undo stack from carrying an id the bulk save will reject - but it has to
 * be applied to the whole set **before** anything is pushed, because one gesture
 * is one entry:
 *
 * - **archived** fields cannot come back locally at all. They are dropped from
 *   the restored list and every older entry forgets their id, or undoing past
 *   this point would send an archived id and `400` the entire save.
 * - **hard-deleted** and never-saved fields come back as new local fields, with
 *   their dead ids rewritten across the stack.
 *
 * Getting this wrong fails far from where it is caused: the bulk save rejects
 * the **whole** payload over one dead id, so every later save of the form fails
 * until the page is reloaded.
 */
const confirmRemoveSelection = async () => {
  // A second press while the first request is in flight would send the same ids
  // twice — the second one arrives after the fields are gone and `400`s the
  // whole thing, on top of a second undo entry for one gesture.
  if (removingSelection.value) return

  const ids = [...formFieldsStore.selectedFieldIds]
  if (ids.length === 0) return

  const fieldsBeforeRemoval = cloneFields(formFieldsStore.fields)
  removingSelection.value = true

  try {
    const result = await formFieldsStore.deleteFieldsFromServer(ids)
    showRemoveSelectionConfirm.value = false
    if (!result) return

    const archivedIds = new Set(result.archived.map(f => f.id))

    // One pass over the list as it was: archived fields leave it, everything
    // else stays under a fresh local id.
    const idSwaps = new Map<string, string>()
    for (const id of ids) {
      if (archivedIds.has(id)) continue
      idSwaps.set(id, isLocalFieldId(id) ? id : createLocalFieldId())
    }

    for (const id of archivedIds) editorStore.forgetFieldId(id, null)
    for (const [dead, revived] of idSwaps) {
      if (dead !== revived) editorStore.forgetFieldId(dead, revived)
    }

    const restored = fieldsBeforeRemoval
      .filter(f => !archivedIds.has(f.id))
      .map(f => (idSwaps.has(f.id) ? { ...f, id: idSwaps.get(f.id)! } : f))

    editorStore.pushFieldsUndo(restored, null, `${ids.length} fields removed`)

    const kept = result.archived.reduce((total, f) => total + f.answerCount, 0)
    const removedCount = result.deleted.length + result.localOnly.length
    const archivedCount = result.archived.length

    // One message for a mixed outcome, because the author performed one action.
    const parts: string[] = []
    if (removedCount > 0) parts.push(`${removedCount} removed`)
    if (archivedCount > 0) {
      parts.push(
        kept > 0
          ? `${archivedCount} archived, keeping ${kept} ${kept === 1 ? 'response' : 'responses'}`
          : `${archivedCount} archived`
      )
    }

    toast.add({
      severity: 'success',
      summary: 'Fields removed',
      detail: `${parts.join(' · ')}.`,
      life: 5000
    })
  } catch (error) {
    console.error('Failed to remove the selected fields:', error)

    toast.add({
      severity: 'error',
      summary: 'Could not remove the fields',
      // One transaction on the server, so this is the truth rather than a hope.
      detail: 'Nothing was changed. Please try again.',
      life: 4000
    })
  } finally {
    removingSelection.value = false
  }
}

const confirmRemoveField = async () => {
  const field = formFieldsStore.selectedField
  if (!field) return

  const fieldName = field.label || field.name
  // Captured before the deletion, because the entry is built from the list as
  // it was — with the removed field put back at the index it held.
  const fieldsBeforeRemoval = cloneFields(formFieldsStore.fields)
  const removedIndex = formFieldsStore.fields.findIndex(f => f.id === field.id)
  removing.value = true

  try {
    // Which of the two happened is the server's answer, not a guess: a field
    // holding responses is archived and one holding none is deleted
    // (features/0044). A field that was never saved has no server row at all,
    // and the store returns nothing for it.
    const result = await formFieldsStore.deleteFieldFromServer(field.id)
    showRemoveConfirm.value = false

    recordRemovalForUndo(field, fieldsBeforeRemoval, removedIndex, result?.archived === true)

    const kept = result?.answerCount ?? 0

    toast.add({
      severity: 'success',
      summary: result?.archived ? 'Field archived' : 'Field removed',
      detail: result?.archived
        ? `“${fieldName}” no longer appears on the form. ${kept > 0 ? `${kept} ${kept === 1 ? 'response is' : 'responses are'} kept.` : 'Answers from anyone filling it in now are kept.'}`
        : `“${fieldName}” was removed. It had collected no responses.`,
      life: 4000
    })
  } catch (error) {
    console.error('Failed to remove field:', error)

    toast.add({
      severity: 'error',
      summary: 'Could not remove the field',
      detail: 'Nothing was changed. Please try again.',
      life: 4000
    })
  } finally {
    removing.value = false
  }
}
</script>

<style scoped>
.panel-header {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 44px;
  flex-shrink: 0;
  padding: 0 10px 0 16px;
  border-bottom: 1px solid theme('colors.line.DEFAULT');
}

.panel-title {
  flex: 1;
  min-width: 0;
  padding-left: 4px;
  font-size: 13.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.panel-title:first-child {
  padding-left: 0;
}

.panel-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
}

.icon-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 6px;
  color: theme('colors.faint');
  transition: background-color 0.15s, color 0.15s;
}

.icon-button i {
  font-size: 12px;
}

.icon-button:hover {
  background: theme('colors.surface.sunken');
  color: theme('colors.ink');
}

.icon-button-danger:hover {
  background: theme('colors.danger.soft');
  color: theme('colors.danger.DEFAULT');
}

.text-field {
  width: 100%;
  height: 34px;
  margin-top: 6px;
  padding: 0 10px;
  border: 1px solid theme('colors.line.strong');
  border-radius: 6px;
  background: theme('colors.surface.DEFAULT');
  font-size: 13px;
  outline: none;
}

.text-field::placeholder {
  color: theme('colors.disabled');
}

.option-button {
  height: 32px;
  border: 1px solid theme('colors.line.DEFAULT');
  border-radius: 6px;
  font-size: 12.5px;
  transition: border-color 0.15s;
}

.option-button:hover:not(:disabled) {
  border-color: theme('colors.line.strong');
  background: theme('colors.surface.subtle');
}

.option-button:disabled {
  color: theme('colors.disabled');
}

.text-field:focus {
  border-color: theme('colors.accent.DEFAULT');
  box-shadow: theme('boxShadow.focus');
}

.icon-button:focus-visible,
.option-button:focus-visible,
.switch:focus-visible {
  outline: none;
  box-shadow: theme('boxShadow.focus');
}

.switch {
  appearance: none;
  position: relative;
  width: 34px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 999px;
  background: theme('colors.line.strong');
  cursor: pointer;
  transition: background-color 0.15s;
}

.switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.15s;
}

.switch:checked {
  background: theme('colors.accent.DEFAULT');
}

.switch:checked::after {
  transform: translateX(14px);
}
</style>
