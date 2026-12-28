import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { uploadService } from './upload'
import { setAccessToken, getAccessToken } from './api'

/**
 * The upload is an `XMLHttpRequest`, so it does not inherit the refresh-and-retry
 * in `request()`. It used to hand the 401 straight to the caller, which meant
 * that saving a document after 15 minutes of editing failed.
 */
type Reply = { status: number; body: unknown }

let replies: Reply[]
let sent: { authorization?: string; body: FormData }[]

class FakeXHR {
  upload = { addEventListener: vi.fn() }
  status = 0
  responseText = ''
  withCredentials = false
  private headers: Record<string, string> = {}
  private listeners: Record<string, () => void> = {}

  addEventListener(event: string, handler: () => void) {
    this.listeners[event] = handler
  }
  open() {}
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }
  send(body: FormData) {
    sent.push({ authorization: this.headers.Authorization, body })
    const reply = replies.shift()!
    this.status = reply.status
    this.responseText = JSON.stringify(reply.body)
    queueMicrotask(() => this.listeners.load!())
  }
}

const pdf = () => new File(['%PDF-1.4'], 'doc.pdf', { type: 'application/pdf' })
const stored = { url: 'http://x/doc.pdf', filename: 'doc.pdf', size: 8, fields: [] }

describe('uploadService.uploadPDF', () => {
  const refresh = vi.fn()

  beforeEach(() => {
    replies = []
    sent = []
    refresh.mockReset()
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    vi.stubGlobal('fetch', refresh)
    setAccessToken('expired')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    setAccessToken(null)
  })

  it('refreshes an expired session and sends the file again', async () => {
    replies = [{ status: 401, body: { error: 'Invalid token' } }, { status: 201, body: stored }]
    refresh.mockResolvedValue({ ok: true, json: async () => ({ token: 'fresh' }) })

    await expect(uploadService.uploadPDF(pdf())).resolves.toEqual(stored)

    expect(sent.map(s => s.authorization)).toEqual(['Bearer expired', 'Bearer fresh'])
    expect((sent[1]!.body.get('pdf') as File).name).toBe('doc.pdf')
  })

  it('gives up after one retry', async () => {
    replies = [
      { status: 401, body: { error: 'Invalid token' } },
      { status: 401, body: { error: 'Invalid token' } }
    ]
    refresh.mockResolvedValue({ ok: true, json: async () => ({ token: 'fresh' }) })

    await expect(uploadService.uploadPDF(pdf())).rejects.toMatchObject({ status: 401 })
    expect(sent).toHaveLength(2)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('reports the 401 when the session cannot be refreshed', async () => {
    replies = [{ status: 401, body: { error: 'Invalid token' } }]
    refresh.mockResolvedValue({ ok: false })

    await expect(uploadService.uploadPDF(pdf())).rejects.toMatchObject({ status: 401 })
    expect(sent).toHaveLength(1)
    expect(getAccessToken()).toBeNull()
  })

  it('does not refresh for any other failure', async () => {
    replies = [{ status: 500, body: { error: 'Boom' } }]

    await expect(uploadService.uploadPDF(pdf())).rejects.toMatchObject({ status: 500 })
    expect(refresh).not.toHaveBeenCalled()
  })
})
