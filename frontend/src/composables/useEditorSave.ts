import { computed, ref } from 'vue'
import { useToast } from 'primevue/usetoast'
import { useDocumentStore } from '@/stores/document.store'
import { useFormFieldsStore } from '@/stores/formFields.store'
import { useFormsStore } from '@/stores/forms.store'
import { useFormManagement } from '@/composables/useFormManagement'

/**
 * The editor's one Save, and the one answer to "is there anything to save?".
 *
 * Field geometry and document bytes are written by different calls, but they
 * are one decision to the author, so nothing outside this file tells them apart.
 */
export function useEditorSave() {
  const documentStore = useDocumentStore()
  const formFieldsStore = useFormFieldsStore()
  const formsStore = useFormsStore()
  const formManagement = useFormManagement()
  const toast = useToast()

  const saving = ref(false)

  /**
   * The open form. Matched by id rather than read from `formsStore.currentForm`
   * alone: placing the first field creates the form without setting that, and
   * closing an editor session does not clear it, so on its own it can be null or
   * somebody else's.
   */
  const currentForm = computed(() => {
    const id = formFieldsStore.currentFormId
    if (!id) return null
    if (formsStore.currentForm?.id === id) return formsStore.currentForm
    return formsStore.forms.find(form => form.id === id) ?? null
  })

  const hasUnsavedWork = computed(
    () => !!documentStore.activeDocument && (
      !formFieldsStore.currentFormId ||
      documentStore.hasUnsavedEdits ||
      formFieldsStore.hasUnsavedChanges
    )
  )

  async function save(): Promise<boolean> {
    if (!documentStore.activeDocument || saving.value) return false

    saving.value = true
    try {
      if (!formFieldsStore.currentFormId) {
        // Uploads the document as it is now, edits included, and saves whatever
        // fields were extracted from it.
        await formManagement.createFormForCurrentDocument()
        // It may have been under way already, from placing the first field.
        if (formFieldsStore.hasUnsavedChanges) await formFieldsStore.saveAllFields()
      } else {
        // An empty list is only sent when the author emptied it. Sending it for a
        // form whose fields merely failed to load would read as "remove them all".
        if (formFieldsStore.fields.length > 0 || formFieldsStore.hasUnsavedChanges) {
          await formFieldsStore.saveAllFields()
        }

        // The order matters. Saving the fields embeds them into the PDF on the
        // server, so the document bytes have to go up afterwards or the upload
        // would overwrite that with the browser's copy, which has no AcroForm.
        // A form with no PDF at all gets one here too: it cannot be shared
        // without it.
        if (documentStore.hasUnsavedEdits || (currentForm.value && !currentForm.value.pdfUrl)) {
          await formManagement.persistEditedDocument()
        }
      }

      toast.add({ severity: 'success', summary: 'Saved', life: 2000 })
      reportArchived()
      return true
    } catch (error) {
      console.error('Error saving the form:', error)
      toast.add({
        severity: 'error',
        summary: 'Could not save',
        detail: error instanceof Error ? error.message : 'Your changes are still here. Try again.',
        life: 6000
      })
      return false
    } finally {
      saving.value = false
    }
  }

  // A deleted field that already held responses is archived rather than
  // destroyed. Say so, instead of leaving the author to wonder where the data
  // went or why the field vanished from the editor but not from the export.
  function reportArchived() {
    const count = formFieldsStore.archivedFieldIds.length
    if (count === 0) return

    toast.add({
      severity: 'info',
      summary: 'Responses kept',
      detail: `${count} deleted field${count !== 1 ? 's' : ''} had responses. `
        + 'They were removed from the form but their answers are still in your responses and CSV export.',
      life: 8000
    })
    formFieldsStore.clearArchivedFieldIds()
  }

  return { saving, currentForm, hasUnsavedWork, save }
}
