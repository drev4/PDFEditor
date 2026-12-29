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

/**
 * A formula character where a spreadsheet could start a cell: the beginning of
 * the value, or after a separator, because Excel splits on `;` in locales with a
 * decimal comma and ignores our quoting when it does. Signed numbers and phone
 * numbers are left alone: with no letters they cannot call or reference anything.
 */
const FORMULA_START = /(^|[;\t\r\n])( *)(?=[=+\-@＝＋－＠])(?![+-][\d .,()-]*(?:$|[;\t\r\n]))/g

function neutralizeFormulas(val: string): string {
  return val.replace(FORMULA_START, "$1$2'")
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
  // Off only for `/api/v1`, whose reader is a program: it gets every answer as it
  // was typed, in the CSV as in the JSON.
  { forSpreadsheet = true }: { forSpreadsheet?: boolean } = {}
): string {
  const text = forSpreadsheet ? neutralizeFormulas : (val: string) => val

  // "Declared name", never "Name" or "Submitted by": it is what the respondent
  // typed, and nothing verified it (features/0054). Always present, so a
  // column's position does not depend on a form setting that can change.
  const headers = [
    'Date Submitted',
    'Declared name',
    'IP Address',
    ...form.fields.map(f => f.label || f.name)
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

  const headerRow = headers.map(h => `"${text(h).replace(/"/g, '""')}"`).join(',')
  return '\uFEFF' + [headerRow, ...csvRows].join('\n')
}
