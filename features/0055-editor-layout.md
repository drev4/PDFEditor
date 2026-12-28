# 0055 — One home for each control in the editor

**Status:** done
**Priority:** requested by the repository owner on 2026-12-28 ("I don't like the interface when editing a PDF")
**Branch:** feature/0055-editor-layout
**Related:** [05-frontend-patterns §8](../docs/sot/05-frontend-patterns.md) · [`features/0011`](0011-adopt-the-design-system.md)

## Context

The `Editor` artboard draws three zones: a rail, the page, and one 288px panel about the
selected field. The app had five. A 380px "Editor Tools" column and a floating toolbar had
accumulated beside them, and each repeated the other: text, image, search, download and the
five field types were all offered at least twice. On a 1440px window the page got about 540px,
with the toolbar on top of it.

## What changed

- `PDFEditor.vue`, `DrawingToolbar.vue`, `FormSavePanel.vue` and `useToolbarDrag.ts` are gone.
  Their functions live in `EditorTopBar.vue`, `EditorTools.vue`, `EditorRail.vue`,
  `useEditorSave.ts` and `usePageOperations.ts` — one place each.
- The properties panel and the search box follow the design tokens.
- Below `lg` the panel is a bottom sheet, so the editor fits a phone.

## Defects found and fixed on the way

- "Zoom in" did not enlarge the page when the column was narrower than it.
- Adding or deleting a page did not mark the document as edited, so leaving lost it silently.
- A form created by placing its first field could not be shared until it was reopened.
- Text and image previews were not drawn where they would be written.
- The PDF's text could not be selected until the zoom or the page changed.
- A field could be placed before the page had been drawn.
- **Work done while a save was in flight was lost and reported as saved.** `saveAllFields`
  replaced the field list with the server's answer and cleared the dirty flag, so a field moved
  during the request went back, with no warning on leaving. Placing the first field saves, so it
  took nothing more than being quick. Found as a test that failed once in 33 runs. The answer is
  merged now (`applySavedFields`), and a gesture or undo entry that began with a field's local id
  still finds it after the save renames it (`resolveFieldId`).
- **Uploading the open document replaced the editor's fields** with the ones the server extracted
  from it. Only a form being created with no fields of its own takes those now.
- Placing two fields quickly, or one and then Save, could create two forms.

## Removed on purpose

- **Start new form** (the X on the "Form Saved" card): it dropped the open form's fields without
  asking and kept the PDF. Uploading the PDF again does the same thing visibly.
- **Close document**: it discarded unsaved work with no prompt. *Forms* leaves, and asks.
- The form description box. It only appeared before the first save; the API still accepts one.

## Verification

`e2e/editor-layout.spec.ts` covers saving, renaming and publishing, the page that used to be
lost, a drag that overlaps its save, zoom, text placement on a narrow window, and the phone
layout. `useEditorSave.spec.ts` and
`usePageOperations.spec.ts` cover the two new composables, and `formFields.store.midSave.spec.ts`
the merge. The tests for the lost page, zoom, preview position, mid-save edits, upload and
the single form were run without their fixes and seen to fail.
