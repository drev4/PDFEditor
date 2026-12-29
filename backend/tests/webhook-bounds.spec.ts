import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import https from 'https'
import type { AddressInfo } from 'net'
import { deliver, MAX_RESPONSE_BYTES, WEBHOOK_TIMEOUT_MS } from '../src/services/webhook-egress.js'

/** A delivery that never settles holds a worker slot shared by every customer. */
describe('a delivery always settles', () => {
  let server: https.Server
  let port: number
  let onDrip: () => void

  beforeAll(async () => {
    const selfsigned = await import('selfsigned')
    const pems = await selfsigned.default.generate([{ name: 'commonName', value: '127.0.0.1' }], { days: 1 })

    server = https.createServer({ key: pems.private, cert: pems.cert }, (req, res) => {
      req.resume()
      res.writeHead(req.url === '/big-error' ? 500 : 200)
      if (req.url === '/drip') {
        // One byte and then an open connection.
        res.write('.', () => onDrip())
        return
      }
      res.end('x'.repeat(MAX_RESPONSE_BYTES * 50))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  })

  afterEach(() => { vi.useRealTimers() })

  afterAll(async () => {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  const send = (path: string) => deliver({
    target: {
      url: new URL(`https://bounds.invalid:${port}${path}`),
      addresses: [{ address: '127.0.0.1', family: 4 }]
    },
    body: '{}',
    headers: {}
  })

  it('goes by the status when the response is longer than the cap', async () => {
    expect(await send('/big')).toMatchObject({ ok: true, status: 200, error: null })
    expect(await send('/big-error')).toMatchObject({ ok: false, status: 500 })
  })

  it('gives up on a response that never finishes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const started = new Promise<void>(resolve => { onDrip = resolve })
    const delivery = send('/drip')
    await started

    vi.advanceTimersByTime(WEBHOOK_TIMEOUT_MS)

    expect(await delivery).toMatchObject({ ok: false, error: `No answer within ${WEBHOOK_TIMEOUT_MS}ms` })
  })
})
