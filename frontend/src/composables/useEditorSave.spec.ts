import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useEditorSave } from './useEditorSave'
import { useDocumentStore } from '@/stores/document.store'
import { useFormFieldsStore } from '@/stores/formFields.store'
import { useFormsStore } from '@/stores/forms.store'

const management = vi.hoisted(() => ({
  createFormForCurrentDocument: vi.fn(),
  persistEditedDocument: vi.fn()
}))
const toastAdd = vi.hoisted(() => vi.fn())

vi.mock('@/composables/useFormManagement', () => ({ useFormManagement: () => management }))
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAdd }) }))

const field = { id: 'field-1', type: 'text', name: 'a', label: 'A', position: { page: 1 } }

function openDocument(formId: string | null, pdfUrl: string | null = '/uploads/pdfs/a.pdf') {
  const documentStore = useDocumentStore()
  documentStore.documents = [{ id: 'doc', name: 'a.pdf', numPages: 1, currentPage: 1 } as never]
  documentStore.activeDocumentId = 'doc'
  const fieldsStore = useFormFieldsStore()
  fieldsStore.currentFormId = formId
  const formsStore = useFormsStore()
  if (formId) formsStore.forms = [{ id: formId, title: 'A', status: 'draft', pdfUrl } as never]
  const saveFields = vi.spyOn(fieldsStore, 'saveAllFields').mockResolvedValue([])
  return { documentStore, fieldsStore, formsStore, saveFields }
}

describe('useEditorSave', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('treats a document with no form as unsaved, and saving creates the form', async () => {
    const { saveFields } = openDocument(null)
    const { hasUnsavedWork, save } = useEditorSave()

    expect(hasUnsavedWork.value).toBe(true)
    await expect(save()).resolves.toBe(true)
    expect(management.createFormForCurrentDocument).toHaveBeenCalledTimes(1)
    expect(saveFields).not.toHaveBeenCalled()
  })

  it('uploads the document after the fields, never before', async () => {
    const { documentStore, fieldsStore, saveFields } = openDocument('form-1')
    fieldsStore.fields = [field as never]
    documentStore.markEdited()

    await useEditorSave().save()

    expect(saveFields.mock.invocationCallOrder[0]!)
      .toBeLessThan(management.persistEditedDocument.mock.invocationCallOrder[0]!)
  })

  it('does not send an empty field list nobody emptied', async () => {
    const { documentStore, saveFields } = openDocument('form-1')
    documentStore.markEdited()

    await useEditorSave().save()

    expect(saveFields).not.toHaveBeenCalled()
    expect(management.persistEditedDocument).toHaveBeenCalledTimes(1)
  })

  it('finds the form by id, not whichever form was opened last', () => {
    const { formsStore } = openDocument('form-1')
    formsStore.currentForm = { id: 'another-form', title: 'Other' } as never

    expect(useEditorSave().currentForm.value?.id).toBe('form-1')
  })

  it('reports a failed save and leaves the work marked as unsaved', async () => {
    const { fieldsStore, saveFields } = openDocument('form-1')
    fieldsStore.fields = [field as never]
    fieldsStore.hasUnsavedChanges = true
    saveFields.mockRejectedValue(new Error('offline'))
    const { hasUnsavedWork, save, saving } = useEditorSave()

    await expect(save()).resolves.toBe(false)
    expect(hasUnsavedWork.value).toBe(true)
    expect(saving.value).toBe(false)
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'offline' }))
  })
})
