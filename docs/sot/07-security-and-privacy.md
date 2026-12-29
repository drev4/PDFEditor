# Security and privacy

This document exists because the product collects other people's data through a public link, and because a B2B buyer's security questionnaire is a sales blocker, not a formality.

Everything below is the state of the code on **2026-08-28**, read out of the source. Nothing here is aspirational; planned work is in [`docs/BACKLOG.md`](../BACKLOG.md).

## Authentication and authorization model

| Aspect | Current implementation |
|---|---|
| Credential | Email plus password. A **new** password has 8 characters or more, at most 72 bytes (bcrypt ignores the rest) and is not one of a short list of the most used — `services/password.ts`, [`features/0057`](../../features/0057-security-review.md). Login never applies it, so older accounts stay reachable. No breach check. Addresses are stored in lower case |
| Password storage | `bcrypt`, cost factor **10** |
| Session | Two credentials. An **access token** — JWT, HS256, payload `{userId}`, lifetime `JWT_ACCESS_TTL`, default **15 minutes** — and a **refresh token**, 32 bytes of CSPRNG output stored as a SHA-256 in `refresh_tokens` with a **7-day** default lifetime |
| Token transport | Access token in the `Authorization: Bearer` header. Refresh token in an `httpOnly`, `Secure`, `SameSite=Lax` cookie scoped to `Path=/api/auth` |
| Token storage | Access token **in memory only** (`frontend/src/services/api.ts`), gone on reload. Refresh token in a cookie the page cannot read. **Nothing authenticating is in `localStorage`** — what remains there is the `user` object, a rendering hint that authorises nothing |
| Revocation | **Yes, on the refresh token.** Logout, rotation and reuse detection all set `revokedAt`. An **access token is still not revocable** for its remaining lifetime — that is the price of verifying it without a database round trip, and why it is 15 minutes |
| Rotation | Every refresh issues a new token and revokes the one presented. Presenting an already-revoked token is treated as replay and **revokes the whole family**, ending that session everywhere. Rotation and revocation of one family take a row lock, so of several simultaneous refreshes exactly one succeeds and the rest count as replay |
| Logout | Server-side. `POST /api/auth/logout` revokes the family, so a captured refresh token stops working. Local state is cleared even if the request fails |
| CSRF | `POST /api/auth/refresh` and `POST /api/auth/logout` are the only cookie-authenticated routes and carry `middleware/csrf.ts`. Everything else authenticates with a header, which cannot be set cross-site, so it is not a CSRF target |
| Authorization | **Tenancy.** A caller may act on a form when a `Membership` links them to the organization that owns it — `verifyFormOwnership` / `verifyFieldOwnership`, called per handler. `Form.createdByUserId` is provenance and is never an input. Membership is resolved from the database per request, **not** carried in the JWT: access tokens live 15 minutes and cannot be revoked, so a membership claim inside one would keep working for 15 minutes after someone was removed from an organization |
| Roles | `owner \| admin \| member`, **enforced** ([`features/0010`](../../features/0010-member-invitations-and-role-enforcement.md)). `requireRole` in `middleware/membership.ts` is the only reader. `owner` invites anyone, changes roles, removes members; `admin` manages forms and invites `member`s; `member` manages forms. **An organization can never be left without an owner** — demoting or removing the last one is refused |
| Lockout / throttling | Per-IP rate limits on `POST /api/auth/login` (failed attempts only), `POST /api/auth/register`, `POST /api/responses` and `GET /api/forms/public/:shareId`, and **per user** on `POST /api/upload` and `DELETE /api/account` (which asks for the password) — `middleware/rateLimit.ts`. **No account-level lockout**: a per-account limiter without an unlock path would let anyone lock a named user out by spamming their address, so it is deferred to S10 |
| MFA / SSO | **None** |

The startup guard in `app.ts` refuses to boot without `JWT_SECRET`, which is correct and worth keeping when new required configuration appears.

## Trust boundaries

```
Anonymous internet
  ├── POST /api/auth/login             rate limited per IP, on failures only
  ├── POST /api/auth/register          rate limited per IP; 403 when REGISTRATION_MODE=invite_only
                                       and the shared code is missing or wrong
  ├── GET  /api/auth/registration      returns the registration mode, no auth, no throttle (argued below)
  ├── POST /api/responses              writes to the database, no auth, rate limited per IP
  ├── GET  /api/forms/public/:shareId  reads a form, no auth, mutates viewCount, rate limited per IP
  ├── GET  /uploads/pdfs/<sig>/<file>  reads one uploaded PDF, no auth, signature-gated, expiring, no throttle
  └── POST /api/billing/webhook        writes subscriptions and plans, no session,
                                       Stripe-signature-gated, RAW body, no throttle (argued below)

Authenticated user (access token)
  ├── /api/auth/me, /api/upload               the caller themselves
  └── /api/forms/**                           scoped to the ORGANIZATIONS they are a member of
                                              (not to what they created)

Authenticated MACHINE (API key — no user behind it)
  └── GET /api/v1/**                          scoped to the key's ORGANIZATION, read only,
                                              rate limited per KEY (falling back to IP)

Tenant boundary
  └── Organization ──< Membership >── User    the only thing an authorization check reads

Server-side, no boundary
  └── PDF processing, filesystem writes

OUTBOUND — the only requests this product makes to an address a CUSTOMER chose
  └── POST <customer endpoint>                https only, resolved and checked,
                                              connected to the checked address,
                                              no redirects, 10s cap (features/0020)

OUTBOUND — to addresses WE chose, and only when configured
  ├── Stripe API                              billing; off unless STRIPE_SECRET_KEY is set
  └── Sentry ingest                           exception message, stack, request id,
                                              route name. An allowlist, never a body.
                                              Off unless a DSN is set; never from a
                                              respondent's page (features/0034)
```

**Outbound requests are new, and they are SSRF until proven otherwise** ([`features/0020`](../../features/0020-outbound-webhooks.md)). Until webhooks there was no outbound HTTP anywhere in `backend/src` — no `fetch(`, no axios, no `http.request` — and the only egress was the Stripe SDK, to an address this repository chose. A webhook inverts that: the URL comes from a customer and the request is made from inside the deployment's network, which without checks makes this product a proxy to `169.254.169.254` (cloud metadata, credentials on many providers), to `localhost:3000` (this API, behind whatever sits in front of it) and to the private range the database is on.

`services/webhook-egress.ts` is the only module allowed to make that request, and it does four things, each of which is load-bearing: **https only** (a signature proves who sent a payload and does nothing to keep respondent answers off the wire); **resolve and check every address** (checking the hostname string checks nothing); **connect to the address that was checked**, by pinning it into `https.request`'s `lookup` (two independent resolutions are a DNS-rebinding hole); and **no redirects** (a `302` to the metadata service undoes the other three in one hop). Plus a total timeout and a response-size cap, because a customer's endpoint is not a trusted peer. The URL is re-checked on **every delivery**, not only when it was saved — verified by hand: an endpoint whose host later resolved to `127.0.0.1` was refused at delivery time and disabled, with the reason in its delivery log. There are now **three** call sites of `assertDeliverableUrl`, and the rule behind them is one sentence: it runs at every point where delivery becomes possible. Configuration is the first, delivery the second, and re-enabling a disabled endpoint the third ([`features/0022`](../../features/0022-webhooks-screen.md)) — a hostname that was public when it was saved can point inside this network by the time somebody presses *Re-enable*, and that path would otherwise revive an endpoint nobody had re-checked.

**The webhook signing secret is the first live secret stored in a row rather than in the environment.** It cannot be hashed like an API key, because it has to be used to sign, so it is encrypted with AES-256-GCM under `WEBHOOK_SIGNING_KEY`. The honest scope, so nobody claims more later: it does **nothing** against a compromised application process, which holds the key by definition, and **everything** against the far more common incident — a leaked backup, a snapshot handed to a contractor, a read-only injection — where the database is obtained without the environment. A deployment without that key cannot configure webhooks at all (`503`), rather than silently storing plaintext.

**The log holds no respondent data either** ([`features/0025`](../../features/0025-structured-logging.md)). Nothing writes a request body to the log — not at `debug`, not behind a flag — because answers arrive keyed by field id, so their paths are *data* and no redaction list can enumerate them. The `redact` configuration (`authorization`, `cookie`, `password`, `token`, `secret`) is a backstop against a line that forgets, not the mechanism: logging everything and then removing the known-bad paths fails **open**, and this codebase logs only what it names. Same rule, one layer up, as the webhook delivery log that stores no payloads.

**The organization-wide response listing carries no respondent data, and that was a decision** ([`features/0024`](../../features/0024-organization-responses.md)). `GET /api/organizations/responses` returns which form, when and how many answers — no answer values, no `ipAddress`, no `userAgent` — while `GET /api/forms/:id/responses` returns whole `Response` rows and its screen renders an IP column. The difference is not inconsistency: one is a customer opening one form they own, the other is a browsing surface over everything the organization has ever collected, left open on a desk. Widening the second to everything the first shows would enlarge **S7** below without adding anything the screen needs, so the body is built field by field and `backend/tests/integration/organization-responses.spec.ts` asserts the three absences by name.

**The active organization is a choice, not a credential** ([`features/0023`](../../features/0023-active-organization.md)). `User.activeOrganizationId` says which organization a person is acting in when they belong to more than one. It is deliberately **not** in the access token, for the reason already established for membership itself: a 15-minute token cannot be revoked, so a claim baked into one outlives the thing it claims. And it is deliberately not a header the client supplies, because a call site that forgets to send it acts in whatever the fallback is — silently, which is the shape of the defect this replaced. What makes it safe is that `requireMembership` only ever uses it to **select among memberships that already exist**: a value naming an organization the caller does not belong to selects nothing and falls back, so the column can never widen what anybody reaches, and removing a member takes effect on their very next request. Asserted in `backend/tests/integration/tenancy.spec.ts`.

**The API key is the second credential, and the first that is not a person** ([`features/0019`](../../features/0019-api-keys-and-read-only-public-api.md)). Its properties, in one place: 32 bytes of CSPRNG output, presented as `vpk_<prefix>_<secret>`; stored as a SHA-256 with an indexed public prefix, never in plaintext; shown once at creation and never retrievable again; revocable, and read from the database on every request so revocation is immediate; and carrying no user, so `Membership.role` does not apply to it and no employee's departure can break a customer's integration. Its entitlement is re-checked per request, so an organization that downgrades stops reading at the next call rather than whenever somebody remembers the key exists — a `402`, not a `401`, because nothing about authentication failed. It reaches **read-only** endpoints, scoped to one organization, and it cannot mint further keys — key management stays on the session-authenticated API precisely so that one leaked key is not permanent access.

Two consequences of it being a bearer credential that lives in somebody's CI system: `lastUsedAt` exists so a forgotten key can be told from a live one before revoking it, and the `vpk_` marker exists so a leaked key is recognisable as *this product's* credential in a log or a repository scan.

These are the whole external attack surface. Three of the four write paths are rate limited, and so is `GET /api/forms/public/:shareId` since [`features/0057`](../../features/0057-security-review.md) — 600 per 10 minutes and address, generous because a whole school may share one. The PDF route is not: it requires a signature this service issued, which bounds who can call it at all.

**Author-supplied regex is compiled by RE2, and degrades to no constraint.** A `pattern` that the engine cannot compile — one stored before validation existed, or an engine that failed to load — is logged and treated as *no pattern constraint*, never thrown. Throwing would restore the 500 this fixed; rejecting would punish a respondent for the author's mistake. `pattern` is a formatting convenience that nothing downstream trusts, so unconstrained is the right degradation — but do not read the field as a guaranteed-enforced rule.

**`POST /api/billing/webhook` has no rate limiter, and rule 2 below requires that to be argued in writing** ([`features/0013`](../../features/0013-stripe-subscriptions.md)). The argument is that the signature is a strictly *stronger* gate than a limiter, not a weaker one: an unsigned or forged request is rejected before any work at the cost of one HMAC, so there is no expensive path behind it to protect, and there is no enumeration to slow down because the endpoint returns nothing an attacker can learn from. What a limiter *would* throttle is **Stripe's own retries** — and every dropped retry is a subscription state this application never learns about: a customer who paid and did not get the plan, or one who cancelled and kept it. The failure mode of adding the limiter is worse than the failure mode it prevents. `backend/tests/billing.spec.ts` asserts that 40 unsigned requests all answer `400` and none answers `429`, so the absence is deliberate and stays deliberate.

Two more things about that route are security-relevant and easy to break. **It must stay mounted above `express.json()`** — Stripe signs the exact bytes it sent, so a parsed-and-restringified body fails every signature check, silently and totally, leaving an endpoint that answers while activating nobody. And **it answers `200` to anything it verified but did not act on** — a duplicate, an unknown event type, an unresolvable organization — because any other status makes Stripe retry forever and eventually disable the endpoint, which would take every real customer's subscription updates down with it. See [04-backend-patterns §10a](./04-backend-patterns.md).

**No card data is stored anywhere in this system, and none ever reaches this origin.** Checkout and the Customer Portal are hosted by Stripe; the application holds only opaque Stripe identifiers (`cus_…`, `sub_…`, `price_…`) in `subscriptions`. There is no PAN, no last four digits, no expiry and no card token. That is a deliberate architectural choice rather than a gap — Stripe Elements or any in-app card form would move the PCI surface onto this origin, and deciding otherwise is a security decision, not a UI one. None of those identifiers is exposed to the client either: `GET /api/organizations/entitlements` returns only `status`, `currentPeriodEnd` and `cancelAtPeriodEnd`.

**The anonymous form payload now carries one bit about the owner's plan, and exactly one.** `GET /api/forms/public/:shareId` returns `showBranding` ([`features/0014`](../../features/0014-close-the-subscription-surface.md)). Everyone holding a share link sees it, so the boundary was drawn as tightly as the feature allows: a boolean, computed on the server, with no plan name, no limit, no usage, no subscription and no organization id anywhere in the response. It does disclose *paid versus not paid* — unavoidably, since the mark is rendered or not — and that is the whole disclosure. The alternative implementation, sending the plan and letting the SPA decide, would have published the customer's billing state to every respondent and quietly undone the rule that the response limit answers `404` there instead of `402`.

**`UsageCounter` is not personal data**, and the judgement is recorded here so the next reader does not have to make it again. It holds an organization id, a `YYYY-MM` string and a count. It says nothing about who submitted, from where, or what they answered — a count of submissions per tenant per month is business telemetry about a customer *organization*, not about a person, and it is not linkable to a respondent. It therefore adds no row to the data inventory and nothing to an erasure request. Note the direction this cuts: because it is not personal data, it is also **not deleted** by a respondent-facing erasure, which is the correct outcome for a billing meter.

**The tenant boundary is one filter, and it is the whole of multi-tenancy.** Every form query is scoped by `organization: { memberships: { some: { userId } } }` ([04-backend-patterns §9](./04-backend-patterns.md)). A cross-tenant read is a `404`, never a `403`, so no endpoint confirms that a form id exists. `backend/tests/integration/tenancy.spec.ts` asserts that on every affected route, and all eight of its tests fail if the filter is removed — which was verified rather than assumed.

**A rate-limit store that fails, fails closed — except for uploads.** `POST /api/upload` is authenticated, parses one document at a time whatever the count says, and is how an edited document is saved, so there an outage lets requests through. Everywhere else `passOnStoreError` is set explicitly to `false` in `middleware/rateLimit.ts`, and rule 2 below requires the choice to be argued rather than defaulted into ([`features/0018`](../../features/0018-shared-rate-limit-store.md)).

The argument: the two candidate behaviours are *a Redis outage rejects limited requests* and *a Redis outage lets every limited request through*. The second is not a degraded limiter, it is **no limiter at all on the entire unauthenticated write surface** — login, registration, refresh, invitation acceptance and public submission — for as long as the outage lasts, while every request answers 200 and nothing in the logs says the control has gone. The first is an outage: loud, immediately visible, and recoverable in one step by emptying `REDIS_URL` and restarting, which returns the process to per-instance limits rather than to none. A security control that silently disappears under exactly the conditions an attacker might cause is worse than one that breaks noisily. `backend/tests/integration/rate-limit-failure.spec.ts` asserts it, including that ten requests against a dead store never answer 200.

Two properties make that survivable rather than fragile, and both are tested: the client is bounded (about two seconds, `services/redis.ts`), so an unreachable Redis cannot hang authentication the way an unbounded one hung the embed enqueue in [`features/0017`](../../features/0017-job-queue-for-pdf-embedding.md); and `REDIS_URL` unset remains fully supported, so this never becomes a hard dependency.

**A shared store does not forget.** Counters now survive a restart, which is the fix — and it removes the accidental unlock that redeploying used to be. Somebody who exhausts the login limit stays limited for the rest of the window; [08-operations](./08-operations.md) carries the one command that clears an identity, and there is no self-service unlock (which is also why account-level lockout stays deferred: it needs that flow designed with it).

**Per-IP is only as good as `req.ip`.** That depends on `trust proxy`, configured from `TRUST_PROXY_HOPS` in `app.ts` and defaulting to trusting nothing. Set too high — or to `true` — and the client can forge its own identity through `X-Forwarded-For` and bypass every limiter. See [08-operations](./08-operations.md#configuration). With a shared store its blast radius is larger than it was: a collapsed `req.ip` now exhausts one counter for every user at once, across every replica, and restarting no longer clears it.

## Findings

Severity is about impact on the product's ability to be sold and trusted, not CVSS.

| # | Finding | Severity | Where |
|---|---|---|---|
| ~~S1~~ | ~~**Uploaded PDFs are served publicly and permanently.**~~ **Resolved** ([`features/0006`](../../features/0006-signed-expiring-urls-for-uploaded-pdfs.md)). `express.static` is gone. A PDF is reachable only through `GET /uploads/pdfs/:token/:filename`, where the token is an HMAC-SHA256 over the filename **and** an expiry, minted per read by `services/pdf-url.ts` and never persisted. A leaked URL now stops working on its own. Two limits worth knowing: the link is a **bearer capability** for its lifetime — anyone holding it can fetch that PDF, there is no per-viewer binding — and revocation is all-or-nothing (rotate `JWT_SECRET`, or delete the file). Per-file revocation is in [`docs/BACKLOG.md`](../BACKLOG.md). | ~~High~~ | `backend/src/services/pdf-url.ts` |
| ~~S2~~ | ~~**No rate limiting anywhere.**~~ **Resolved** ([`features/0002`](../../features/0002-rate-limiting-on-public-write-paths.md)), and the store residual is closed too ([`features/0018`](../../features/0018-shared-rate-limit-store.md)): with `REDIS_URL` set the limiters count in one shared store, so the limit belongs to the service rather than to whichever replica answered. Without it they count per process, which is correct at one replica and is the rollback. **One limit remains deliberately absent** and is tracked in [`docs/BACKLOG.md`](../BACKLOG.md): account-level lockout. | ~~High~~ | `middleware/rateLimit.ts`, `services/redis.ts` |
| ~~S3~~ | ~~**Author-supplied regex executed on a public endpoint.**~~ **Resolved on the server** ([`features/0004`](../../features/0004-safe-author-supplied-regex.md)) and **now in the browser too** ([`features/0035`](../../features/0035-bounded-pattern-validation-in-the-browser.md)). Patterns are compiled by RE2 on the API, which cannot backtrack, so execution is linear in input length: the case that took 155 s on a native `RegExp` now takes 0.05 ms. Patterns are also validated when stored, so an invalid one is rejected with a `400` instead of turning every later submission into a 500. The respondent's browser kept the backtracking engine until 0035 — see below. | ~~High~~ | `backend/src/services/pattern-validator.ts`, `frontend/src/services/pattern-check.ts` |
| ~~S4~~ | ~~**JWT in `localStorage`, 7-day lifetime, not revocable.**~~ **Resolved** ([`features/0008`](../../features/0008-session-hardening.md)). The long-lived credential is an `httpOnly` cookie an XSS cannot read; the access token it can read is in memory and lasts 15 minutes; and logout now actually ends the session. What remains: an access token cannot be revoked within its lifetime, so the worst case is **15 minutes** of access rather than seven days. | ~~High~~ | `backend/src/services/refresh-token.ts`, `frontend/src/services/api.ts` |
| ~~S5~~ | ~~**No security headers.**~~ **Resolved** ([`features/0007`](../../features/0007-security-headers-and-csp.md)). `helmet` sets the header set on every API response, and the SPA carries a CSP built in `frontend/vite.config.ts`. Three limits worth knowing, all deliberate: `style-src` needs `'unsafe-inline'` (measured — see below); the SPA policy is a `<meta>` element, so `frame-ancestors`, `report-uri` and `sandbox` cannot be expressed and must come from the production host; and there is no violation reporting. | ~~Medium~~ | `backend/src/app.ts`, `frontend/vite.config.ts` |
| S6 | **Uploads are not scanned.** A file is accepted on mimetype plus a `pdf-lib` parse, then stored and served back to browsers from our own origin. | **Medium** | `middleware/upload.ts` |
| S7 | **Partly closed** ([`features/0032`](../../features/0032-respondent-notice-and-ip-collection.md)). `ipAddress` and `userAgent` are now stored only when the form's author turns `Form.collectsRespondentMetadata` on, which is **off by default**, and the public form carries a notice saying where the answers go and — only when true — that the address is recorded. **What is still open:** there is no retention limit (it needs a scheduler this codebase does not have), the addresses collected before this change are still stored, and a respondent still has no way to reach or erase their own answers. Whatever the form author asks for in the fields themselves — which in the target market means health, financial or employment data — is unchanged and is the author's basis, not ours. | **Medium** (legal: high) | `routes/responses.ts` · `routes/forms.ts` |
| S8 | ~~**No account deletion and no data export.**~~ — **closed.** Erasure in [`features/0029`](../../features/0029-account-deletion-and-real-erasure.md) (`DELETE /api/account`) and portability in [`features/0030`](../../features/0030-account-data-export.md) (`GET /api/organizations/export`). Note what is still true: a **respondent** has no way to reach their own answers, which belongs with the respondent notice in S7 and is filed. | **Medium** (legal: high) | `routes/account.ts` · `services/organization-export.ts` |
| S9 | **The error handler logs full error objects** with `console.error`, including whatever a Prisma error carries in its parameters. With no log redaction and no structured logging, secrets and PII can land in stdout. | **Medium** | `middleware/errorHandler.ts` |
| S10 | **No account-level lockout and no breach check.** The policy half is closed in [`features/0057`](../../features/0057-security-review.md): 8 characters and not one of the most used. | **Medium** | `routes/auth.ts` |
| ~~S12~~ | ~~**`Form.pdfUrl` had no owner, so a share link was a capability to another tenant's document.**~~ **Resolved** ([`features/0039`](../../features/0039-uploads-belong-to-an-organization.md)). `createFormSchema` and `updateFormSchema` accepted any `z.string()` and `canonicalPdfUrl` validated shape alone — and **the filename is not a secret**: `signPdfUrl` puts it in the URL path and `GET /api/forms/public/:shareId` hands that to every respondent, because their browser has to fetch the document. So anyone ever sent a share link could create their own form on that key and be issued fresh signed URLs indefinitely, surviving the original being unpublished or deleted — S1's expiry defeated without forging anything. It ran backwards too: `collectOrphanDocuments` keeps a key while any surviving form references it, so the stranger's row **pinned the victim's document alive against the victim's own deletion request**, quietly falsifying S8's erasure. A `pdfUrl` must now name an `Upload` row owned by the acting organization. Note the rejection is one `400` for "not yours" and "does not exist" alike — two answers would be an enumeration oracle. | ~~High~~ | `backend/src/services/uploads.ts` |
| S11 | **`viewCount` is incremented by any anonymous GET**, so the only usage metric the product has is trivially forgeable — and it is the kind of number a usage-based plan would eventually meter on. | **Low** | `routes/forms.ts` |

Correctly handled today, and worth not regressing: uploaded PDFs are reachable only through a signed, expiring URL, the URL persisted in `Form.pdfUrl` is always the unsigned canonical one, and it may only name a document the acting organization uploaded; ownership failures return 404 rather than 403; the public form endpoint strips `userId`; the 500 handler never leaks internal messages; user selects are explicit so `passwordHash` cannot escape; CORS is pinned to a single configured origin; the service refuses to start without `JWT_SECRET`.

## The session model

Two credentials, deliberately split, because they have opposite requirements.

| | Access token | Refresh token |
|---|---|---|
| What it is | JWT, HS256, `{userId}` | 32 random bytes |
| Lifetime | 15 minutes (`JWT_ACCESS_TTL`) | 7 days (`REFRESH_TOKEN_TTL_DAYS`) |
| Where the browser keeps it | A module variable in `services/api.ts`. Never `localStorage`, never a cookie | `httpOnly` cookie, `Path=/api/auth` |
| Readable by page JavaScript | Yes | **No** |
| Revocable | **No** — verifying it must not cost a database round trip | Yes, via `revokedAt` |
| Sent with | `Authorization: Bearer`, on every API request | The cookie, only to `/api/auth/*` |

**Why the access token is not in the cookie too.** Moving everything to a cookie is the obvious reading of "use `httpOnly`", and it would have been worse. A `Bearer` header cannot be set by a cross-site request, so the entire API is CSRF-immune as it stands; the moment a cookie authenticates a write, every one of those routes becomes forgeable and needs a defence it does not have. Splitting the two keeps the long-lived credential unreadable **and** keeps the CSRF surface at exactly two endpoints, which is small enough to guard properly and to test.

**Rotation and replay.** Each refresh issues a new token and revokes the one presented. If an already-revoked token is presented, it was either captured and replayed or the client retried — indistinguishable from the server — so the whole `family` is revoked. The legitimate user logs in again; the attacker gets nothing. Silently allowing it is what makes rotation decorative.

**The client side has one non-obvious requirement:** the refresh-on-401 in `services/api.ts` is single-flight. Several requests failing at once would otherwise each start a refresh, and with rotation the second presents an already-exchanged token — the server reads it as replay, kills the family, and the user is logged out by the mechanism meant to keep them signed in. Tabs share the cookie, so the request also runs under a Web Lock (`session-refresh`) that makes them take turns. Any other client using the cookie must do the same.

### What the session model does not cover

- **An access token cannot be revoked within its lifetime.** Logging out, or revoking a stolen session, stops the refresh but leaves any access token already issued working for up to 15 minutes. Shortening it further trades user-visible latency for that window; making it revocable means a database read on every authenticated request. The 15 minutes is the deliberate middle.
- **`SameSite=Lax` requires the SPA and the API to be same-site**, which is a deployment property nothing in the code enforces. Development is same-site (`localhost` on two ports), so this will look fine locally and fail in production if the two are put on unrelated domains. The requirement is in [08-operations](./08-operations.md); `SameSite=None` is not a fix, because Safari and Firefox block third-party cookies outright.
- **No idle timeout and no session listing.** A refresh token lives 7 days regardless of use, and a user cannot see or revoke their other sessions. Filed in [`docs/BACKLOG.md`](../BACKLOG.md).
- **No account-level lockout** (S10), unchanged by this work.

## Invitations are bearer capabilities

There is **no email service in this application** — no provider, no dependency, no configuration. An invitation therefore produces a link the inviter copies and delivers themselves, the same idiom as the `shareId` public form link. That makes it the same class of thing as the signed PDF URL in [`features/0006`](../../features/0006-signed-expiring-urls-for-uploaded-pdfs.md): whoever holds it can spend it.

What bounds it:

| Control | How |
|---|---|
| Unguessable | 32 bytes of CSPRNG output, base64url |
| Not recoverable from the database | Stored as a SHA-256; the raw token exists only in the response that creates it |
| Expiring | `INVITATION_TTL_HOURS`, default **72** |
| Single-use | `acceptedAt` is set inside the accepting transaction |
| Cancellable | `revokedAt`, set by `DELETE /api/organizations/invitations/:id`. **A JWT would not have been** — the same reason it was rejected for sessions in [`0008`](../../features/0008-session-hardening.md) |
| Bound to one address | Accepting while signed in as a different email is refused with `409`, not silently granted — a forwarded link must not put the wrong person inside a customer's organization |
| Throttled | `POST /api/organizations/invitations/accept` is unauthenticated by design and carries a named per-IP limiter. Unknown, expired, revoked and already-accepted tokens all answer identically, so it is not an oracle |

**What this does not do:** nothing notifies the invited person. If the inviter loses the link before sending it, the invitation is unusable and has to be revoked and reissued. An email provider is filed in [`docs/BACKLOG.md`](../BACKLOG.md); it wants the job queue that arrives at step 9 of the [build order](./10-saas-roadmap.md#build-order).

### Two rejections, two codes

| Situation | Status | Why |
|---|---|---|
| Not a member of the organization | `404` | A `403` confirms the resource exists. Unchanged from [`0009`](../../features/0009-organizations-own-resources.md) |
| A member whose role does not allow it | `403` | They already know it exists — they are inside the organization. Hiding it tells them nothing and makes the product feel broken |

Both are asserted on the same endpoint in `backend/tests/integration/organization-roles.spec.ts`. This mirrors the `402` / `403` split the roadmap specifies for plan limits versus permissions.

**Since [`features/0015`](../../features/0015-team-plan-and-purchased-seats.md) a plan limit gates access to a tenant, and that is why the split has to hold precisely.** `POST /organizations/invitations` is the one endpoint that can answer either: a plan limit (`402`, no free seat) or a permission failure (`403`, an admin trying to hand out `owner`), on the same request shape. The order in the handler is deliberate — role first, "already a member" second, seats last — and both directions of getting it wrong are real:

- Answering `402` where `403` belongs tells a member who may not invite anybody that the organization is out of seats. That is the organization's billing state, disclosed to somebody who was not allowed to ask, and it sends them to a screen only an owner can act on.
- Answering `403` where `402` belongs tells an owner they lack permission over their own organization, which is false and unactionable.

The `402` is only ever seen by an authenticated member of the organization who was allowed to make the request. **It still never reaches a respondent** — no public path gained one — and inviting is not a public path.

Note also what the limit does **not** do: refusing a seat removes nobody. A plan that shrinks below the number of people already in the organization keeps every membership and every pending invitation, so a billing event can never revoke somebody's access to data they had ([04-backend-patterns §10](./04-backend-patterns.md)).

## Closed registration, and the three ways it could have leaked

`REGISTRATION_MODE=invite_only` shuts `POST /api/auth/register` behind a shared code held in `REGISTRATION_CODE` ([`features/0033`](../../features/0033-close-public-registration.md)). It is a beta gate, not a security control — the code is shared and forwardable by design — but building it touched three things that *are*.

**The refusal comes before the email lookup.** The natural place to put a gate is after validation, next to the other business rules; there, the handler has already answered `400 Email already registered` for a known address and would answer `403` for an unknown one. That difference is an account-enumeration oracle, readable by anybody, and it would have been introduced by a feature whose entire purpose is to keep strangers out. The gate is the first statement after the schema parse, and `tests/auth.spec.ts` asserts `prisma.user.findUnique` is never reached.

**A missing code and a wrong code are one answer.** `codeMatches` returns false for both and the handler raises one `AppError` with one message.

**The comparison is constant time.** `config/registration.ts` hashes both sides with SHA-256 and compares with `crypto.timingSafeEqual`, the same shape as `services/api-key.ts`. Hashing first is what makes it writable at all: `timingSafeEqual` throws on a length mismatch, so comparing raw strings would leak the code's length through an exception. `registerRateLimit` bounds guessing.

**`GET /api/auth/registration` carries no rate limiter**, which is the second exemption in this repository after the Stripe webhook, so it needs the same standard of argument. It takes no input, reads no database and returns one enum from `process.env`; there is nothing to exhaust that a static file would not also expose, and nothing to guess. It returns the mode **alone** — never the code, its length, or whether one is configured — and that a deployment is invitation-only is the message the signup screen has to display anyway.

**What it deliberately does not close:** `POST /api/organizations/invitations/accept`, which also creates accounts. A gate over every path that creates a `User` was the obvious implementation and is the wrong one — the person redeeming a single-use, expiring, address-bound token was already admitted by a paying customer, and catching them would lock out the colleagues of exactly the customers the beta exists for. An integration test asserts invitation acceptance still works with registration closed.

This is also **not** a login control. Account-level lockout on repeated failed logins is unchanged and still open (S10 in [Findings](#findings)).

## The same pattern, two engines, and why the browser still needs a bound

[`features/0004`](../../features/0004-safe-author-supplied-regex.md) closed S3 on the API and left the other half open: `frontend/src/composables/useFormValidation.ts` still ran the author's pattern through `new RegExp` in the **respondent's** browser, on every keystroke of a public form. [`features/0035`](../../features/0035-bounded-pattern-validation-in-the-browser.md) closed it.

**The severity was higher than it had been filed at, and the reason is that the two engines disagree.** RE2 and JavaScript were compared directly against this code:

| Pattern | RE2 (what the server stores) | Native `RegExp` (what the respondent ran) |
|---|---|---|
| `^(a+)+$` | **accepted**, linear, 0.05 ms | **accepted**, catastrophic |
| `(?P<n>a)` | **accepted** | `SyntaxError` |
| `(?=.*\d).{8,}` | rejected — `invalid perl operator: (?=` | accepted |

The first row is the finding. `^(a+)+$` passes `checkPattern` because RE2 has no reason to object, so it is stored — and then hangs the tab of everyone who fills in that form. Measured while building 0035: still running after **25 seconds** on 41 characters. **The server-side fix did not make this safe; it moved where the unsafe engine ran.**

**The remedy is different from the server's, and deliberately so.** `pattern-validator.ts` argues that a synchronous `test()` cannot be bounded by a timeout, because the event loop is what it blocks — true, and why the API needs an engine that cannot backtrack. A browser has a second thread it may **kill**: the pattern runs in a Worker and `terminate()` stops it mid-`test()`. Verified in real Chromium: ordinary patterns answer in 0.3 ms, `^(a+)+$` is killed at 50 ms, and the page stays responsive.

**RE2 was deliberately not shipped to the browser.** WebAssembly needs `'wasm-unsafe-eval'` in `script-src`, weakening the one directive [`features/0007`](../../features/0007-security-headers-and-csp.md) measured and kept tight — on every page, including the public form — and it would add hundreds of kilobytes to what a respondent downloads. The Worker needs no CSP change at all: `worker-src 'self' blob:` is already there for pdf.js.

**So the two engines still disagree, and the browser now declines to judge what it cannot read.** A pattern that does not compile there, or does not finish in time, produces **no client-side verdict and no error message** — never a failure invented against the respondent, because what failed is our ability to read the rule, not the value they typed. The server checks the same rule with an engine that can always read it, and remains authoritative.

**The author is warned now** ([`features/0036`](../../features/0036-pattern-authoring-with-a-slowness-warning.md)), which is the half 0035 could only contain. The editor's pattern box runs **two checks, in two places, and neither is sufficient**:

- **`POST /api/forms/fields/check-pattern` says whether it may be stored.** Only the server can: RE2's rules are not JavaScript's, so deciding it in the browser would mean keeping a second copy of the engine's grammar. An invalid pattern is shown with RE2's own message and **never reaches the store** — `pattern` is validated inside `createFieldSchema`, so an invalid one fails the whole bulk save and would take every other unsaved edit on the form with it.
- **The browser says whether it will be usable**, by probing the pattern through the same killable Worker with `describePattern`. RE2 is linear, so it has nothing to say about `^(a+)+$`; only a backtracking engine reveals it.

Two properties of that warning are deliberate. **Slow warns, it never refuses** — a probe can show a pattern *is* slow and never that it is safe, because the input that triggers backtracking depends on the pattern, so refusing on it would block legitimate patterns on a guess. And **only a timeout counts as slow**: `describePattern` also reports "this engine cannot compile it" and "there was no worker to ask", and reporting `(?P<n>a)` as slow would be a false alarm of the kind that teaches people to ignore warnings.

Measured in real Chromium against the probe inputs the editor actually uses: `^(a+)+$`, `^(\d+)*$` and `^([0-9]+)*$` are all flagged, while `^[0-9]+$`, a postcode pattern and an email pattern are not.

## Uploaded PDFs leave this origin's disk, and the headers do not go with them

[`features/0016`](../../features/0016-object-storage-for-uploaded-pdfs.md) moved PDF bytes behind `services/pdf-storage.ts`, so on the `s3` driver a customer's documents sit in a bucket. Three properties are load-bearing and none of them changed:

- **The route did not change.** The only way to a PDF is still `GET /uploads/pdfs/:token/:filename`, signed by `services/pdf-url.ts` and expiring after `UPLOAD_URL_TTL_SECONDS`. The object store is read *behind* that check, and the bytes are streamed through this API.
- **Provider presigned URLs were deliberately not used.** Redirecting the browser to a presigned S3 URL is the obvious optimisation and it would have undone this: the response headers below are set by *this* route, and a bucket only sends them if every object was uploaded with the right metadata. It would also move expiry from `verifyPdfToken` to the provider, and put the bucket's structure in a URL handed to every anonymous respondent. The cost of not doing it is that read bytes flow through the API process, which is the accepted trade.
- **The headers still come from this API**, because it still serves the bytes: `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: private, no-store`, and the deliberate `Cross-Origin-Resource-Policy: cross-origin`. They exist because **the bytes are attacker-supplied** — anyone with an account can upload a PDF — and they are what stop a hostile document acting as one. Verified against a live S3 endpoint, not assumed.

**The bucket must be private.** Nothing in this design ever wants a publicly readable object: a public bucket serves customer documents to anyone who guesses a key, with no token, no expiry and none of the headers above — which is precisely the `express.static` exposure [`features/0006`](../../features/0006-signed-expiring-urls-for-uploaded-pdfs.md) removed, reintroduced from the storage side. See [08-operations](./08-operations.md).

**Deleting a form now deletes its PDF** ([`features/0029`](../../features/0029-account-deletion-and-real-erasure.md), `services/pdf-gc.ts`), which closes the half of this that mattered most on object storage — a document the customer deleted was otherwise data retained, and billed for, indefinitely. **And the document a form may point at is now one the organization uploaded** ([`features/0039`](../../features/0039-uploads-belong-to-an-organization.md), S12), which is what makes that deletion reliable rather than defeasible by a stranger's row.

Unchanged and still open: **revocation is all-or-nothing** — withdrawing access to one PDF still means rotating `JWT_SECRET` or deleting the file. In [`docs/BACKLOG.md`](../BACKLOG.md).

## Where the headers actually are

The single most important thing to know before changing anything here: **a CSP constrains a document, and `backend/src/app.ts` never serves one.** It serves JSON and one PDF; `frontend/index.html` is served by Vite in development and by whatever hosts the built assets in production. So the work splits in two, and mounting `helmet()` alone would have closed the finding on paper while leaving the XSS path untouched.

| Delivered by | Covers | Set in |
|---|---|---|
| `helmet` | Every API response: `nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy`, `X-Frame-Options`, and no `X-Powered-By` | `backend/src/app.ts` |
| A per-response `setHeader` | The signed PDF route: `default-src 'none'; object-src 'none'; frame-ancestors 'none'; sandbox`, plus `X-Frame-Options: DENY` | `backend/src/app.ts`, in the `/uploads/pdfs/:token/:filename` handler |
| A `<meta http-equiv>` injected at build time | The SPA — the origin that actually runs application code | `frontend/vite.config.ts` (`buildCsp`) |

Two headers are deliberately **not** what a default install would give:

- **`contentSecurityPolicy: false` in the `helmet()` call.** Not an oversight. A policy on a JSON response governs nothing, and asserting its absence is a test in `backend/tests/security-headers.spec.ts` precisely so nobody "fixes" it.
- **`Cross-Origin-Resource-Policy: cross-origin` on the PDF route only**, overriding helmet's `same-origin` default. The SPA is a different origin and must fetch that file; under the default every PDF in the editor and every published form silently fails to render. The access control there is the signed token, not the origin ([`features/0006`](../../features/0006-signed-expiring-urls-for-uploaded-pdfs.md)).

**HSTS is off by default**, behind `ENABLE_HSTS`. A browser that receives `Strict-Transport-Security` from `localhost` forces HTTPS on `localhost` for every port afterwards. The deployment turns it on where TLS terminates ([08-operations](./08-operations.md)).

### What the SPA policy does not cover

- **`style-src` requires `'unsafe-inline'`.** This was measured, not assumed: under `style-src 'self'` a single editor session produces 423 violations — 373 with `effectiveDirective: style-src-attr` (Vue `:style` bindings and the editor's absolutely positioned field overlays) and 50 with `style-src-elem` (PrimeVue 4 injecting its theme at runtime). Because both shapes occur, splitting into `style-src-elem` and `style-src-attr` grants the same permission with more words — it was tried. A nonce is not available: nonces are per-response and `index.html` is a static asset. Narrowing this means changing how the app styles things, not how the policy is written.
- **`frame-ancestors`, `report-uri` and `sandbox` are absent.** A `<meta>`-delivered policy cannot express them; browsers ignore them and warn. They must be sent as a real header by whatever serves the SPA in production — recorded as a deployment requirement in [08-operations](./08-operations.md).
- **There is no violation reporting**, so a policy the app quietly breaks in a browser nobody is watching will not be noticed. That needs somewhere to send reports, which is the structured-logging item (S9). Filed in [`docs/BACKLOG.md`](../BACKLOG.md).
- **`script-src` is `'self'` with no `'unsafe-eval'`**, and pdf.js 6 needs neither: it no longer evaluates code. Its image decoders are WebAssembly but run in its worker, which this policy does not reach: the policy is a `<meta>` in the page, and a worker takes its own from its response. A `script-src` header added to every file would reach it. If a future change reintroduces a library that needs `eval`, the cost is the whole point of this policy — treat it as a design decision, not a config tweak.

## Recommended order of work

Ordered by risk removed per unit of effort, not by severity alone:

1. ~~**Rate limiting** (S2)~~ — done.
2. ~~**A regex guard** (S3)~~ — done.
3. ~~**`helmet` plus a CSP** (S5)~~ — done. Cheaper than expected on the API and more subtle on the SPA, for the reason in **Where the headers actually are** below.
4. ~~**Signed, expiring URLs for PDFs** (S1)~~ — done, on local disk. `services/pdf-url.ts` is the seam the move to object storage in [08-operations.md](./08-operations.md) replaces with presigned S3/R2 URLs; nothing else builds an `/uploads` path.
5. ~~**Token handling** (S4)~~ — done ([`features/0008`](../../features/0008-session-hardening.md)). See **The session model** below for what it does and does not cover.
6. **A privacy layer** (S7): a retention policy per form, an IP-collection toggle and a respondent notice on the public form. ~~Account deletion~~ and ~~per-account export~~ are done ([`features/0029`](../../features/0029-account-deletion-and-real-erasure.md), [`features/0030`](../../features/0030-account-data-export.md)); S8 is closed.
7. **Structured logging with redaction** (S9), which is also the observability prerequisite in [08](./08-operations.md).

## Data inventory

Needed for any privacy policy, DPA or security questionnaire, so it is maintained here rather than reconstructed under time pressure.

| Data | Subject | Where | Lawful basis (intended) | Retention today |
|---|---|---|---|---|
| Email, name, password hash | Account holder | `users` | Contract | Until the account holder deletes it — `DELETE /api/account` erases the row immediately, with no grace period ([`features/0029`](../../features/0029-account-deletion-and-real-erasure.md)) |
| Uploaded PDF, **and the filename the customer gave it** | Account holder | Local disk or an object store, served only through a signed expiring URL; the ownership record is the `uploads` table, which stores `key`, `original_name`, `size` and who uploaded it. **`original_name` is customer-chosen free text** and routinely carries a name (`John_Smith_passport.pdf`) — it is display only, never used to build a path, and goes with the document | Contract | Until no form references it any more, at which point `services/pdf-gc.ts` removes the object and its `uploads` row ([`features/0029`](../../features/0029-account-deletion-and-real-erasure.md), [`0039`](../../features/0039-uploads-belong-to-an-organization.md)). That is the last form being **deleted** or, since [`features/0046`](../../features/0046-editor-save-collects-the-replaced-document.md), being **repointed** at another document — so an edit saved in the editor erases the version it replaced rather than retaining it indefinitely. Documents orphaned before those existed are still stored, and finding them is filed |
| Form and field definitions | Account holder | `forms`, `fields` | Contract | Until the form is deleted |
| Answer values | **Respondent** | `answers` | The form author's basis; we are the processor | Indefinite |
| Answer values, **again, as an export path** | **Respondent** | `GET /api/v1/forms/:id/responses` and `.csv`, reachable by an API key | The form author's basis; we are the processor | Not stored by this route — but it is a standing, machine-usable way out of the building, held by a credential that may sit in a customer's CI system for a year ([`features/0019`](../../features/0019-api-keys-and-read-only-public-api.md)). It is bounded by two live checks rather than by anything remembered at mint time: the key row is read on every request (so revocation is immediate) and so is the plan (so a downgrade closes the path at the next call) |
| Everything above, **again, as a single export** | Account holder **and respondent** | `GET /api/organizations/export`, streamed and never stored | Contract, and the data subject's right to portability | Not stored by this route — but it is the widest way out of the building this product has: one request produces every form, every answer, every respondent IP address and user agent the organization holds. It is bounded by three live checks rather than anything remembered: the caller's membership and role are re-read per request, the scope is the **active** organization only, and it is rate limited per user (5/hour by default). Note the honest limit of the role check — a member can already assemble the same data one form at a time through the per-form CSV ([`features/0030`](../../features/0030-account-data-export.md)) |
| API key hash, prefix, name, usage timestamps | Account holder (the organization) | `api_keys` | Contract | Until revoked and the organization is deleted (`onDelete: Cascade`) |
| Answer values, **a third time, as an outbound push** | **Respondent** | Sent in the body of `response.created` to a URL the customer chose | The form author's basis; we are the processor | Not stored by us at all — but it leaves the building on somebody else's schedule, and where it lands is the customer's system ([`features/0020`](../../features/0020-outbound-webhooks.md)) |
| Webhook endpoint URL, encrypted secret, delivery metadata | Account holder (the organization) | `webhook_endpoints`, `webhook_deliveries` | Contract | Until the endpoint is deleted (`onDelete: Cascade`). **The delivery log holds no payload**, deliberately: it would otherwise be a copy of respondent answers that outlives the form they came from |
| IP address, user agent | **Respondent** | `responses` | The form author's, disclosed to the respondent in the notice on the public form | **Not collected unless the form's author turns it on** ([`features/0032`](../../features/0032-respondent-notice-and-ip-collection.md)), and then indefinitely — there is no retention limit, because there is no scheduler. Rows written before that change keep what they hold |
| Declared name | **Respondent** | `responses.respondent_name`; leaves through the per-form listing and CSV, `/api/v1` responses and CSV, the `response.created` webhook and the organization export — **not** the organization-wide listing | The form author's, disclosed on the public form, which says it is stored as typed and not verified | **Not collected unless the form's author turns it on** ([`features/0054`](../../features/0054-declared-respondent-name.md)); then until the response is deleted with its form or organization. Not verified, never linked to an account, and kept out of the localStorage draft on the respondent's device |
| Exception message, stack, request id, route name | Account holder — **and never a respondent** | Sent to Sentry when `SENTRY_DSN`/`VITE_SENTRY_DSN` is configured; not stored by us | Legitimate interest (keeping the service working) | Held by Sentry on its own retention, so it belongs on the subprocessor list below. What leaves is an **allowlist** — message, stack, request id, matched route, status, process — never a body, a query string or a header ([`features/0034`](../../features/0034-error-tracking-on-api-and-spa.md)). A stack can still name a variable, which is why the allowlist is the control rather than a filter over everything |
| Stripe customer and subscription identifiers | Account holder (the paying organization) | `subscriptions` | Contract | Until the organization is deleted (`onDelete: Cascade`) |
| Stripe event ids | — | `stripe_events` | Legitimate interest (correct billing) | Indefinite, and deliberately not linked to an organization — see [03-domain-model](./03-domain-model.md) |

**Sentry is a subprocessor whenever a DSN is configured**, and it is the second one on a list this product still does not formally have. Two things bound it, and both are enforced in code rather than promised here. What is sent is an **allowlist**, because the reason a denylist cannot work for the log applies identically: answer values arrive keyed by field id, so their paths are the customer's data and no fixed set of names covers them. The backstop deletes `request`, `user`, `breadcrumbs`, `extra` and `contexts` — the last two added after review found that Sentry's core, which `defaultIntegrations: false` does not govern, serialises a non-`Error` capture into `event.extra`. And **the respondent surface reports nothing at all** — the three routes marked `meta: { public: true }` are excluded at the call site and again in `beforeSend`, so a person filling in a public form is never the subject of an event. Session Replay is not enabled anywhere. Details and the accepted cost are in [08-operations](./08-operations.md#error-tracking).

**Neither Stripe row is card data.** `subscriptions` holds `stripe_customer_id`, `stripe_subscription_id`, `price_id`, a status string and two dates. The name on the card, the card number, the billing address and the invoice history are all held by **Stripe**, which is therefore a subprocessor and belongs on the subprocessor list this product does not yet have (see below). `stripe_events` holds an event id, an event type and a timestamp, and describes no person at all.

That row used to read *"Legitimate interest (anti-abuse) — but not documented, not disclosed, and not currently used for anti-abuse"*, and this document called it the weakest position in the table: data collected for a stated purpose the system does not implement is hard to defend, so either use it for abuse prevention and say so, or stop collecting it. [`features/0032`](../../features/0032-respondent-notice-and-ip-collection.md) took the second option. Collection is off unless the author asks for it, and when they do the respondent is told. What is **not** closed is retention: nothing here deletes anything on a schedule, and saying otherwise would be a claim rather than a control.

## Roles and responsibilities

For form responses the customer is the data controller and this product is the processor. That means the roadmap eventually needs a DPA, subprocessor list, breach-notification path and documented retention. None exists yet — and the subprocessor list is now overdue rather than hypothetical, because **Stripe is a subprocessor** as of [`features/0013`](../../features/0013-stripe-subscriptions.md). This is not premature for B2B — it is the second page of every procurement questionnaire.

## The review of 2026-12-28

[`features/0057`](../../features/0057-security-review.md) read every route, middleware and service that takes outside input. What it found and closed, each with a test that fails on the code before it:

- **Races.** One refresh token presented by several requests at once was exchanged by all of them, which forked the session where reuse detection could not see it; two owners could demote each other and leave none. Both now decide inside the transaction that writes (`rotateRefreshToken`, `assertNotLastOwner`). The SPA takes a browser lock around the refresh, because two tabs share the cookie.
- **Webhooks.** An endpoint answering more than 4 KB, or never finishing, kept its worker slot for ever — three of them stopped delivery for every customer. The address check also missed IPv6 spellings of private addresses (NAT64, 6to4, hexadecimal mapped); it is a `net.BlockList` of ranges now.
- **Disclosure.** Login answered faster for an address with no account. The public form carried the whole row, view count and settings included; its body is written field by field.
- **Our `500` for their mistake.** Broken JSON, a NUL character and a rejected upload answered `500` and were reported to error tracking. They are `4xx`.
- **CSV.** The dashboard download prefixes `'` to a cell a spreadsheet would run. **`/api/v1` does not**: its reader is a program and the prefix would change a published contract, so an integration that writes those values into a spreadsheet has to do this itself.

Checked and left as it was: `redirect` on the login screen cannot leave this origin, because vue-router prepends it.

## Rules for new code

1. **Every new route declares its authentication and authorization explicitly.** A route with neither is a deliberate, reviewed decision, not an omission.
2. **Every new public endpoint ships with rate limiting, or an argument in this document for why not.** Add a named limiter in `middleware/rateLimit.ts` and apply it at the route, the way `authenticate` is applied. Its limit and window come from the environment, so the test suites and CI can set their own without weakening the production default. There are exactly two endpoints without one — the Stripe webhook and `GET /api/auth/registration` — and both arguments are in this document; copy that standard of proof, including a test that the absence is intentional, or add the limiter.

   `/api/v1` carries one, and it is the only limiter here that does not count per IP: an integration calls from one address, so counting by address would give one customer another's budget. It counts per API key and **falls back to the address when there is no valid key**, because the alternative is an unlimited budget for anyone who simply does not authenticate. That fallback is not theoretical — the first draft of the router rejected unauthenticated requests *before* the limiter ran, and `tests/integration/api-rate-limit.spec.ts` is what caught it.
3. **New personal data added to a model updates the inventory above in the same PR.** A field that appears in the schema but not in this table cannot be answered for in an audit.
4. **Never log a whole request, error or entity object.** Log identifiers and the fields you actually need.
5. **User-supplied code-like input** — regex, templates, formulas, file names — is untrusted input with a resource cost, not just a value to validate. Compile it through one audited helper, never at the call site: `backend/src/services/pattern-validator.ts` is the model on the server and `frontend/src/services/pattern-worker.ts` is the only place the SPA may construct a `RegExp`. Remember that a synchronous evaluator **cannot** be bounded by a timeout on the same thread — which is why the server needs an engine that cannot backtrack, and why the browser needs a thread it is allowed to kill.
