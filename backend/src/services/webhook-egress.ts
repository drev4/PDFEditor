import dns from 'dns/promises'
import https from 'https'
import net from 'net'
import { AppError } from '../middleware/errorHandler.js'

/**
 * The one place this product makes an HTTP request to an address a **customer**
 * chose (features/0020).
 *
 * The same rule `services/pdf-storage.ts` follows for PDF bytes and
 * `services/pattern-validator.ts` for author-supplied regex
 * (docs/sot/04-backend-patterns.md §8), and it exists for a sharper reason than
 * either: before this feature there was no outbound HTTP anywhere in
 * `backend/src` — no `fetch(`, no axios, no `http.request` — and the only egress
 * was the Stripe SDK, to an address this repository picked. A webhook inverts
 * that. **Nothing outside this file may request a customer-supplied URL.**
 *
 * ## What a naive `fetch(endpoint.url)` gives away
 *
 * The request is made from inside the deployment's own network, so without the
 * checks below a customer can point the product at:
 *
 *   - `http://169.254.169.254/latest/meta-data/`, the cloud metadata service,
 *     which on many providers hands out credentials to anything that asks;
 *   - `http://localhost:3000/api/…`, this very API, from behind whatever proxy,
 *     WAF or rate limiter sits in front of it;
 *   - `10.0.0.0/8` and the rest of the private space, where the database lives,
 *     using delivery latency and error text as a port scanner.
 *
 * ## The four rules, and why each one is load-bearing
 *
 * 1. **`https` only.** A signed payload is not a private one: the signature
 *    proves who sent it, and does nothing to stop a respondent's answers being
 *    read off the wire.
 * 2. **Resolve, then check every address.** Checking the hostname string is not
 *    a check at all — `webhook.customer.com` can resolve to `127.0.0.1`.
 * 3. **Connect to the address that was checked.** This is the subtle one. Two
 *    independent resolutions - one to validate, one by the HTTP client - are a
 *    DNS-rebinding hole: the second can answer differently, deliberately. The
 *    validated addresses are therefore pinned into the connection through
 *    `https.request`'s own `lookup` option, so the socket cannot go anywhere
 *    else.
 * 4. **No redirects.** A `302` to `http://169.254.169.254/` undoes rules 1–3 in
 *    one hop. `https.request` does not follow redirects on its own, which is
 *    exactly why it is used here rather than `fetch`; a 3xx is reported to the
 *    caller as the delivery result it is.
 *
 * Plus two bounds, because a customer's endpoint is not a trusted peer: a total
 * timeout, and a cap on how much of its response is read. An endpoint that
 * accepts the connection and then says nothing must not hold a worker slot for
 * ever - the failure mode features/0017 met with its Redis client, in a new
 * place.
 */

/** The whole delivery, connect included. Deliberately short: this is a signal, not a conversation. */
export const WEBHOOK_TIMEOUT_MS = 10_000

/** How much of a customer's response is read before the socket is destroyed. */
export const MAX_RESPONSE_BYTES = 4 * 1024

/**
 * Address ranges a webhook may never reach.
 *
 * Written out rather than pulled from a library so that every entry can carry
 * the reason it is here, and so that adding one is a code review rather than a
 * dependency bump.
 */
export function isBlockedAddress(address: string): boolean {
  const bare = address.split('%')[0] as string
  const version = net.isIP(bare)
  // Not an address at all: refusing is the only safe reading.
  if (version === 0) return true
  // `BlockList` applies the IPv4 ranges to `::ffff:` addresses by itself.
  return BLOCKED.check(bare, version === 4 ? 'ipv4' : 'ipv6')
}

/**
 * Everything that is not the public internet. A list of ranges rather than
 * comparisons on the text of an address, which has more than one spelling.
 */
const BLOCKED = new net.BlockList()
for (const [range, prefix] of [
  ['0.0.0.0', 8],       // "this host on this network"
  ['10.0.0.0', 8],      // private
  ['100.64.0.0', 10],   // carrier-grade NAT
  ['127.0.0.0', 8],     // loopback
  ['169.254.0.0', 16],  // link-local, incl. cloud metadata
  ['172.16.0.0', 12],   // private
  ['192.0.0.0', 16],    // IETF protocol assignments and documentation
  ['192.168.0.0', 16],  // private
  ['198.18.0.0', 15],   // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24],  // documentation
  ['224.0.0.0', 3]      // multicast and reserved
] as const) BLOCKED.addSubnet(range, prefix, 'ipv4')
for (const [range, prefix] of [
  ['::', 96],           // unspecified, loopback and IPv4-compatible
  ['64:ff9b::', 96],    // NAT64: an IPv4 address in disguise
  ['64:ff9b:1::', 48],  // the same, local use
  ['100::', 64],        // discard
  ['2001::', 32],       // Teredo, which also carries an IPv4 address
  ['2001:db8::', 32],   // documentation
  ['2002::', 16],       // 6to4, likewise
  ['fc00::', 7],        // unique local
  ['fe80::', 10],       // link-local
  ['fec0::', 10],       // site-local, deprecated and still routed by some
  ['ff00::', 8]         // multicast
] as const) BLOCKED.addSubnet(range, prefix, 'ipv6')

export interface DeliverableUrl {
  url: URL
  /** Every address the hostname resolved to, all of them already checked. */
  addresses: { address: string; family: number }[]
}

/**
 * Validates a customer-supplied URL, resolving it in the process.
 *
 * Called at **configuration time**, so a bad endpoint is refused with a message
 * while somebody is looking at a screen — and again at delivery time, because a
 * name that was public when it was saved can point somewhere else tomorrow.
 */
export async function assertDeliverableUrl(raw: string): Promise<DeliverableUrl> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new AppError(400, 'That is not a valid URL')
  }

  if (url.protocol !== 'https:') {
    throw new AppError(400, 'A webhook URL must use https')
  }

  if (url.username || url.password) {
    // They would end up in the delivery log and in any error text, and they are
    // never how a webhook authenticates - the signature is.
    throw new AppError(400, 'A webhook URL must not contain credentials')
  }

  let resolved: { address: string; family: number }[]
  try {
    resolved = await dns.lookup(url.hostname, { all: true })
  } catch {
    throw new AppError(400, `Could not resolve ${url.hostname}`)
  }

  if (resolved.length === 0) {
    throw new AppError(400, `Could not resolve ${url.hostname}`)
  }

  // **Every** address, not the first: a hostname that answers with one public
  // and one private address must be refused, or the choice of which to connect
  // to belongs to whoever controls the DNS.
  const blocked = resolved.filter(entry => isBlockedAddress(entry.address))
  if (blocked.length > 0) {
    throw new AppError(
      400,
      `${url.hostname} resolves to an internal address (${blocked[0]!.address}), which is not reachable from here`
    )
  }

  return { url, addresses: resolved }
}

export interface DeliveryResult {
  ok: boolean
  status: number | null
  durationMs: number
  /** Short, and safe to store: never a payload, never a credential. */
  error: string | null
}

/**
 * Sends one signed payload, once.
 *
 * No retries here on purpose - retrying is the queue's job
 * (`services/webhook-queue.ts`), which is what gives it backoff, persistence and
 * a limit. This function's contract is "one attempt, bounded, and it always
 * resolves": a network failure is a `DeliveryResult` with `ok: false`, not a
 * throw, because a customer's broken endpoint is an expected condition rather
 * than an exception.
 *
 * **2xx is success and everything else is not**, including a 3xx: redirects are
 * not followed (see the module comment), so a customer answering `302` is
 * telling us to go somewhere we have not checked.
 */
export async function deliver(options: {
  target: DeliverableUrl
  body: string
  headers: Record<string, string>
}): Promise<DeliveryResult> {
  const { target, body, headers } = options
  const started = Date.now()

  return new Promise<DeliveryResult>(resolve => {
    let settled = false
    const finish = (result: Omit<DeliveryResult, 'durationMs'>) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      resolve({ ...result, durationMs: Date.now() - started })
    }

    // `timeout` below only measures silence, so an endpoint that sends one byte
    // every few seconds never reaches it and keeps a worker slot for hours.
    const deadline = setTimeout(() => {
      finish({ ok: false, status: null, error: `No answer within ${WEBHOOK_TIMEOUT_MS}ms` })
      request.destroy()
    }, WEBHOOK_TIMEOUT_MS)

    const request = https.request(
      {
        protocol: target.url.protocol,
        hostname: target.url.hostname,
        port: target.url.port || 443,
        path: `${target.url.pathname}${target.url.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'VuePDF-Webhooks/1'
        },
        timeout: WEBHOOK_TIMEOUT_MS,
        // Rule 3: the socket resolves through the addresses that were already
        // checked, so no second DNS answer can redirect it. This is the whole
        // defence against DNS rebinding, and it is one option.
        lookup: (_hostname, opts, callback) => {
          const all = target.addresses
          if (typeof opts === 'function') return (opts as Function)(null, all[0]!.address, all[0]!.family)
          if (opts && (opts as { all?: boolean }).all) {
            return callback(null, all as never)
          }
          return callback(null, all[0]!.address as never, all[0]!.family as never)
        }
      },
      response => {
        const answered = () => {
          const status = response.statusCode ?? 0
          finish({
            ok: status >= 200 && status < 300,
            status,
            error: status >= 200 && status < 300 ? null : `Endpoint answered ${status}`
          })
        }
        let read = 0
        response.on('data', (chunk: Buffer) => {
          read += chunk.length
          // The body is not wanted at all; this only stops a customer streaming
          // gigabytes at a worker.
          if (read <= MAX_RESPONSE_BYTES) return
          // Settled here because nothing else will: destroying the response
          // emits neither `end` nor `error`. The delivery used to stay pending
          // for ever, and three of them stopped every customer's webhooks.
          answered()
          response.destroy()
        })
        response.on('end', answered)
        response.on('error', error => {
          finish({ ok: false, status: response.statusCode ?? null, error: shortError(error) })
        })
      }
    )

    request.on('timeout', () => {
      request.destroy()
      finish({ ok: false, status: null, error: `No answer within ${WEBHOOK_TIMEOUT_MS}ms` })
    })

    request.on('error', error => {
      finish({ ok: false, status: null, error: shortError(error) })
    })

    request.end(body)
  })
}

/** Errors are stored and shown to a customer, so they stay short and boring. */
function shortError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 200)
}
