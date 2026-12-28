/** The database a given Vitest worker owns: `vuepdf_test` becomes `vuepdf_test_w1`. */
export function workerDatabaseUrl(baseUrl: string, worker: number | string): string {
  const url = new URL(baseUrl)
  url.pathname += `_w${worker}`
  // Prisma's default pool grows with the CPU count, and that many workers would
  // exceed PostgreSQL's default of 100 connections.
  url.searchParams.set('connection_limit', '10')
  return url.toString()
}
