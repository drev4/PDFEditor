import { describe, expect, it } from 'vitest'
import { exportResponsesToCSV } from '../src/services/csv-exporter.js'

type Args = Parameters<typeof exportResponsesToCSV>

/** The exported file for one text field and one answer, without the BOM. */
function exported(value: string, label = 'Answer', respondentName: string | null = null): string {
  const form = { fields: [{ id: 'f1', name: 'answer', label }] } as unknown as Args[0]
  const responses = [{
    submittedAt: new Date('2026-01-01T00:00:00Z'),
    ipAddress: null,
    respondentName,
    answers: [{ fieldId: 'f1', value }]
  }] as unknown as Args[1]

  return exportResponsesToCSV(form, responses).slice(1)
}

const answerCell = (value: string) =>
  exported(value).slice('"Date Submitted","Declared name","IP Address","Answer"\n2026-01-01T00:00:00.000Z,,,'.length)

describe('CSV export does not hand formulas to the spreadsheet', () => {
  it.each([
    ['=1+1', "'=1+1"],
    ['+cmd', "'+cmd"],
    ['-cmd', "'-cmd"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\t=1+1', "\t'=1+1"],
    ['\r=1+1', `"\r'=1+1"`],
    ['  =1+1', "  '=1+1"],
    ['＝1+1', "'＝1+1"],
    ['=HYPERLINK("http://x","y")', `"'=HYPERLINK(""http://x"",""y"")"`]
  ])('neutralises %j', (value, cell) => {
    expect(answerCell(value)).toBe(cell)
  })

  // Excel splits on `;` in locales whose decimal mark is a comma, Spanish among
  // them, so a formula can start a cell from the middle of an answer.
  it.each([
    ['ok;=1+1', "ok;'=1+1"],
    ['ok\n=1+1', `"ok\n'=1+1"`]
  ])('neutralises a formula after a separator in %j', (value, cell) => {
    expect(answerCell(value)).toBe(cell)
  })

  it.each(['-5', '+34 600 111 222', '-1.250,50', 'a=b', 'ana@example.com', 'well-known', ''])(
    'leaves %j as it was typed',
    value => {
      expect(answerCell(value)).toBe(value.includes(',') ? `"${value}"` : value)
    }
  )

  it('covers the declared name and the field labels too', () => {
    const file = exported('x', '=1+1', '=2+2')

    expect(file).toContain(`"'=1+1"\n`)
    expect(file).toContain(",'=2+2,")
  })

  it('gives a program every value exactly as it was typed', () => {
    const form = { fields: [{ id: 'f1', name: 'answer', label: '=2+2' }] } as unknown as Args[0]
    const responses = [{
      submittedAt: new Date('2026-01-01T00:00:00Z'), ipAddress: null, respondentName: '@SUM(1)',
      answers: [{ fieldId: 'f1', value: '=1+1' }]
    }] as unknown as Args[1]

    expect(exportResponsesToCSV(form, responses, { forSpreadsheet: false }).slice(1)).toBe(
      '"Date Submitted","Declared name","IP Address","=2+2"\n2026-01-01T00:00:00.000Z,@SUM(1),,=1+1'
    )
  })
})
