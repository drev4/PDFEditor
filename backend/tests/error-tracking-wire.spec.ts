import http from 'node:http'
import { gunzipSync } from 'node:zlib'
import type { AddressInfo } from 'node:net'
import express from 'express'
import request from 'supertest'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/**
 * What actually leaves the process, with the real SDK and nothing mocked.
 *
 * `error-tracking-scrub.spec.ts` checks our own `beforeSend`. This checks the
 * SDK around it, whose defaults change between majors: Sentry 11 started
 * collecting request bodies, headers and cookies unless told not to.
 */
const received: string[] = []
const ingest = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    received.push((req.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString())
    res.end('{}')
  })
})

beforeAll(async () => {
  await new Promise<void>(resolve => ingest.listen(0, resolve))
})

afterAll(() => {
  vi.unstubAllEnvs()
  ingest.close()
})

it('sends the error and nothing the respondent wrote', async () => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('SENTRY_DSN', `http://key@localhost:${(ingest.address() as AddressInfo).port}/1`)
  const { initErrorTracking, captureError, flushErrorTracking } =
    await import('../src/services/error-tracking.js')
  initErrorTracking('api')

  const app = express()
  app.use(express.json())
  app.post('/api/responses', () => { throw new Error('the database went away') })
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    captureError(err, { requestId: 'the-request-id' })
    res.status(500).end()
  })

  await request(app)
    .post('/api/responses?token=PRIVATE-query')
    .set('Authorization', 'Bearer PRIVATE-token')
    .set('Cookie', 'session=PRIVATE-cookie')
    .send({ 'field-1': 'PRIVATE-answer' })
  // A rejection reason that is not an `Error`, as `process-guards.ts` passes it.
  captureError({ 'field-1': 'PRIVATE-reason' })
  await flushErrorTracking()

  const sent = received.join('\n')
  expect(sent).toContain('the database went away')
  expect(sent).toContain('the-request-id')
  expect(sent).not.toContain('PRIVATE')
  expect(sent).not.toContain('"infer_ip":"auto"')
})
