import type { PDFDocumentLoadingTask, PDFDocumentProxy as LibraryDocument, PDFPageProxy } from 'pdfjs-dist'

export interface PDFPageViewport {
  height: number
  width: number
}

export interface PDFPageTextItem {
  str: string
  width: number
  height: number
  transform: [number, number, number, number, number, number]
  fontName?: string
}

export interface PDFPageTextContent {
  items: PDFPageTextItem[]
}

export interface PDFPage {
  getViewport(options: { scale: number; rotation?: number }): PDFPageViewport
  getTextContent(): Promise<PDFPageTextContent>
  getAnnotations: PDFPageProxy['getAnnotations']
  render(context: { canvasContext: CanvasRenderingContext2D; viewport: PDFPageViewport }): PDFRenderTask
}

export interface PDFDocumentProxy {
  numPages: number
  getPage(pageNumber: number): Promise<PDFPage>
  // Taken from the library so that removing it there breaks the build: its only
  // callers swallow errors.
  loadingTask: Pick<PDFDocumentLoadingTask, 'destroy'>
  annotationStorage: Pick<LibraryDocument['annotationStorage'], 'setValue'>
}

export interface PDFRenderTask {
  cancel(): void
  promise: Promise<void>
}
