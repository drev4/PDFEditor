<template>
  <!-- The document's own bar: what it is called, whether it is saved, and the
       two things to do with it. -->
  <div class="contents">
    <div class="flex items-center gap-2 min-w-0 flex-grow">
      <input
        v-if="currentForm"
        v-model="title"
        type="text"
        class="title-input"
        aria-label="Form title"
        data-testid="form-title-input"
        @blur="commitTitle"
        @keydown.enter="($event.target as HTMLInputElement).blur()"
        @keydown.escape="cancelTitle"
      />
      <span v-else class="px-1.5 text-base font-medium truncate" data-testid="document-name">
        {{ documentName }}
      </span>

      <span
        v-if="currentForm"
        class="pill hidden md:inline-flex flex-shrink-0"
        :class="isPublished ? 'bg-published-soft text-published' : 'bg-neutral-soft text-neutral'"
        data-testid="form-status"
      >
        <span class="pill-dot" :class="isPublished ? 'bg-published' : isClosed ? 'bg-danger' : 'bg-faint'" />
        {{ isPublished ? 'Published' : isClosed ? 'Closed' : 'Draft' }}
      </span>

      <span
        class="hidden sm:inline text-mono whitespace-nowrap flex-shrink-0"
        :class="hasUnsavedWork ? 'text-limit' : 'text-faint'"
        role="status"
        data-testid="save-state"
      >
        {{ saving ? 'Saving…' : hasUnsavedWork ? 'Unsaved changes' : 'Saved' }}
      </span>
    </div>

    <button
      type="button"
      class="bar-button"
      aria-label="Download PDF"
      v-tooltip.bottom="'Download PDF'"
      data-testid="download-pdf-button"
      @click="downloadPDF"
    >
      <i class="pi pi-download text-[13px]" />
    </button>

    <!-- One accent at a time: Save while there is something to lose, Publish
         once there is not. -->
    <button
      type="button"
      class="bar-button"
      :class="{ 'bar-button-primary': hasUnsavedWork }"
      data-testid="save-button"
      :disabled="saving || !hasUnsavedWork"
      @click="save"
    >
      <i v-if="saving" class="pi pi-spin pi-spinner text-[12px]" />
      <span>Save</span>
    </button>

    <button
      type="button"
      class="bar-button"
      :class="{ 'bar-button-primary': !hasUnsavedWork }"
      data-testid="share-button"
      :disabled="!currentForm?.pdfUrl"
      v-tooltip.bottom="currentForm?.pdfUrl ? undefined : 'Save the form first'"
      @click="shareVisible = true"
    >
      {{ isPublished ? 'Share' : 'Publish' }}
    </button>

    <ShareFormModal
      v-model:visible="shareVisible"
      :form="currentForm"
      @publish="setStatus($event, 'published')"
      @unpublish="setStatus($event, 'draft')"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useToast } from 'primevue/usetoast'
import { ApiError } from '@/services/api'
import { useDocumentStore } from '@/stores/document.store'
import { useFormsStore } from '@/stores/forms.store'
import { useDownloadPDF } from '@/composables/useDownloadPDF'
import { useEditorSave } from '@/composables/useEditorSave'
import ShareFormModal from '@/components/forms/ShareFormModal.vue'

const documentStore = useDocumentStore()
const formsStore = useFormsStore()
const toast = useToast()
const { downloadPDF } = useDownloadPDF()
const { saving, currentForm, hasUnsavedWork, save } = useEditorSave()

const shareVisible = ref(false)

const documentName = computed(() => documentStore.activeDocument?.name.replace(/\.pdf$/i, '') ?? '')
const isPublished = computed(() => currentForm.value?.status === 'published')
const isClosed = computed(() => currentForm.value?.status === 'closed')

/* The title saves on its own: it is the form's name, not part of the document. */
const title = ref('')
watch(() => currentForm.value?.title, value => { title.value = value ?? '' }, { immediate: true })

const cancelTitle = (event: KeyboardEvent) => {
  title.value = currentForm.value?.title ?? ''
  ;(event.target as HTMLInputElement).blur()
}

const commitTitle = async () => {
  const form = currentForm.value
  if (!form) return

  const wanted = title.value.trim()
  if (!wanted || wanted === form.title) {
    title.value = form.title
    return
  }

  try {
    await formsStore.updateForm(form.id, { title: wanted })
  } catch (error) {
    title.value = form.title
    toast.add({
      severity: 'error',
      summary: 'Could not rename the form',
      detail: error instanceof Error ? error.message : 'The name was not changed.',
      life: 4000
    })
  }
}

const setStatus = async (formId: string, status: 'published' | 'draft') => {
  try {
    await formsStore.updateFormStatus(formId, status)
    toast.add({
      severity: 'success',
      summary: status === 'published' ? 'Form published' : 'Form unpublished',
      detail: status === 'published' ? 'It is accepting responses.' : 'It no longer accepts responses.',
      life: 3000
    })
  } catch (error) {
    // A 402 is the plan refusing, not the publish breaking — so it is not logged
    // as an error and does not say "failed". The editor gets the server's sentence.
    const isLimit = error instanceof ApiError && error.status === 402
    if (!isLimit) console.error('Error changing the form status:', error)
    toast.add({
      severity: isLimit ? 'warn' : 'error',
      summary: isLimit ? 'Plan limit reached' : 'Could not change the status',
      detail: isLimit ? (error as ApiError).message : 'Nothing was changed. Try again.',
      life: 6000
    })
  }
}
</script>

<style scoped>
.title-input {
  min-width: 0;
  width: 100%;
  max-width: 320px;
  height: 30px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  font-size: 14px;
  font-weight: 500;
  text-overflow: ellipsis;
  outline: none;
}

@supports (field-sizing: content) {
  .title-input {
    field-sizing: content;
    width: auto;
  }
}

.title-input:hover {
  border-color: theme('colors.line.DEFAULT');
}

.title-input:focus {
  border-color: theme('colors.accent.DEFAULT');
  box-shadow: theme('boxShadow.focus');
}

.bar-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid theme('colors.line.DEFAULT');
  border-radius: 7px;
  font-size: 13px;
  font-weight: 500;
  color: theme('colors.ink');
  flex-shrink: 0;
  transition: background-color 0.15s;
}

.bar-button:hover:not(:disabled) {
  background: theme('colors.surface.sunken');
}

.bar-button:focus-visible {
  outline: none;
  box-shadow: theme('boxShadow.focus');
}

.bar-button:disabled {
  color: theme('colors.disabled');
}

.bar-button-primary:not(:disabled) {
  border-color: theme('colors.accent.DEFAULT');
  background: theme('colors.accent.DEFAULT');
  color: #ffffff;
}

.bar-button-primary:hover:not(:disabled) {
  background: theme('colors.accent.pressed');
}
</style>
