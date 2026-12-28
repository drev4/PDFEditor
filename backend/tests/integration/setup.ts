// Setup for database-backed integration tests.
//
// These specs talk to a real PostgreSQL instance. Nothing here is mocked: the
// point of this level is the behaviour a mocked Prisma client cannot express
// (cascades, constraints, transaction rollbacks).
import { beforeAll, beforeEach, afterAll } from 'vitest'
import { workerDatabaseUrl } from './worker-database.js'

if (!process.env.DATABASE_URL) {
  throw new Error('Integration tests require DATABASE_URL to point at a real PostgreSQL database')
}
process.env.DATABASE_URL = workerDatabaseUrl(process.env.DATABASE_URL, process.env.VITEST_POOL_ID!)

// Imported after the line above, never statically: the client reads
// DATABASE_URL when it is constructed, and a static import is hoisted.
const { prisma } = await import('../../src/services/db.js')

const TABLES = [
  'answers', 'responses', 'fields', 'forms', 'usage_counters', 'subscriptions', 'stripe_events',
  'invitations', 'api_keys', 'uploads', 'memberships', 'organizations', 'refresh_tokens', 'users'
]

beforeAll(async () => {
  await prisma.$connect()
})

beforeEach(async () => {
  // Deleted, not truncated: TRUNCATE rewrites every table's files and costs about
  // 300ms whatever they hold, and these hold a handful of rows. Children first.
  // Deleting `users` and `forms` cascades to fields, responses and answers.
  // `refresh_tokens`, `invitations` and `usage_counters` are named explicitly
  // rather than left to the cascade, so a reader can see that sessions,
  // outstanding invitations and the usage meter are cleared between tests too.
  // A counter surviving into the next test would silently spend the next
  // organization's monthly allowance. `stripe_events` is named for the same
  // reason and is *not* reached by any cascade — it deliberately has no
  // relation to an organization — so a Stripe event id left behind would make
  // the next test's replay look like a duplicate and write nothing. `api_keys`
  // is named for the visibility reason rather than the correctness one: it does
  // cascade from `organizations`, but a live credential surviving into the next
  // test is the kind of thing a reader should see cleared rather than infer.
  // `uploads` is named for that same reason: it cascades, and a record saying
  // one organization owns a stored document is exactly the kind of row a reader
  // should see cleared between tests rather than take on trust.
  await prisma.$executeRawUnsafe(
    `DO $$ BEGIN ${TABLES.map(table => `DELETE FROM "${table}";`).join(' ')} END $$`
  )
})

afterAll(async () => {
  await prisma.$disconnect()
})
