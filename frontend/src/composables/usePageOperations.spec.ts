import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { PDFDocument } from 'pdf-lib'
import { usePageOperations } from './usePageOperations'
import { useDocumentStore } from '@/stores/document.store'
import { useEditorStore } from '@/stores/editor.store'

async function openPdf(pages: number, currentPage = 1) {
  const pdf = await PDFDocument.create()
  for (let i = 0; i < pages; i++) pdf.addPage()
  const bytes = await pdf.save()
  const store = useDocumentStore()
  store.documents = [{
    id: 'doc', name: 'a.pdf', numPages: pages, currentPage,
    arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  } as never]
  store.activeDocumentId = 'doc'
  return store
}

const pageCount = async (store: ReturnType<typeof useDocumentStore>) =>
  (await PDFDocument.load(store.activeDocument!.arrayBuffer!)).getPageCount()

describe('usePageOperations', () => {
  beforeEach(() => setActivePinia(createPinia()))

  // It used to change the bytes and tell nobody, so leaving lost the page.
  it('adds a page, marks the document as edited and can be undone', async () => {
    const store = await openPdf(1)
    await usePageOperations().addBlankPage()

    expect(await pageCount(store)).toBe(2)
    expect(store.hasUnsavedEdits).toBe(true)
    expect(useEditorStore().canUndo).toBe(true)
  })

  it('removes the current page and steps back to the one before it', async () => {
    const store = await openPdf(3, 3)
    await usePageOperations().deleteCurrentPage()

    expect(await pageCount(store)).toBe(2)
    expect(store.activeDocument!.currentPage).toBe(2)
    expect(store.hasUnsavedEdits).toBe(true)
  })

  it('never removes the only page', async () => {
    const store = await openPdf(1)
    const { canDeletePage, deleteCurrentPage } = usePageOperations()
    await deleteCurrentPage()

    expect(canDeletePage.value).toBe(false)
    expect(await pageCount(store)).toBe(1)
    expect(store.hasUnsavedEdits).toBe(false)
  })
})
