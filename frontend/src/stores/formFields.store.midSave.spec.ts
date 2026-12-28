import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useFormFieldsStore } from './formFields.store'
import { useEditorStore } from './editor.store'
import { fieldsService } from '@/services/fields'

vi.mock('@/services/fields', () => ({ fieldsService: { bulkSave: vi.fn(), listArchived: vi.fn() } }))

const SERVER_ID = '11111111-1111-4111-8111-111111111111'

/**
 * A save takes as long as the network does, and the author keeps working.
 * The answer used to replace the whole list and clear the dirty flag, so
 * whatever was done meanwhile was undone and reported as saved.
 */
describe('editing while a save is on its way', () => {
  let answer: () => void

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(fieldsService.bulkSave).mockImplementation((_formId, payload) => {
      // Serialised as the request is: what is changed later is not in it.
      const sent = JSON.parse(JSON.stringify(payload))
      return new Promise(resolve => {
        answer = () => resolve({
          fields: sent.map((f: object) => ({ id: SERVER_ID, ...f })), archived: []
        } as never)
      })
    })
  })

  function place(store: ReturnType<typeof useFormFieldsStore>, name = 'text_1') {
    return store.addField({
      type: 'text', name, label: name, required: false,
      position: { x: 10, y: 10, width: 100, height: 30, page: 1 }
    })
  }

  it('keeps a move made meanwhile, and still reports it as unsaved', async () => {
    const store = useFormFieldsStore()
    store.setCurrentForm('form-1')
    const { id } = place(store)
    const saving = store.saveAllFields()
    store.moveField(id, 200, 90)
    store.markDirty()
    answer()
    await saving

    expect(store.fields).toHaveLength(1)
    expect(store.fields[0]!.id).toBe(SERVER_ID)
    expect(store.fields[0]!.position).toMatchObject({ x: 200, y: 90 })
    expect(store.hasUnsavedChanges).toBe(true)
  })

  it('lets a drag that started before the answer finish after it', async () => {
    const store = useFormFieldsStore()
    store.setCurrentForm('form-1')
    const { id } = place(store)
    const saving = store.saveAllFields()
    answer()
    await saving
    // The gesture still holds the id the field had when it began.
    store.moveField(id, 200, 90)

    expect(store.fields[0]!.position).toMatchObject({ x: 200, y: 90 })
  })

  it('keeps a field added meanwhile and does not bring back one removed', async () => {
    const store = useFormFieldsStore()
    store.setCurrentForm('form-1')
    const { id } = place(store)
    const saving = store.saveAllFields()
    place(store, 'text_2')
    store.deleteField(id)
    answer()
    await saving

    expect(store.fields.map(f => f.name)).toEqual(['text_2'])
    expect(store.hasUnsavedChanges).toBe(true)
  })

  it('keeps the selection when nothing else changed', async () => {
    const store = useFormFieldsStore()
    store.setCurrentForm('form-1')
    place(store)
    store.markDirty()
    const saving = store.saveAllFields()
    answer()
    await saving

    expect(store.selectedFieldId).toBe(SERVER_ID)
    expect(store.hasUnsavedChanges).toBe(false)
  })

  it('undoes to the saved row, not to a second copy of it', async () => {
    const store = useFormFieldsStore()
    const editor = useEditorStore()
    store.setCurrentForm('form-1')
    const { id } = place(store)
    const saving = store.saveAllFields()
    editor.pushFieldsUndo(store.fields, id, 'Field moved')
    store.moveField(id, 200, 90)
    store.markDirty()
    answer()
    await saving
    editor.undoLastEdit()

    expect(store.fields[0]).toMatchObject({ id: SERVER_ID, position: { x: 10, y: 10 } })
  })

  it('ignores the answer when another form has been opened', async () => {
    const store = useFormFieldsStore()
    store.setCurrentForm('form-1')
    place(store)
    const saving = store.saveAllFields()
    store.clearFields()
    store.setCurrentForm('form-2')
    answer()
    await saving

    expect(store.fields).toEqual([])
  })
})
