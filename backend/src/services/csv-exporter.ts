import type { Field, Form, Answer, Prisma } from '@prisma/client'

/**
 * Which fields get a column where responses are read: every live one, and an
 * archived one that holds answers. An archived field nobody answered would only
 * be an empty column (features/0056).
 */
export const hasAColumn = {
  OR: [{ deletedAt: null }, { answers: { some: {} } }]
} satisfies Prisma.FieldWhereInput

interface ResponseWithAnswers {
  id: string
  formId: string
  ipAddress: string | null
  userAgent: string | null
  respondentName: string | null
  submittedAt: Date
  answers: Answer[]
}

const FORMULA_START = '=+\\-@\\uFF1D\\uFF0B\\uFF0D\\uFF20'
const STARTS_A_FORMULA = new RegExp(`^[\\s]*[${FORMULA_START}]|^[\\t\\r]`)
/**
 * The same, further into the text. Where the list separator is `;` — Spanish
 * Excel, among others — our quotes do not protect a cell, so what follows a
 * separator or a line break starts one of its own. A dash and a space is a
 * bullet, not a formula.
 */
const HIDES_A_FORMULA = new RegExp(`([;\\t\\r\\n])(?=[${FORMULA_START}](?! ))`, 'g')
/** `-5`, `+34 600 11 22 33`: they start like a formula and cannot do anything. */
const PLAIN_NUMBER = /^[+-][\d\s.,()-]*$/

/**
 * Makes a cell text for a spreadsheet, whatever it says (features/0057).
 *
 * The person who types an answer is a stranger and the one who opens the file
 * is the customer: `=HYPERLINK(...)` in a form would run on the customer's
 * machine. The leading apostrophe is what Excel, LibreOffice and Google Sheets
 * read as "this is text".
 */
export function neutralizeFormula(val: string): string {
  if (PLAIN_NUMBER.test(val)) return val
  const safe = val.replace(HIDES_A_FORMULA, "$1'")
  return STARTS_A_FORMULA.test(safe) ? `'${safe}` : safe
}

function escapeCsvValue(val: string): string {
  if (val.includes('"') || val.includes(',') || val.includes('\n') || val.includes('\r')) {
    return `"${val.replace(/"/g, '""')}"`
  }
  return val
}

export function exportResponsesToCSV(
  form: Form & { fields: Field[] },
  responses: ResponseWithAnswers[],
  // Off only for `/api/v1`, whose reader is a program: it wants the answer as
  // it was given, and an apostrophe would be a change to a published contract.
  { forSpreadsheet = true }: { forSpreadsheet?: boolean } = {}
): string {
  const text = forSpreadsheet ? neutralizeFormula : (val: string) => val

  // "Declared name", never "Name" or "Submitted by": it is what the respondent
  // typed, and nothing verified it (features/0054). Always present, so a
  // column's position does not depend on a form setting that can change.
  const headers = [
    'Date Submitted',
    'Declared name',
    'IP Address',
    ...form.fields.map(f => text(f.label || f.name))
  ]

  const csvRows = responses.map(resp => {
    const date = resp.submittedAt.toISOString()
    const name = resp.respondentName ? escapeCsvValue(text(resp.respondentName)) : ''
    const ip = resp.ipAddress || ''
    const answers = form.fields.map(field => {
      const ans = resp.answers.find(a => a.fieldId === field.id)
      return ans ? escapeCsvValue(text(String(ans.value))) : ''
    })
    return [date, name, ip, ...answers].join(',')
  })

  const headerRow = headers.map(h => `"${h.replace(/"/g, '""')}"`).join(',')
  return '\uFEFF' + [headerRow, ...csvRows].join('\n')
}
