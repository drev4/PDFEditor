# 0057 — Security review, and CSV cells that run

**Status:** done
**Priority:** requested by the repository owner on 2026-12-28
**Branch:** feature/0057-security-review
**Related:** [07-security](../docs/sot/07-security-and-privacy.md#the-review-of-2026-12-28) · [`features/0054`](0054-declared-respondent-name.md)

## Context

The backlog had one known hole, formula injection in the CSV, and nobody had read the whole
surface at once. This does both: every route, middleware and service that takes outside input,
the SPA's sinks and CSP, the images, CI and the dependencies.

## Goal

1. What a respondent types is never run by the customer's spreadsheet. `/api/v1` is unchanged.
2. Every finding that could be reproduced is fixed, with a test that fails without the fix.
3. What needs a decision is in the backlog.

The findings are listed once, in [07-security](../docs/sot/07-security-and-privacy.md#the-review-of-2026-12-28).

## Consequences accepted

- A text answer such as `- milk` arrives in the download as `'- milk`. Numbers and phone
  numbers are left alone.
- New passwords need 8 characters. Existing ones are not checked.
- The `form` of the public endpoint lost the fields the SPA did not read.

## Out of scope

Lockout, breach check, virus scanning, a global limiter: each has its backlog row.
