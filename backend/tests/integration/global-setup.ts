import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { PrismaClient } from '@prisma/client'
import type { TestProject } from 'vitest/node'
import { workerDatabaseUrl } from './worker-database.js'

/**
 * One database per worker, so the spec files can run side by side.
 *
 * Every test starts by truncating all the tables, so two files sharing a
 * database would wipe each other's rows mid-test. The configured database is
 * created and migrated here if it needs it, and is then only the template the
 * workers' copies are cloned from: no test writes to it.
 */
export default async function setup(project: TestProject) {
  const baseUrl = project.config.env.DATABASE_URL!
  const template = new URL(baseUrl).pathname.slice(1)

  execFileSync(
    process.execPath,
    [createRequire(import.meta.url).resolve('prisma/build/index.js'), 'migrate', 'deploy'],
    { env: { ...process.env, DATABASE_URL: baseUrl }, stdio: ['ignore', 'ignore', 'inherit'] }
  )

  // PostgreSQL refuses to clone a database somebody is connected to, so this
  // connects to the maintenance one instead.
  const adminUrl = new URL(baseUrl)
  adminUrl.pathname = '/postgres'
  const admin = new PrismaClient({ datasourceUrl: adminUrl.toString() })
  try {
    for (let worker = 1; worker <= project.config.maxWorkers; worker++) {
      const name = new URL(workerDatabaseUrl(baseUrl, worker)).pathname.slice(1)
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`)
    }
  } finally {
    await admin.$disconnect()
  }
}
