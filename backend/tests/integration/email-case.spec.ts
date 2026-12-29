import { readFileSync } from 'node:fs'
import bcrypt from 'bcrypt'
import request from 'supertest'
import { describe, it, expect } from 'vitest'
import { app } from '../../src/app.js'
import { prisma } from '../../src/services/db.js'

const PASSWORD = 'TestPassword123!'

const migration = readFileSync(
  new URL('../../prisma/migrations/20261229130000_normalize_user_emails/migration.sql', import.meta.url),
  'utf8'
)

function login(email: string, password = PASSWORD) {
  return request(app).post('/api/auth/login').send({ email, password })
}

/** Writes the row directly: registration can no longer produce these addresses. */
async function legacyUser(email: string, password = PASSWORD) {
  return prisma.user.create({ data: { email, passwordHash: await bcrypt.hash(password, 4) } })
}

describe('email addresses ignore case', () => {
  it('registers one account per address, and signs in however it is typed', async () => {
    const register = (email: string) =>
      request(app).post('/api/auth/register').send({ email, password: PASSWORD })

    const first = await register('Ana@Example.com')
    expect(first.status).toBe(201)
    expect(first.body.user.email).toBe('ana@example.com')

    expect((await register('ANA@example.com')).status).toBe(400)
    expect((await login('ANA@example.com')).status).toBe(200)
  })

  it('migrates an old mixed-case account so its owner can still sign in', async () => {
    const user = await legacyUser('Old@Example.com')

    await prisma.$executeRawUnsafe(migration)

    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email).toBe('old@example.com')
    expect((await login('Old@Example.com')).status).toBe(200)
    expect((await login('old@example.com')).status).toBe(200)
  })

  it('leaves accounts that differ only in case alone, and both reachable', async () => {
    const upper = await legacyUser('Dup@Example.com', 'upper-password')
    const lower = await legacyUser('dup@example.com', 'lower-password')

    await prisma.$executeRawUnsafe(migration)

    expect((await login('Dup@Example.com', 'upper-password')).body.user.id).toBe(upper.id)
    expect((await login('dup@example.com', 'lower-password')).body.user.id).toBe(lower.id)
  })
})
