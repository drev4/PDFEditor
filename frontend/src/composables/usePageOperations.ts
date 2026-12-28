import { computed } from 'vue'
import { PDFDocument } from 'pdf-lib'
import { useDocumentStore } from '@/stores/document.store'
import { useEditorStore } from '@/stores/editor.store'

/** Adding and removing pages of the open document. Both are undoable. */
export function usePageOperations() {
  const documentStore = useDocumentStore()
  const editorStore = useEditorStore()

  const canDeletePage = computed(() => (documentStore.activeDocument?.numPages ?? 0) > 1)

  async function edit(label: string, change: (pdfDoc: PDFDocument) => void) {
    const document = documentStore.activeDocument
    if (!document?.arrayBuffer) return false

    try {
      const before = document.arrayBuffer
      const pdfDoc = await PDFDocument.load(before, { ignoreEncryption: true })
      change(pdfDoc)

      const bytes = await pdfDoc.save()
      // Saving a snapshot *is* pushing the undo entry (features/0047), so it
      // waits until there is a change to undo.
      editorStore.saveSnapshot(document.id, before, label)
      // An exact-length copy: pdf-lib may hand back a view into a larger buffer.
      document.arrayBuffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      ) as ArrayBuffer
      // Without this the page existed only in this browser and nothing said so:
      // the leave prompt stayed quiet and Save sent no document.
      documentStore.markEdited()
      return true
    } catch (error) {
      console.error(`Page operation failed (${label}):`, error)
      return false
    }
  }

  async function addBlankPage() {
    if (await edit('Blank page', pdfDoc => { pdfDoc.addPage() })) {
      documentStore.triggerPDFReload()
    }
  }

  async function deleteCurrentPage() {
    const document = documentStore.activeDocument
    if (!document || !canDeletePage.value) return

    const page = document.currentPage
    if (await edit('Page removed', pdfDoc => pdfDoc.removePage(page - 1))) {
      if (page > 1) documentStore.setCurrentPage(page - 1)
      documentStore.triggerPDFReload()
    }
  }

  return { canDeletePage, addBlankPage, deleteCurrentPage }
}
