import type { Request } from 'express'

/** Pagination that a caller cannot use to ask for the whole table at once. */
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

export function pagination(req: Request): { limit: number; offset: number } {
  const requested = Number.parseInt(String(req.query.limit ?? ''), 10)
  const offset = Number.parseInt(String(req.query.offset ?? ''), 10)

  return {
    limit: Number.isInteger(requested) && requested > 0 ? Math.min(requested, MAX_LIMIT) : DEFAULT_LIMIT,
    offset: Number.isInteger(offset) && offset > 0 ? offset : 0
  }
}
