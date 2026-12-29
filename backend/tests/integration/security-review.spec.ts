import { describe, it, expect, vi } from 'vitest'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import bcrypt from 'bcrypt'
import { app } from '../../src/app.js'
import { prisma } from '../../src/services/db.js'
import { createForm, createUser } from './helpers.js'

/**
 * What the review in features/0057 found and no other suite covers. The race is
 * about two requests in flight at once, so it needs a real database and one
 * `Promise.all`: sent one after the other they pass against the unfixed code.
 */
const PASSWORD = 'TestPassword123!'
const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

describe('races', () => {
  it('never leaves an organization without an owner', async () => {
    for (let round = 0; round < 5; round++) {
      const a = await createUser()
      const b = await createUser()
      await prisma.membership.deleteMany({ where: { userId: b.user.id } })
      await prisma.membership.create({
        data: { organizationId: a.organization.id, userId: b.user.id, role: 'owner' }
      })
      const demote = (who: string, header: string) =>
        request(app)
          .patch(`/api/organizations/members/${who}`)
          .set('Authorization', header)
          .send({ role: 'member' })

      await Promise.all([demote(b.user.id, a.authHeader), demote(a.user.id, b.authHeader)])

      const owners = await prisma.membership.count({
        where: { organizationId: a.organization.id, role: 'owner' }
      })
      expect(owners).toBe(1)
    }
  })
})

describe('accounts', () => {
  it('compares a password even when the address has no account', async () => {
    const compare = vi.spyOn(bcrypt, 'compare')
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: `nobody-${unique()}@example.com`, password: PASSWORD })

    expect(res.status).toBe(401)
    expect(compare).toHaveBeenCalledTimes(1)
    compare.mockRestore()
  })

  it.each([
    ['short', 'abc1234'],
    ['among the most used', 'Password1'],
    ['longer than bcrypt reads', 'a1'.repeat(37)]
  ])('refuses a new password that is %s', async (_name, password) => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: `weak-${unique()}@example.com`, password })
    expect(res.status).toBe(400)
  })

  it('refuses a token signed with another algorithm', async () => {
    const { user } = await createUser()
    const token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET!, { algorithm: 'HS512' })
    const res = await request(app).get('/api/forms').set('Authorization', `Bearer ${token}`)
    expect(res.status).toBe(401)
  })
})

describe('what an anonymous caller sees and can break', () => {
  it('sends a public form without the fields that are its author’s', async () => {
    const { user } = await createUser()
    const form = await createForm(user.id)
    const res = await request(app).get(`/api/forms/public/${form.shareId}`)

    expect(res.status).toBe(200)
    expect(Object.keys(res.body.form).sort()).toEqual(
      ['description', 'fields', 'id', 'pdfUrl', 'shareId', 'status', 'title']
    )
  })

  it.each([
    ['truncated JSON', '{"email":'],
    ['a NUL character', JSON.stringify({ email: 'a@example.com', password: 'a\u0000b' })]
  ])('answers 400, not 500, to %s', async (_name, body) => {
    const res = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send(body)
    expect(res.status).toBe(400)
  })

  it('answers 400, not 500, to a NUL in a path', async () => {
    expect((await request(app).get('/api/forms/public/a%00b')).status).toBe(400)
  })
})

describe('signed-in requests', () => {
  it('answers 4xx to a file that is too large or not a PDF', async () => {
    const { authHeader } = await createUser()
    const send = (file: Buffer, contentType: string) =>
      request(app)
        .post('/api/upload')
        .set('Authorization', authHeader)
        .attach('pdf', file, { filename: 'a.pdf', contentType })

    expect((await send(Buffer.alloc(11 * 1024 * 1024), 'application/pdf')).status).toBe(413)
    expect((await send(Buffer.from('hi'), 'text/plain')).status).toBe(400)
  })
})
