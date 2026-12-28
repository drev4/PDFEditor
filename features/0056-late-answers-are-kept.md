# 0056 — An answer to a removed question is kept

**Status:** done
**Priority:** requested by the repository owner on 2026-12-28 ("answers to a deleted question must not be lost")
**Branch:** feature/0056-late-answers-are-kept
**Related:** [03-domain-model](../docs/sot/03-domain-model.md) · [`features/0044`](0044-field-delete-archives-its-answers.md) · [`features/0045`](0045-archived-fields-are-visible-and-restorable.md)

## Context

Answers already stored survived a deletion since `0044`. Answers *on their way* did not: a
respondent opens the form, the author removes a question, the respondent submits. The API
skipped the value with a log line and answered `201`, so nobody was told it was gone.

## Why the obvious approach is wrong

Accepting answers to archived fields is only half. A question with no answers yet was really
deleted, so the common case — the first respondents — had no row for the answer to point at.
Archiving everything would fix that and leave a dead row for each field placed and discarded
while designing a form, which `0044` refused for good reason.

`Form.viewCount` is the line between the two: a form nobody has opened has nobody typing in it.

## Goal

1. A field is really deleted only when it holds no answers **and** its form was never opened.
2. The three removals (individual, selection, bulk save) share that rule, in one function.
3. `POST /responses` stores an answer to an archived field of the form. It validates the value
   and never requires it.
4. A first view racing a removal cannot lose: the view is counted before the fields are read,
   and the removal locks the form row before reading the counter.
5. An archived field nobody answered adds no column to the responses table or the CSV.

## Consequences accepted

- On a form that has been opened, undo no longer brings a removed field back; the rail's
  **Archived** list does. Undo already behaved that way for a field with answers.
- A field added and removed after the first view stays in **Archived** with 0 responses. Nothing
  records which fields each view was shown.

## Out of scope

Deleting a whole form still deletes its responses, as its dialog says.

## Verified by

`backend/tests/integration/late-answers.spec.ts`, against PostgreSQL. Its five tests fail on the
code before this feature.
