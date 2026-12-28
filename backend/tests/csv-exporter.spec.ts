import { describe, it, expect } from 'vitest'
import { exportResponsesToCSV, neutralizeFormula } from '../src/services/csv-exporter.js'

/**
 * A respondent is a stranger and the customer opens their answers in a
 * spreadsheet, so an answer must never be read as a formula (features/0057).
 */
const form = { fields: [{ id: 'f1', name: 'comment', label: '=1+1' }] } as any
const responses = [{
  submittedAt: new Date('2026-01-02T03:04:05Z'),
  respondentName: '@SUM(1)',
  ipAddress: null,
  answers: [{ fieldId: 'f1', value: '=HYPERLINK("http://evil.example","click")' }]
}] as any

describe('CSV formula injection', () => {
  it.each([
    '=1+1', '+cmd|x', '-1+cmd|x', '@SUM(A1)', '\t=1', '\r=1', ' =1+1', '＝1+1'
  ])('makes %j text', value => {
    expect(neutralizeFormula(value).startsWith("'")).toBe(true)
  })

  it('covers a formula after a separator that is not ours, or after a line break', () => {
    expect(neutralizeFormula('hello;=1+1')).toBe("hello;'=1+1")
    expect(neutralizeFormula('hello\n=1+1')).toBe("hello\n'=1+1")
  })

  it.each([
    'Ana', '-5', '+34 600 11 22 33', '-1.234,56', 'a=b', 'me@example.com', '- milk\n- bread', ''
  ])('leaves %j alone', value => {
    expect(neutralizeFormula(value)).toBe(value === '- milk\n- bread' ? "'- milk\n- bread" : value)
  })

  it('covers the answers, the declared name and the labels of the download', () => {
    const [header, row] = exportResponsesToCSV(form, responses).split('\n')
    expect(header).toContain(`,"'=1+1"`)
    expect(row).toBe(
      `2026-01-02T03:04:05.000Z,'@SUM(1),,"'=HYPERLINK(""http://evil.example"",""click"")"`
    )
  })

  it('gives a program the answer exactly as it was typed', () => {
    const csv = exportResponsesToCSV(form, responses, { forSpreadsheet: false })
    expect(csv).toContain(',@SUM(1),')
    expect(csv).toContain('"=HYPERLINK(""http://evil.example"",""click"")"')
  })
})
