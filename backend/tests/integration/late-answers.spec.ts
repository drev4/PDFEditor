import { describe, it, expect, beforeEach } from 'vitest'
import request from 'supertest'
import { app } from '../../src/app.js'
import { prisma } from '../../src/services/db.js'
import { resetRateLimitStores } from '../../src/middleware/rateLimit.js'
import { createUser, createForm, createField, fieldPayload } from './helpers.js'

/**
 * An answer to a question removed while the respondent had it on screen is kept
 * (features/0056). Database-backed because the cascade that destroyed it, and
 * the locks that prevent it, are PostgreSQL's.
 */
describe('answers to a question removed while the form is open', () => {
  beforeEach(async () => {
    await resetRateLimitStores()
  })

  async function publishedForm() {
    const { user, authHeader } = await createUser()
    const form = await createForm(user.id)
    const keep = await createField(form.id, { name: 'keep', label: 'Keep', order: 0 })
    const drop = await createField(form.id, { name: 'drop', label: 'Dropped', order: 1, required: true })
    return { authHeader, form, keep, drop }
  }

  const open = (shareId: string) => request(app).get(`/api/forms/public/${shareId}`)
  const submit = (form: { id: string; shareId: string }, answers: Record<string, unknown>) =>
    request(app).post('/api/responses').send({ formId: form.id, shareId: form.shareId, answers })
  const csv = (formId: string, authHeader: string) =>
    request(app).get(`/api/forms/${formId}/responses/export`).set('Authorization', authHeader)

  type Setup = Awaited<ReturnType<typeof publishedForm>>
  const removals: Array<[string, (s: Setup) => request.Test]> = [
    ['the individual delete', ({ form, drop }) =>
      request(app).delete(`/api/forms/${form.id}/fields/${drop.id}`)],
    ['the multi-field delete', ({ form, drop }) =>
      request(app).post(`/api/forms/${form.id}/fields/delete`).send({ fieldIds: [drop.id] })],
    ['the bulk save', ({ form, keep }) =>
      request(app)
        .post(`/api/forms/${form.id}/fields/bulk`)
        .send({ fields: [fieldPayload({ id: keep.id, name: 'keep', label: 'Keep' })] })]
  ]

  it.each(removals)('keeps the answer after %s', async (_name, remove) => {
    const setup = await publishedForm()
    const { authHeader, form, keep, drop } = setup

    expect((await open(form.shareId)).body.form.fields).toHaveLength(2)
    expect((await remove(setup).set('Authorization', authHeader)).status).toBe(200)

    // Nobody has answered it yet, so it is not a column — only a kept row.
    expect((await csv(form.id, authHeader)).text).not.toContain('Dropped')
    expect((await open(form.shareId)).body.form.fields).toHaveLength(1)

    const res = await submit(form, { [keep.id]: 'a', [drop.id]: 'typed before it went' })

    expect(res.status).toBe(201)
    expect(await prisma.answer.findFirstOrThrow({ where: { fieldId: drop.id } }))
      .toMatchObject({ value: 'typed before it went' })
    const exported = (await csv(form.id, authHeader)).text
    expect(exported).toContain('Dropped')
    expect(exported).toContain('typed before it went')
  })

  it('never requires the removed question, and still validates what is sent for it', async () => {
    const { authHeader, form, keep, drop } = await publishedForm()
    await open(form.shareId)
    await request(app)
      .delete(`/api/forms/${form.id}/fields/${drop.id}`)
      .set('Authorization', authHeader)

    expect((await submit(form, { [keep.id]: 'a' })).status).toBe(201)
    expect((await submit(form, { [keep.id]: 'a', [drop.id]: '' })).status).toBe(201)
    expect((await submit(form, { [keep.id]: 'a', [drop.id]: { not: 'text' } })).status).toBe(400)
  })

  /**
   * The first view ever, still uncommitted when the deletion arrives. Without the
   * lock on the form the deletion reads a counter of zero and destroys a field
   * this respondent is about to be shown.
   */
  it('archives when the first view commits while the deletion is waiting', async () => {
    const { authHeader, form, drop } = await publishedForm()

    let commitView: () => void = () => {}
    const held = new Promise<void>(resolve => { commitView = resolve })
    let counted: () => void = () => {}
    const viewCounted = new Promise<void>(resolve => { counted = resolve })

    const view = prisma.$transaction(async tx => {
      await tx.form.update({ where: { id: form.id }, data: { viewCount: { increment: 1 } } })
      counted()
      await held
    }, { timeout: 20_000 })
    await viewCounted
    setTimeout(() => commitView(), 500)

    const [res] = await Promise.all([
      request(app)
        .delete(`/api/forms/${form.id}/fields/${drop.id}`)
        .set('Authorization', authHeader),
      view
    ])

    expect(res.body).toMatchObject({ archived: true, answerCount: 0 })
    expect(await prisma.field.findUnique({ where: { id: drop.id } })).not.toBeNull()
  })
})
