import { publicFormRateLimit } from '../middleware/rateLimit.js'
import { Router } from 'express'
import { z } from 'zod'
import { nanoid } from 'nanoid'
import { prisma } from '../services/db.js'
import { AppError } from '../middleware/errorHandler.js'
import { authenticate, AuthRequest } from '../middleware/auth.js'
import { verifyFormOwnership, callerCanReachForm } from '../middleware/formOwnership.js'
import { requireOrganizationId } from '../middleware/membership.js'
import { assertCanPublishForm, isOverResponseLimit, mustShowBranding } from '../services/entitlements.js'
import { pdfProcessor } from '../services/pdf-processor.js'
import { exportResponsesToCSV, hasAColumn } from '../services/csv-exporter.js'
import { pdfFilenameFrom, signPdfUrl } from '../services/pdf-url.js'
import { assertUploadBelongsTo } from '../services/uploads.js'
import { pdfStorage } from '../services/pdf-storage.js'
import { collectOrphanDocuments, keysReferencedBy } from '../services/pdf-gc.js'
import { requestEmbed } from '../services/embed-queue.js'
import { logger } from '../services/logger.js'
import { asyncHandler } from '../middleware/asyncHandler.js'

export const formsRouter = Router()

const createFormSchema = z.object({
  title: z.string().min(1).max(255),
  description: z.string().optional(),
  pdfUrl: z.string().optional()
})

const updateFormSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  description: z.string().optional(),
  status: z.enum(['draft', 'published', 'closed']).optional(),
  pdfUrl: z.string().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  // An explicit field, deliberately not a key inside `settings` (features/0032).
  // `settings` is `z.record(z.unknown())` — an untyped blob this API accepts
  // from the client and validates in no way — and the flag deciding whether
  // personal data is stored must not be a key nobody checks, absent on every
  // existing row and impossible to query.
  collectsRespondentMetadata: z.boolean().optional(),
  // Explicit for the same reason (features/0054): it decides whether a
  // submission must carry, and stores, the respondent's declared name.
  asksRespondentName: z.boolean().optional()
})

/**
 * Every form that leaves this API goes through here.
 *
 * `Form.pdfUrl` holds the canonical, unsigned URL — it is written once at upload
 * and read forever after, so a signed value stored there would stop verifying
 * one TTL later. The signature is therefore minted per response, never
 * persisted. Miss one `res.json({ form })` and that screen's PDF 403s while
 * every other screen works.
 *
 * `organizationId` and `createdByUserId` are stripped here rather than at each
 * call site. Nothing in the client uses either, tenancy is decided entirely on
 * the server, and internal ids that no consumer needs are surface a future
 * change has to keep compatible for no benefit. When an organization switcher
 * needs one, add it back deliberately.
 */
function toApiForm<T extends { pdfUrl: string | null }>(form: T): Omit<T, 'organizationId' | 'createdByUserId'> {
  const { organizationId, createdByUserId, ...rest } = form as T & {
    organizationId?: string
    createdByUserId?: string | null
  }
  return { ...rest, pdfUrl: signPdfUrl(form.pdfUrl) } as Omit<T, 'organizationId' | 'createdByUserId'>
}

/**
 * The response and field counts every form response carries.
 *
 * Shared rather than repeated because it was not, and the routes drifted: only
 * the list included `_count`, so publishing a form from the share dialog — a
 * PATCH whose response replaced the row in the store — wiped the counts and the
 * dialog reported 0 responses for a form that had hundreds. A client should not
 * have to know which endpoint returns a whole form and which returns a partial
 * one.
 */
const formCounts = {
  _count: {
    select: {
      // Archived fields are gone from the editor; they must not inflate
      // the field count shown on the dashboard.
      fields: { where: { deletedAt: null } },
      responses: true
    }
  }
} as const

// GET /api/forms - List user's forms
formsRouter.get('/', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const forms = await prisma.form.findMany({
    where: await callerCanReachForm(req),
    orderBy: { createdAt: 'desc' },
    include: formCounts
  })

  res.json({ forms: forms.map(toApiForm) })
}))

// POST /api/forms - Create form
formsRouter.post('/', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const validation = createFormSchema.safeParse(req.body)
  if (!validation.success) {
    return res.status(400).json({
      error: 'Validation error',
      details: validation.error.issues
    })
  }

  const { title, description, pdfUrl } = validation.data

  const organizationId = await requireOrganizationId(req)

  // The document has to be one this organization uploaded (features/0039).
  //
  // `assertUploadBelongsTo` also returns the canonical unsigned URL, which is
  // the only shape that may reach the column: a client echoing back a `pdfUrl`
  // it read from this API would otherwise persist a signature and the form
  // would break one TTL later.
  //
  // It **throws** on a value that names no upload, where this used to write
  // `null` and answer `201` — a form the customer was told had a document and
  // did not.
  const document = pdfUrl === undefined
    ? undefined
    : await assertUploadBelongsTo(organizationId, pdfUrl)

  const form = await prisma.form.create({
    data: {
      organizationId,
      // Provenance only. Authorization reads the organization, never this.
      createdByUserId: req.userId!,
      title,
      description,
      pdfUrl: document,
      shareId: nanoid(12)
    }
  })

  res.status(201).json({ form: toApiForm(form) })
}))

async function syncFieldsFromPDF(formId: string, pdfUrl: string) {
  const filename = pdfFilenameFrom(pdfUrl)
  if (!filename) return null

  if (!(await pdfStorage().exists(filename))) return null

  const pdfBuffer = await pdfStorage().get(filename)
  const extractedFields = await pdfProcessor.extractFieldsFromPDF(pdfBuffer)

  if (extractedFields.length === 0) return null

  logger.info(`Found ${extractedFields.length} fields in PDF, syncing to database...`)

  await prisma.field.createMany({
    data: extractedFields.map((field, index) => ({
      formId,
      type: field.type,
      name: field.name,
      label: field.label,
      required: field.required,
      position: field.position,
      options: field.options || undefined,
      validation: field.validation ? {
        minLength: field.validation.minLength || undefined,
        maxLength: field.validation.maxLength || undefined,
        pattern: field.validation.pattern || undefined
      } : undefined,
      order: index
    }))
  })

  logger.info(`✓ Successfully synced ${extractedFields.length} fields from PDF to database`)
  return extractedFields.length
}

// GET /api/forms/:id - Get form by ID
formsRouter.get('/:id', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const id = req.params.id as string

  const form = await prisma.form.findFirst({
    where: { id, ...(await callerCanReachForm(req)) },
    include: {
      fields: { where: { deletedAt: null }, orderBy: { order: 'asc' } },
      ...formCounts
    }
  })

  if (!form) {
    throw new AppError(404, 'Form not found')
  }

  // A form whose only fields are archived has been edited down to nothing on
  // purpose. Re-extracting from the PDF would resurrect them as new rows next
  // to the archived ones, so the guard counts archived fields too.
  const everHadFields = form.fields.length > 0
    || (await prisma.field.count({ where: { formId: id } })) > 0

  if (form.pdfUrl && !everHadFields) {
    try {
      await syncFieldsFromPDF(id, form.pdfUrl)
      const updatedForm = await prisma.form.findFirst({
        where: { id },
        include: { fields: { where: { deletedAt: null }, orderBy: { order: 'asc' } } }
      })
      return res.json({ form: updatedForm ? toApiForm(updatedForm) : updatedForm })
    } catch (error) {
      logger.error({ err: error }, 'Error syncing fields from PDF')
    }
  }

  res.json({ form: toApiForm(form) })
}))

// PUT /api/forms/:id - Update form
formsRouter.put('/:id', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const id = req.params.id as string
  const validation = updateFormSchema.safeParse(req.body)
  if (!validation.success) {
    return res.status(400).json({
      error: 'Validation error',
      details: validation.error.issues
    })
  }

  const data = validation.data

  const existing = await verifyFormOwnership(req, id)

  // See the note in POST /. Ownership of the *form* is resolved first, so a
  // stranger still gets the `404` this endpoint has always given them and never
  // reaches a message about the document — and because the organization the
  // upload must belong to is the form's, not the caller's oldest membership.
  //
  // This used to silently drop a `pdfUrl` it could not canonicalise, so a
  // malformed value answered `200` and changed nothing.
  if (data.pdfUrl !== undefined) {
    data.pdfUrl = await assertUploadBelongsTo(existing.organizationId, data.pdfUrl)
  }

  // The document this request replaces, if it replaces one (features/0046).
  //
  // The editor's save uploads the edited bytes and repoints the form here
  // (`useFormManagement.ts`, `FormSavePanel.vue`), so before this every save
  // left one more object nothing would ever reference again.
  //
  // Read now, collected after the write, and both halves are deliberate:
  //  - **Keys, not URLs.** `assertUploadBelongsTo` canonicalises, and a client
  //    may echo back the signed URL it read from this API, so the two strings
  //    can differ while naming one object. `pdfFilenameFrom` — the one parser —
  //    decides, and an unchanged key means there is nothing to collect and no
  //    reason to touch storage at all.
  //  - **Never `remove(replaced)`.** Two forms in one organization can point at
  //    one upload, because an upload is not consumed by being used
  //    (`services/uploads.ts`), so only `collectOrphanDocuments` may decide —
  //    it asks whether any *surviving* form still references the key.
  //
  // The **condition** is its own name because two different things need it and
  // they are not the same question (features/0049): what to collect, and
  // whether to re-embed. `replaced` is empty for a form that had no document at
  // all, because there is nothing to orphan — but that form still needs its
  // fields embedded into the document it just gained. Deriving the embed from
  // `replaced.length` would skip exactly that case, silently.
  const documentChanged =
    data.pdfUrl !== undefined &&
    pdfFilenameFrom(data.pdfUrl) !== pdfFilenameFrom(existing.pdfUrl)

  const replaced = documentChanged ? keysReferencedBy([existing]) : []

  // Publishing is what the plan meters, not creating — see
  // `services/entitlements.ts`. This route can publish too, because
  // `updateFormSchema` accepts `status`; gating only PATCH /:id/status would
  // leave the limit reachable through the back door.
  //
  // The check and the write are one transaction, because the check counts the
  // rows the write changes: outside it, two publishes at the last slot both saw
  // it free (features/0027). Everything above stays outside — `verifyFormOwnership`
  // and validation write nothing, and a transaction should be short.
  const form = data.status === 'published'
    ? await prisma.$transaction(async (tx) => {
        await assertCanPublishForm(tx, existing.organizationId, id)
        return tx.form.update({ where: { id }, data: data as any, include: formCounts })
      })
    : await prisma.form.update({
        where: { id },
        data: data as any,
        include: formCounts
      })

  // Rows first, bytes second, and **after** the write rather than before it.
  // Before, the form itself is still pointing at the old key, so
  // `stillReferenced` answers `true` and the call removes nothing — a silent
  // no-op that looks like working code. And the ordering is the same one
  // `DELETE /:id` and `services/pdf-gc.ts` argue for: a rollback after the
  // bytes are gone leaves a live form with no document and is unrecoverable,
  // while a commit followed by a failed removal is an orphan, which is logged
  // and fixable. `collectOrphanDocuments` never throws, so a storage outage
  // cannot turn the author's save into a `500`.
  if (replaced.length > 0) await collectOrphanDocuments(replaced)

  // The editor's save is an upload followed by this repoint, so without this
  // the bytes the author just saved carried whatever AcroForm their original
  // file happened to have, and the form's own fields reached the document only
  // at the next bulk save (features/0049).
  //
  // Gated on the document rather than on the request: this route also takes the
  // title, the description and the status, and rewriting the whole PDF because
  // somebody fixed a typo is work nobody asked for — a queued job per rename,
  // on a deployment with a worker.
  if (documentChanged) await requestEmbed(id)

  res.json({ form: toApiForm(form) })
}))

// PATCH /api/forms/:id/status - Update form status
formsRouter.patch('/:id/status', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const id = req.params.id as string
  const { status } = req.body

  if (!['draft', 'published', 'closed'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' })
  }

  const existing = await verifyFormOwnership(req, id)

  // One transaction around the check and the write, for the reason spelled out
  // in PUT /:id above (features/0027).
  const form = status === 'published'
    ? await prisma.$transaction(async (tx) => {
        await assertCanPublishForm(tx, existing.organizationId, id)
        return tx.form.update({ where: { id }, data: { status }, include: formCounts })
      })
    : await prisma.form.update({
        where: { id },
        data: { status },
        include: formCounts
      })

  res.json({ form: toApiForm(form) })
}))

// DELETE /api/forms/:id - Delete form
formsRouter.delete('/:id', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const id = req.params.id as string

  const form = await verifyFormOwnership(req, id)

  // Read the key **before** the row goes; afterwards there is nothing left to
  // read it from. Removing the bytes happens after the delete, and only when no
  // surviving form still references the key — two forms can point at one
  // document, so an unconditional remove here would destroy a living form's
  // (features/0029, services/pdf-gc.ts). Since features/0039 both of them must
  // belong to this organization, which closes the cross-tenant case and leaves
  // same-organization aliasing exactly as it was.
  const keys = keysReferencedBy([form])

  await prisma.form.delete({ where: { id } })

  await collectOrphanDocuments(keys)

  res.json({ message: 'Form deleted' })
}))

// GET /api/forms/public/:shareId - Get public form (no auth)
formsRouter.get('/public/:shareId', publicFormRateLimit, asyncHandler(async (req, res, next) => {
  const form = await prisma.form.findUnique({
    where: { shareId: req.params.shareId as string }
  })

  if (!form || form.status !== 'published') {
    throw new AppError(404, 'Form not found')
  }

  // An organization that has spent the month's responses cannot accept this
  // one, so the form must be unavailable *before* anybody fills it in —
  // enforcing the limit only at submit time means the respondent types
  // everything and then loses it.
  //
  // The same `404` a closed form gets, and deliberately not a `402`: the
  // person reading this is a respondent, not the customer. A `402` would be
  // meaningless to them and would publish the customer's billing state to
  // anyone holding the share link.
  if (await isOverResponseLimit(form.organizationId)) {
    throw new AppError(404, 'Form not found')
  }

  // Counted **before** the fields are read, in that order: removing a field
  // really deletes it only while this counter is zero, so a respondent never
  // holds a question whose row is gone (features/0056).
  await prisma.form.update({
    where: { id: form.id },
    data: { viewCount: { increment: 1 } }
  })
  const fields = await prisma.field.findMany({
    where: { formId: form.id, deletedAt: null },
    orderBy: { order: 'asc' }
  })

  // `toApiForm` strips the owning organization and the creator from every
  // response, so nothing extra is needed here for the anonymous case.
  //
  // `showBranding` is the ONLY thing about the owner's plan that may appear
  // in this payload, and it is one boolean on purpose (features/0014). The
  // tempting version — sending the plan, or the entitlements object, and
  // letting the client decide — would publish the customer's billing state to
  // anyone holding a share link, which is the exact rule the rest of this
  // handler enforces: the response limit answers `404` rather than `402`
  // precisely so a respondent learns nothing about how the owner pays.
  //
  // It does reveal paid-versus-not, which is unavoidable: the mark is visible.
  // It reveals no plan name, no limit, no usage and no organization.
  res.json({
    // Named one by one: this goes to anybody holding the link, and the row also
    // has the view count, the settings and the dates, which are the author's.
    form: {
      id: form.id,
      shareId: form.shareId,
      title: form.title,
      description: form.description,
      status: form.status,
      pdfUrl: signPdfUrl(form.pdfUrl),
      fields
    },
    showBranding: await mustShowBranding(form.organizationId),
    // What this respondent is about to have stored about them
    // (features/0032). It sits beside `showBranding` rather than being read off
    // the form object — which does carry the column, through the spread in
    // `toApiForm` — because the notice on the public form is a contract of its
    // own: one named boolean the client renders from, so the column can be
    // renamed or replaced without silently changing what a stranger is told.
    //
    // It is safe under the rule the comment above states, and worth checking
    // against it rather than assuming: this says nothing about the owner's plan,
    // limits, usage or identity. It says what happens to the person reading it.
    collectsMetadata: form.collectsRespondentMetadata,
    // Whether this respondent will be asked for their name (features/0054).
    // Same contract and same check against the rule above as `collectsMetadata`:
    // it describes what happens to the person reading it, nothing about the owner.
    asksRespondentName: form.asksRespondentName
  })
}))

// GET /api/forms/:id/responses - Get responses for a form
formsRouter.get('/:id/responses', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const id = req.params.id as string
  // Clamped: a negative one was a database error, and there was no upper bound.
  const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 100)
  const offset = Math.max(parseInt(req.query.offset as string) || 0, 0)

  await verifyFormOwnership(req, id)

  const totalCount = await prisma.response.count({ where: { formId: id } })

  const responses = await prisma.response.findMany({
    where: { formId: id },
    include: { answers: true },
    orderBy: { submittedAt: 'desc' },
    take: limit,
    skip: offset
  })

  // Archived fields are included deliberately: their answers are still in
  // these responses and would otherwise render as an unlabelled column.
  const fields = await prisma.field.findMany({
    where: { formId: id, ...hasAColumn },
    orderBy: { order: 'asc' }
  })

  res.json({
    responses,
    fields,
    pagination: { total: totalCount, limit, offset }
  })
}))

// GET /api/forms/:id/responses/export - Export responses as CSV
formsRouter.get('/:id/responses/export', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const id = req.params.id as string

  // No `deletedAt` filter, on purpose: an archived field keeps its column and
  // its original label in the export, so historical rows stay readable.
  const form = await prisma.form.findFirst({
    where: { id, ...(await callerCanReachForm(req)) },
    include: { fields: { where: hasAColumn, orderBy: { order: 'asc' } } }
  })

  if (!form) {
    throw new AppError(404, 'Form not found')
  }

  const responses = await prisma.response.findMany({
    where: { formId: id },
    include: { answers: true },
    orderBy: { submittedAt: 'desc' }
  })

  const csvContent = exportResponsesToCSV(form, responses)

  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="responses-${form.title.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.csv"`)
  res.send(csvContent)
}))
