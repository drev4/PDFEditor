# Frontend patterns

Real patterns from `frontend/src`, with the reasoning. The operational checklist for writing new state code is the `frontend-state-pattern` skill.

## 1. Composables orchestrate, stores hold shared state

There are 17 composables in `composables/` and 9 Pinia stores in `stores/`. The dividing line, observed consistently:

- **A store** when the state must be visible to components that are not related in the tree (toolbar, canvas and side panel all reading the same selection), or must outlive a component unmount.
- **A composable** when it is the orchestration of an operation across one or more stores and services, or state that is genuinely local to one flow.

`useFormManagement.ts` is the reference example. It holds no business state — only UI refs (`isInitializing`, `isUploading`, `uploadProgress`) — and sequences three stores:

```ts
export function useFormManagement() {
  const formsStore = useFormsStore()
  const formFieldsStore = useFormFieldsStore()
  const documentStore = useDocumentStore()
  const isInitializing = ref(false)

  async function loadForm(formId: string) {
    try {
      isInitializing.value = true
      const form = await formsStore.fetchForm(formId)
      formFieldsStore.setCurrentForm(form.id)
      if (form.fields?.length) formFieldsStore.loadFieldsFromForm(form.fields)
      return form
    } finally {
      isInitializing.value = false
    }
  }
}
```

**Signal that the line has been crossed:** a composable that needs its own state to survive between component mounts is a store that has not been written yet. Do not solve it with a module-level `ref` inside the composable file — that is a store with no devtools, no persistence policy and no test seam.

## 2. Async state goes through `useAsyncAction`

Instead of repeating `loading` / `try` / `catch` / `finally` in every store action, everything async is wrapped by `composables/useAsyncAction.ts`, which also distinguishes a server-supplied `ApiError` message from a generic failure:

```ts
export async function useAsyncAction<T>(
  state: { loading: Ref<boolean>; error: Ref<string | null> },
  action: () => Promise<T>,
  options: { fallbackMessage?: string; skipLoading?: boolean } = {}
): Promise<T> {
  if (!options.skipLoading) state.loading.value = true
  state.error.value = null
  try {
    return await action()
  } catch (e) {
    state.error.value = e instanceof ApiError ? e.message
      : e instanceof Error ? (e.message || options.fallbackMessage) : options.fallbackMessage
    throw e
  } finally {
    if (!options.skipLoading) state.loading.value = false
  }
}
```

Used from a store:

```ts
async function login(email: string, password: string) {
  return useAsyncAction({ loading, error }, async () => {
    const response = await authService.login(email, password)
    user.value = response.user
    return response
  }, { fallbackMessage: 'Login failed' })
}
```

Note that it **re-throws**. The caller still decides whether a failure is fatal to the flow; the wrapper only guarantees that `loading` and `error` are consistent everywhere in the app. Never hand-roll this.

## 3. One HTTP service per resource, no god client

`services/` holds a file per resource — `auth.ts`, `forms.ts`, `fields.ts`, `upload.ts`, `responses.ts` — each exporting a typed object of methods over the shared `api` client in `services/api.ts`. Request and response types (`CreateFieldData`, `FieldResponse`) live **beside the service**, not in a central `types/` dump: the service file is the frontend's definition of the HTTP contract, and [06-api-reference.md](./06-api-reference.md) is verified against it.

`services/api.ts` centralizes three things worth knowing: the `Authorization` header, `ApiError` construction from the response body, and a 401 handler that clears the stored token.

`upload.ts` is the deliberate exception — it uses `XMLHttpRequest` rather than the shared client, because it needs upload `progress` events, which `fetch` does not expose. It therefore repeats the refresh-and-retry on a `401` itself, as `api.download` does: without it, saving a document after the 15-minute access token expired failed.

**A component must never call `fetch` or `api` directly.** If a view needs data, the path is view → store or composable → service.

## 3a. `new RegExp` lives in one module, and runs on another thread

The mirror of the backend's rule (`services/pattern-validator.ts`), with a different remedy — [`features/0035`](../../features/0035-bounded-pattern-validation-in-the-browser.md).

A field `pattern` is written by a form author and evaluated against a respondent's input. `frontend/src/services/pattern-worker.ts` is **the only place in the SPA that may construct a `RegExp`**, and it runs in a Worker; `services/pattern-check.ts` owns the clock and kills the worker when a pattern runs past the deadline. `useFormValidation` asks for a verdict and never compiles anything itself.

Three things follow for anyone adding validation here:

- **`checkField`, `validateField` and `validate` are `async`.** They were synchronous, and `validate` is the submit gate in `PublicFormView.vue` — `if (!(await validate(...)))`. Dropping that `await` makes the condition a promise, which is always truthy, so **every** submission passes with no error and no console line. It looks like the check merely went quiet, because the server still refuses the values.
- **There are three verdicts, not two.** `no-verdict` means the browser could not judge — the pattern did not compile here, it ran too long, or there is no `Worker`. It produces **no error message**: what failed is our ability to read the rule, not the respondent's value.
- **jsdom has no `Worker`.** `services/pattern-check.spec.ts` installs a fake one and tests the supervision; the composable's spec mocks `runPattern`. Real-browser evidence comes from Chromium, and the numbers are in [07-security](./07-security-and-privacy.md).

## 3b. Authoring a pattern asks two different questions

`composables/usePatternAuthoring.ts` ([`features/0036`](../../features/0036-pattern-authoring-with-a-slowness-warning.md)) is the orchestration behind the editor's pattern box, and it exists because **one answer cannot come from one place**:

- *May this be stored?* — `fieldsService.checkPattern`, a server round trip. RE2's rules are not JavaScript's, so answering it locally would mean a second copy of the engine's grammar.
- *Will a respondent's browser manage to run it?* — `describePattern` from `services/pattern-check.ts`. RE2 is linear, so the server cannot see this at all.

Three rules for anyone touching it:

- **Invalid blocks, slow warns.** An invalid pattern must not reach the store, because `pattern` is validated inside `createFieldSchema` and one bad pattern fails the entire bulk save. Slow is a probe result and a probe can never prove safety, so it warns and the author decides.
- **Only `reason === 'timeout'` means slow.** `describePattern` also returns `uncompilable` and `unavailable`; treating either as slow flags every RE2-only construct and trains people to ignore the warning.
- **The panel's `watch` on `selectedField` keys its reset on the field *id*.** `store.updateField` replaces the field object, so the computed hands back a new reference and the watcher fires on every edit — resetting on that would clear the warning the write had just produced. A test covers it.

## 4. Canvas coordinates versus PDF coordinates

Fields are positioned and persisted in **canvas** coordinates. The backend's `pdf-processor.ts` writes AcroForm widgets in **PDF page** coordinates (origin bottom-left, in points). The bridge is a scale factor that is hard-coded in two places at once: `DEFAULT_SCALE = 1.5` in the backend service, and the render scale in `composables/usePDFRendering.ts`.

There is no shared constant and no test spanning both. **Changing the editor's render scale silently misaligns every field in the exported PDF.** If you touch rendering scale or zoom, you are also touching the backend, whether or not the diff says so. Fixing this properly means the scale travels with the data — storing the scale the positions were captured at on the form — rather than being agreed on by coincidence.

## 5. Server ids are the field's identity, local ids are a placeholder

`formFields.store.ts` mints an id for every field the user draws: `` `${LOCAL_ID_PREFIX}${Date.now()}-${random}` ``, where `LOCAL_ID_PREFIX = 'field-'`. It is a client-side key so the canvas, the side panel and the selection can all refer to a field that the server has never seen. `isLocalFieldId(id)` distinguishes the two.

**The distinction is load-bearing on save.** `saveAllFields` sends `id` for a field whose id came from the server, and omits it for a local one — that is what makes `POST /forms/:formId/fields/bulk` a diff rather than a replacement, and it is why a save no longer destroys the answers collected against those fields ([06-api-reference](./06-api-reference.md)). Dropping the ids on the way out is exactly the bug that shipped: the store received server ids from `loadFieldsFromForm` and then built its payload as a plain `CreateFieldData[]`, discarding them.

The rule that follows: **anything that builds a payload from `fields` must decide, explicitly, what it does with the id.** Local ids must never be sent, server ids must never be dropped.

There is a third case now, and it is the one that bites: **an id whose row no longer exists must never be sent either.** The bulk save rejects the entire payload over one unknown id, so a field put back into `fields` by an undo carries a **freshly minted local id** rather than the id of the row the server just deleted — see the undo stack in §8. `createLocalFieldId()` is exported for exactly that, so there is one place ids are minted.

The endpoint answers with `archived: string[]` — fields the user deleted that the server kept because they hold responses. The store parks them in `archivedFieldIds` and `useEditorSave.ts` shows them as a non-blocking toast, then clears them. A response the frontend receives and silently ignores is how the previous attempt at this fix confused everyone: fields reappeared in the editor with no explanation.

That toast used to be the **only** signal, which meant an archived field was visible for eight seconds and then in no screen at all. Since [`features/0045`](../../features/0045-archived-fields-are-visible-and-restorable.md) it is the transient half of two: `archivedFieldIds` stays the one-shot "this just happened", and `archivedFields` is the standing list `EditorRail.vue` renders under **Archived**, loaded from `GET /forms/:formId/fields/archived` and re-read only after a save or delete that actually archived something. The responses table marks those columns too, reading the `deletedAt` that endpoint had been returning and the client had been discarding.

**The one rule that is not obvious:** `restoreArchivedField` pushes the restored row into `fields`, and that is not bookkeeping. The bulk save computes removals as *a live field whose id is absent from the payload*, so a restore that only refreshes the sidebar is undone by the next `Save` — silently. It also deliberately does **not** `markDirty`: the restore already reached the server, and claiming unsaved work would make the leave-the-editor prompt lie.

## 6. Persistence is decided per store, explicitly

`pinia-plugin-persistedstate` is applied per store, never globally, and with an explicit `pick`:

```ts
}, {
  persist: { key: 'vuepdf-auth', storage: localStorage, pick: ['user'] }
})
```

`editor.store.ts` declares `{ persist: false }` even though that is the default, so the decision is visible to the next reader. Do the same: state a persistence decision explicitly in every new store.

Note what persistence implies for security: the auth token itself is in `localStorage`, readable by any script on the origin. That is a known finding, not a pattern to copy — see [07-security-and-privacy.md](./07-security-and-privacy.md).

## 7. Tests target behaviour, not implementation

29 specs live beside the code they test, using Vitest, `@testing-library/vue` and `@pinia/testing`. The convention is to assert the observable contract — which request went out, what state resulted — rather than internals:

```ts
expect(api.post).toHaveBeenCalledWith('/forms/form-1/fields', mockFieldData)
```

Do not assert on the internal shape of a composable's refs when the same thing can be asserted on what it caused.

## 8. Visual design

**Built** ([`features/0011`](../../features/0011-adopt-the-design-system.md)). The design that existed only as a canvas is now the running app: the stock Tailwind palette, `system-ui` type, the gradients and the glass are gone, and so is the "PDF Editor Pro" name, which appeared nowhere in the design or the product.

**Source of truth for the design:** the *VuePDF Forms* canvas at <https://claude.ai/code/artifact/be7f6015-4f99-46aa-9a61-8c051d4637b4>. It is **not in this repository** — it is a published Claude Design canvas. It holds 11 artboards on four pages: **Landing** (`Landing`, `LandingMobile`), **Product** (`Main`, `Editor`, `Responses`, `PublicForm`, `PublicFormMobile`), **SaaS layer** (`Plans`, `Members`, `LimitReached`), and **System**.

Reading it is not obvious and is worth recording, because the first attempt fails: the artboards are lazily offloaded, so the published page looks like a 2.6 MB runtime shell. The artboard sources are in it, as JSON string values keyed by `<Name>.dc.html`. Read the artifact with the Artifact tool, which saves the page to a local file, then slice each value out and `json.loads` it — what comes back is the original artboard as plain inline-styled HTML.

### Where the values live now

| | |
|---|---|
| Palette, type scale, radii, control heights, shadows | `frontend/src/style.css`, in `@theme` |
| PrimeVue component tokens, including the ramps behind every `severity` | `frontend/src/theme.ts` (`VuePDFPreset`), applied in `main.ts` |
| `.num`, `.col-label`, `.pill` and the base layer | `frontend/src/style.css` |

The `@theme` block of `style.css` **replaces** Tailwind's colours, fonts and type scale rather than extending them. That is deliberate — leaving the stock ramps reachable is how a screen ends up half in `slate-500` and half in `muted` — and it has a consequence worth knowing before editing any component: **an undefined utility is dropped by Tailwind silently.** There is no build error and no warning. `npm run build` passing says nothing about whether a class name still resolves; `grep`, or a check of the generated CSS, is the only signal.

Colours are named by role, not by hue: `ink` / `muted` / `faint` / `disabled` for text, `accent` (+`.pressed`, `.soft`), `published`, `limit`, `danger`, `neutral` for status, `surface` (+`.subtle`, `.sunken`, `.track`), `line` (+`.strong`, `.soft`, `.paper`), and `field` (`.idle`, `.underline`, `.guide`). Type is named by role too — `title`, `section`, `row`, `body`, `meta`, `micro`, `label`, `mono` — so a screen cannot invent a fourteenth size.

### The three rules, and where each is enforced

- **Accent is rationed** — one primary action per screen, the active nav item, the selected field. It is the reason `FormFieldItem.vue` no longer gives each field type its own hue: five saturated colours over a document leave nothing for the selection to say with.
- **Numbers are always mono.** The `.num` class in `style.css`, plus `frontend/src/utils/formatDate.ts`, which holds the three date shapes the design uses (`relativeTime`, `submittedAt`, `calendarDate`).
- **A field looks different in the two places it appears.** `FormFieldItem.vue` is a bordered rectangle with a type tag; `PublicFormFieldItem.vue` drops to a single underline. They share no styling, on purpose.

### Fonts are self-hosted, and have to be

Instrument Sans and JetBrains Mono come from `@fontsource/*` and are bundled as same-origin assets, imported at the top of `style.css`. A `<link>` to `fonts.googleapis.com` is **blocked twice** by the SPA's own CSP — `style-src 'self' 'unsafe-inline'` rejects the stylesheet and `font-src 'self' data:` rejects the font files (`frontend/vite.config.ts`, and [07-security-and-privacy](./07-security-and-privacy.md)). It fails silently into the fallback font. Adopting the design required no CSP change at all, and should not be allowed to.

### The shape of the app

`/dashboard` is the **list of forms** — the canvas's `Main` artboard — not the editor. It used to be the editor, so signing in dropped you into an empty workspace instead of into your work.

| Route | Screen | Chrome |
|---|---|---|
| `/dashboard`, `/dashboard/forms` | `FormsManagementView` | `AppShell` sidebar |
| `/dashboard/responses` | `ResponsesIndexView` — every response in the organization | `AppShell` sidebar |
| `/dashboard/team` | `MembersView` | `AppShell` sidebar |
| `/dashboard/settings` | `SettingsView` — **General**, **API keys** and **Webhooks** tabs, the tab in `?tab=` | `AppShell` sidebar |
| `/dashboard/forms/:id/responses` | `ResponsesView` | `AppShell` sidebar |
| `/dashboard/editor` | `EditorView` | none — its own top bar and left rail |

`AppShell.vue` is the 232px sidebar and is where the four nav destinations live. The **editor has no app sidebar**, as the `Editor` artboard draws it: one document, and the chrome gets out of the way. Its left rail is **one fixed rail** — the field types, then the page thumbnails, as the `Editor` artboard draws it (`components/editor/EditorRail.vue`). It replaced a tabbed rail (Documents / Forms / Pages), and it has no disclosure of its own; it collapses into a drawer only below `lg`, where it cannot sit beside the document.

**The editor is three zones and nothing floats over the page** ([`features/0055`](../../features/0055-editor-layout.md)): the rail, the canvas with one toolbar above it, and one 288px panel about the selected field. It had grown a fourth and a fifth — a 380px "Editor Tools" column and a floating toolbar — that offered text, image, search, download and the field types a second time, and left the page about 540px of a 1440px window. Each control has exactly one home now:

**Every gesture on the page goes through `utils/trackPointer.ts`** ([`features/0058`](../../features/0058-editor-by-touch.md)): fields, the marquee, and the text and image previews. Never add a `mousedown` listener for one — it does not exist for a finger. On a touch screen the same movement scrolls the page, so **the first tap selects and only a selected field is dragged**; `touch-action: none` sits on exactly the elements that can move, because on anything else it would take scrolling away.

| | |
|---|---|
| `editor/EditorTopBar.vue` | Title (renames on blur), status, saved state, Download, Save, Publish/Share. Only one of Save and Publish is accented: Save while there is something to lose |
| `toolbars/EditorTools.vue` | Select, text, image, search, undo, grid and snap. Rendered in the `tools` slot of `PDFToolbar.vue`, which the public form shares and leaves empty |
| `editor/EditorRail.vue` | Field types, archived fields, pages, and adding or deleting a page |
| `form-fields/FieldPropertiesPanel.vue` | The selected field, the selected set, or the list of fields. Below `lg` it is a bottom sheet shown only while something is selected |

`composables/useEditorSave.ts` is the only answer to *is there anything to save?* and the only Save. It looks the open form up **by id**, because `formsStore.currentForm` is null after the first field creates the form and stale after a session is closed.

**A save is merged, never swapped in.** The author keeps working while the request is out, so `saveAllFields` compares the list with what it sent: a field unchanged since takes the server's row, a changed one keeps the change and learns its id, and the form stays dirty. Code that holds a field id across an `await` must go through `resolveFieldId`, because a save renames local fields.

**The zoom multiplies the size at which the page fits its column.** The canvas's `max-width` is `100cqw × zoom / BASE_SCALE`; a plain `100%` made "zoom in" change the number and nothing else in any column narrower than the page. Everything drawn over the canvas — fields, text layer, text and image previews — is laid out in canvas pixels and scaled by the one `displayScale`.

**A field shows its type tag only when hovered or selected**, which departs from the artboard on purpose: printed labels usually sit directly above their field, where the tag goes, so showing every tag hid the document.

The editor's menu button opens the **application's** navigation, not the rail: from inside a form there was otherwise no way to reach anything else without going through the back link. Both it and the dashboard sidebar read `composables/useAppNav.ts`, because a navigation that disagrees with itself depending on where it was opened is worse than one that is merely incomplete.

### What the canvas has that the app does not

Nobody should read the canvas as a description of the product. What is drawn and not built:

- **The prices — and only the prices.** The purchase actions are built as of [`features/0013`](../../features/0013-stripe-subscriptions.md): the `Plans` artboard's *Change plan* control is on `SettingsView.vue`, *Manage billing* appears beside it once a subscription exists, and the `LimitReached` artboard's *Upgrade to Pro* is on `LimitReachedDialog.vue`. **No price is rendered anywhere**, and that is now a permanent rule rather than a gap: the amount lives in Stripe, the application stores only a price id in configuration, and the customer sees the real figure on Stripe's own Checkout page — which is the only place it is true. A constant here would quote a number [`docs/BACKLOG.md`](../BACKLOG.md) records that nobody has agreed to. `LimitReachedDialog.spec.ts` asserts that no currency figure appears in the dialog at all.
- **The mark is now conditional.** `PublicFormView.vue` renders "Made with VuePDF" only when the server says so ([`features/0014`](../../features/0014-close-the-subscription-surface.md)). Nothing in the SPA computes it: the client is deliberately given no plan to compute it from, because the endpoint is anonymous. Note for local work — `DEV_PLAN_KEY=dev` grants the entitlement, so the mark disappears in development. That is the override working.
- **The saved card, the billing history and *Update card*** on the `Plans` artboard. Deliberately not built: they live in Stripe's hosted Customer Portal, which *Manage billing* opens. Building them here would mean handling card data on this origin, which is a security decision and not a UI one ([07-security-and-privacy](./07-security-and-privacy.md)).
- **Team is buyable, and there is still no plan picker.** [`features/0015`](../../features/0015-team-plan-and-purchased-seats.md) put *Upgrade to Pro* and *Upgrade to Team* on `SettingsView.vue` — but only for a **first** purchase, and only for an owner. Changing an existing subscription is Stripe's portal: it needs proration previews, confirmation and 3-D Secure, all of which already exist there and none of which should be rebuilt here.
- **Seats are bought, so the SPA has no seat control.** There is no quantity field anywhere in this client, and there must not be: the customer sets the number in Stripe's portal, `Subscription.quantity` is only ever read back off the webhook, and this application never sends Stripe a quantity ([04-backend-patterns §10](./04-backend-patterns.md)). What the SPA does instead: the *Members* meter on Settings shows seats used against the **effective** limit the server resolved (`plan.seats`, which on Team is what was bought, not the catalogue floor), the Settings copy says where seats are bought and that lowering the number removes nobody, and a `402` from inviting opens `LimitReachedDialog` in its `limit="seats"` mode — the same "a limit is not a failure" treatment a publish limit gets, with *Add seats* opening the portal rather than an *Upgrade* that would sell a second subscription. `MembersView.vue` branches on `ApiError.status === 402`, never on the message.
- **Purchase controls are owner-only, matching the API.** `POST /api/billing/*` answers `403` to anyone but an owner, so the UI reads the caller's role — through `organizationStore.currentRole`, the same way `MembersView.vue` does, never a second source — and shows a member the plan and the usage with no way to spend money. A button guaranteed to fail tells someone the product is broken when it is enforcing a rule.
- **Returning from Checkout asserts nothing.** `?checkout=complete` on the Settings screen says activation is in progress and re-reads entitlements a few times; it never writes and never claims success on its own, because the redirect is a URL anyone can visit and a customer who closes the tab never visits it at all. The plan on screen is always the one the server reported.
- **The role semantics** on the `Members` artboard, which say a member sees "only the forms they created". `backend/src/routes/forms.ts` scopes forms to the organization and checks membership, not role. `MembersView.vue` therefore prints what the route guards actually enforce. Filed in [`docs/BACKLOG.md`](../BACKLOG.md).
- **Settings still admits one gap.** The navigation is the shape of the product and a hole in it is harder to read than an admitted gap, so its General tab renders `NotBuiltYet.vue`, which names what is missing and where it is tracked. **It renders no empty table and no invented number** — an empty table says "you have no data", which is a different and false claim. (Responses was the other one and is built: [`features/0024`](../../features/0024-organization-responses.md).)

### API keys

**Built** ([`features/0021`](../../features/0021-api-keys-screen.md)) — the `API keys` tab the Settings artboard draws, over the endpoints [`features/0019`](../../features/0019-api-keys-and-read-only-public-api.md) shipped without one.

| | |
|---|---|
| `services/apiKeys.ts` | `list`, `create`, `revoke` over `/organizations/api-keys` — the session API, never `/api/v1`, because a credential that could mint credentials would turn one leaked key into permanent access |
| `stores/apiKeys.store.ts` | The list and `lastCreatedKey`. `persist: false`, deliberately |
| `components/settings/ApiKeysPanel.vue` | The tab itself |

Four things about it are load-bearing:

- **The secret lives in the store, not in the component.** `POST` returns it once and the server keeps only `sha256(secret)`, so a value lost to an unmount is a key that can never be used — only revoked. Same decision, same reason, as `lastCreatedInvitation` in `organization.store.ts`, down to the clipboard fallback: a rejected `navigator.clipboard` leaves selectable text rather than a dead button.
- **`plan.hasApiAccess` chooses what is drawn; the server chooses what is allowed.** The flag hides the create form on a plan that would refuse it, and the `402` handler stays anyway — the plan can change between the page loading and the button being pressed. The panel branches on `ApiError.status`, never on a message.
- **`403` and `402` are different screens.** An owner or admin without the plan sees the upgrade state; a plain member sees *ask an owner or admin*. Collapsing them sends the customer to the wrong place, and the panel does not even request a list the server would refuse.
- **A revoked key keeps its row.** The server revokes rather than deletes, and the row plus its timestamp are the only record of when access stopped. `lastUsedAt` is rendered as relative time or *never used* and nothing finer, because it is written at most once a minute and its failures are swallowed.

### Webhooks

**Built** ([`features/0022`](../../features/0022-webhooks-screen.md)) — the third Settings tab, over what [`features/0020`](../../features/0020-outbound-webhooks.md) shipped without a screen. `services/webhooks.ts`, `stores/webhooks.store.ts` and `components/settings/WebhooksPanel.vue`, in the shape the API keys tab established.

**Three refusals, and the screen keeps them apart.** This is the whole design of the panel, because collapsing any two of them sends the customer somewhere useless:

| What is true | The API | What the screen says |
|---|---|---|
| No `REDIS_URL` or `WEBHOOK_SIGNING_KEY` | `deliverable: false`, `POST` → `503` | The **installation** cannot deliver. Not a plan, not a permission, nothing the customer can fix |
| Plan without `hasApiAccess` | `POST` → `402` | Webhooks are part of Team |
| Not owner or admin | every route → `403` | Ask an owner or admin |

Four things that are load-bearing:

- **The list is never hidden from someone allowed to read it**, and the undeliverable banner shows **with an empty list too** — that is precisely when somebody is about to configure an endpoint that would never fire.
- **The plan does not gate the list.** Unlike the API keys tab, a downgraded organization still sees its endpoints, because `DELETE` keeps working without the plan so they can be turned off. Hiding them would leave live endpoints nobody can see.
- **A disabled endpoint offers Re-enable.** The queue disables one after ten consecutive failures and, before `PATCH /webhooks/:id` existed, nothing could switch it back on — so the only recovery was delete-and-recreate, which mints a new secret and breaks the receiver already deployed.
- **Deleting says what it destroys first.** The delivery history cascades with the endpoint, and the secret is unrecoverable, so the row asks before it goes.

`consecutiveFailures` is rendered as *failures since the last success*, never as a total: the queue zeroes it on any successful delivery, and a `0` read as "this has never failed" would contradict the log directly below it.

### Responses across the organization

**Built** ([`features/0024`](../../features/0024-organization-responses.md)) — `views/ResponsesIndexView.vue` over `composables/useOrganizationResponses.ts` and `GET /api/organizations/responses`. A composable rather than a store, because it is one screen's state and nothing else reads it.

Three things are load-bearing:

- **A row carries no respondent data.** Which form, when, how many answers, and a link into that form's own responses screen — where the answers are, because that is the screen with columns to render them in. The endpoint sends no answer values, no IP and no user agent, so this screen could not show them if it wanted to; that is deliberate and is argued in [06-api-reference](./06-api-reference.md).
- **There is no export control here.** Two forms share no fields, so a combined CSV is either one column per field in the organization or a generic file answering nothing. The per-form export stays where the columns exist.
- **The total is not the plan meter.** It counts rows that exist; `UsageCounter` counts submissions accepted in a period and does not refund a deleted form. They disagree honestly, so this number never sits beside a meter and is never used to compute one.

The empty state says nothing has been submitted yet rather than drawing an empty table — the same rule the screen used to obey by saying it was not built.

### The organization switcher

**Built** ([`features/0023`](../../features/0023-active-organization.md)). `components/ui/OrganizationSwitcher.vue`, at the top of `AppShell.vue`'s sidebar where the canvas draws it, over `GET /api/organizations` and `POST /api/organizations/active`.

Three things about it:

- **It renders nothing for an account with one organization**, which is almost every account. A switcher with a single entry is furniture: it implies a choice that does not exist and takes the eye at the top of the sidebar.
- **Switching reloads what is now another tenant's.** The plan card and the forms list, plus the members list inside the store. Every count, meter and limit in this product is per organization, so leaving the previous tenant's numbers under a new name is worse than a moment of loading.
- **The state lives in `organization.store.ts`**, beside members and the caller's role, rather than in a store of its own — a second store for the same resource would be a second answer to *which organization am I in*, which is the class of bug 0023 fixed on the server.

Note what the switch is: a **server-side, per-account** change, so it applies on every device and survives a reload, and two tabs cannot sit in two organizations. That is the deliberate trade — the alternative, a header the client sends per request, is an authorization input in the caller's hands and reintroduces the original defect wherever a call site forgets it.

### Plan and usage

**Built** ([`features/0012`](../../features/0012-plan-catalogue-and-entitlements.md)). The sidebar plan card, the **Plan & usage** section on Settings, and the `LimitReached` screen are real, driven by `GET /api/organizations/entitlements`.

| | |
|---|---|
| `stores/plan.store.ts` | The plan and the usage. A store rather than a composable: the sidebar shows it on every signed-in screen, so it must outlive any one component |
| `services/plan.ts` | One service for the endpoint. `null` in a limit means **unlimited**, matching the backend |
| `components/plan/UsageMeter.vue` | One "used / limit" row with a bar. Shared by the card, the Settings section and the dialog |
| `components/plan/PlanCard.vue` | The sidebar card. Renders **nothing** until the plan has loaded |
| `components/plan/LimitReachedDialog.vue` | What a `402` from publishing looks like |

Four things about it are load-bearing:

- **`AppShell.vue` is the only fetcher.** It wraps every signed-in screen, so the plan is loaded once there and every other screen reads the store. A failure is swallowed and the card simply does not draw — an error toast about the plan, on a screen someone opened to do something else, is noise they cannot act on.
- **Nothing renders a placeholder number.** The card draws only when `plan` is set, and `responsesFraction` is `null` rather than `0` when the limit is unlimited. This is the same rule `NotBuiltYet.vue` exists for, and it matters more here: an invented usage figure is the number someone checks before deciding whether they can publish.
- **A `402` is caught by status, never by message.** `useAsyncAction` rethrows, so `FormsManagementView.vue` catches `ApiError` and branches on `error.status === 402` into the `LimitReached` dialog. Parsing the sentence would couple the screen to backend copy. The other two publish call sites — `FormsList.vue` and `EditorTopBar.vue` (the editor) — do not have the dialog; they show the server's own sentence as a **warning**, not an error, because nothing failed and nothing was lost.
- **Publishing and unpublishing call `planStore.refresh()`.** Both move a number the sidebar shows, and a card showing yesterday's usage is worse than no card. `refresh` skips the loading flag and swallows failures, because it runs after an action that already succeeded.

### Editor edits are held, then saved explicitly

The editor's tools modify the PDF in the browser with pdf-lib and write the result to `documentStore.activeDocument.arrayBuffer`. Nothing sent it anywhere, so **every text and image edit was lost on reload** while the UI showed it as applied.

They are now held deliberately, not accidentally. `documentStore.hasUnsavedEdits` records that there is something to commit; `useFormManagement().persistEditedDocument()` commits it, from **`Save` in the editor's top bar and nowhere else**. The first attempt at this uploaded on every placement, which is worse than it sounds: it makes a stray click a fact on the server and leaves someone who is experimenting with no way back.

**Field geometry works the same way**, and did not used to. Placing, moving or resizing a field wrote to the server on mouseup (`formFieldsStore.saveField`), so one screen had two save models and the user could not know what was stored without remembering which tool they had used. `formFieldsStore.hasUnsavedChanges` is the field-side flag; `Save` clears it through `saveAllFields`. The editor's warning and its button read both flags as one.

### Undo is one stack, and it covers the fields too

Undo used to mean the document only. `editorStore.undoLastEdit` popped an `EditAction` and returned a snapshot, so a text or an image could be taken back — and **moving, resizing, placing or deleting a field could not be undone by anything**. In an editor where every field is placed by dragging, that is the first key a user reaches for.

There is now **one ordered stack** in `editor.store.ts` ([`features/0047`](../../features/0047-undo-covers-field-edits.md)). A `document` entry owns bytes in `snapshots.store.ts` by id; a `fields` entry owns a copy of the field list. `composables/useEditorUndo.ts` is the only place that knows what applying an undo means, and both controls — the button in `EditorTools.vue` and `Ctrl/Cmd+Z` in `EditorView.vue` — go through it. Two stacks was the obvious alternative and it is wrong: there is one Undo, and with two stacks the same control does different things depending on state the user cannot see.

Five things about it are easy to get wrong, and four of them are silent.

**The commit point is the end of the gesture, not the mutation.** `moveField` and `resizeField` run on every `mousemove`, so a push from inside them — or a deep watcher — makes one drag sixty undo steps. `FormFieldItem.vue` copies the list at `mousedown`, pushes at `mouseup`, and pushes **nothing** when the position did not actually change, because a mouse-down that only selects is not an edit.

**Saving a snapshot *is* pushing the entry.** They were two calls, and `addBlankPage` made only the first — so the page was added, the bytes were kept and the Undo button stayed disabled, because it read a history the caller had forgotten to append to. The two cannot drift apart now: `saveSnapshot(documentId, bytes, label)` does both.

**A snapshot is addressed by id, never by "the newest for this document".** `getLatestSnapshot` is gone. It is what made undo one level deep — `undoLastEdit` popped its own history and left the snapshot in place, so the second press returned the same bytes as the first and looked like a broken button. Eviction removes an entry and its bytes together, so nothing can outlive what it needs.

**A deleted field must not come back with the id it had.** This is the sharp one, because it fails far from where it is caused. `POST /forms/:formId/fields/bulk` rejects the **whole** payload over an id that is not a live field of the form, so one dead id anywhere on the stack breaks every later `Save` of that form — not just that field — until the page is reloaded. What is allowed depends on what the server actually did, which is why `FieldPropertiesPanel.vue` reads the answer rather than guessing:

| The server | Undo | Because |
|---|---|---|
| hard-deleted it (`archived: false`) | brings it back as a **new local field** | it held no answers, so a new id orphans nothing |
| archived it (`archived: true`) | records nothing | the way back is the rail's **Restore**, which returns the row with its id and its answers ([`features/0045`](../../features/0045-archived-fields-are-visible-and-restorable.md)) |
| was never asked (a local id) | brings it back unchanged | there was never a row |

And the correction reaches **backwards**: `forgetFieldId` rewrites or removes that id in every older entry, and `rememberField` is its mirror for a restore. Without the second one, undoing past a restore drops the field from the list again — and the next save reads that absence as a removal and re-archives what the user just recovered, with a `200` and no error anywhere.

**A save invalidates field history.** `saveAllFields` hands back server ids for fields that were local a moment earlier, so an older entry holds ids that no longer mean anything — and restoring it would send *no* id for a field that now has a row, which the bulk save reads as "create" and duplicates. The store watches `hasUnsavedChanges` fall and drops the field entries, keeping the document ones. It watches the flag rather than the action so the dependency runs one way and there is no cycle between the two stores.

An undo always marks the form dirty, deliberately without checking whether the result matches what was last saved. A false positive is one save that writes what is already there; a false negative is the leave-the-editor prompt staying quiet while somebody walks away from their work.

**Not built, and filed:** redo, undo of the property panel's own fields (the browser's undo already works inside those inputs), and undo surviving a reload — the stack is in memory, like the snapshots always were.

### A selection is a set, and the keyboard reaches it

Placing thirty aligned checkboxes — the form this product exists for — used to be thirty mouse gestures with nothing to help. Fields are selected as a **set** now, and there are keys ([`features/0048`](../../features/0048-multi-select-duplicate-and-keyboard-nudge.md)).

`formFields.store.ts` holds `selectedFieldIds` beside `selectedFieldId`, and the invariant between them is the thing to keep: **the primary is the field whose properties the panel shows, and it is always a member of the set while the set is non-empty.** `setSelection` is the one function that writes either of them, which is also where ids that name no field are dropped — a selection surviving a delete or a restored snapshot is a panel editing a field that is gone. A selection is confined to **one page**: reaching for a field on another page replaces it rather than producing a set that align and distribute cannot act on.

`Shift`/`Ctrl`/`Cmd`-click on a field toggles it in and out, and there is a **marquee** ([`features/0050`](../../features/0050-marquee-selection-and-multi-field-delete.md)) — but it is a **mode**, and that is the whole design of it rather than an implementation detail.

The fields overlay is `pointer-events: none` at `z-index: 8`, directly above `.text-layer` at `z-index: 7`, which owns the PDF's selectable text and everything `usePDFSearch` highlights. An overlay that took `mousedown` on empty page area would take both away from the whole canvas, permanently, for everybody who never draws a band. So the overlay takes the pointer **only while the `select` tool in `EditorTools.vue` is armed** (`formFieldsStore.isSelectMode`, the `.select-mode` class), the same way it already did for placing a field, and `Escape` gives it back. `FormFieldsOverlay.spec.ts` asserts the default state, because that is the assertion that fails the day somebody simplifies the mode away.

Three consequences worth carrying: the band is normalised and hit-tests by **intersection** (`bandBetween` and `idsWithinBand` in `utils/fieldGeometry.ts` — a band drawn down the middle of a column of checkboxes contains none of them and must catch them all); it works in **overlay pixels**, dividing the pointer by `displayScale` and reading the fields through the same `rotateFieldRect` that draws them, which is what makes it work unchanged on a turned page; and a band that catches nothing **clears** the selection, because it is the same gesture as clicking empty page. For the same layering reason as the mode, clearing by clicking the page is bound on the canvas **wrapper** in `PDFViewer.vue` — a listener there takes nothing from the layers underneath, and a field stops its own click.

Three things about the set operations are worth knowing before changing them.

**A duplicate never carries its original's id.** `saveAllFields` sends `id` for every field whose id is not local, so a copy keeping a server id is a second update to one row: the bulk save applies both, the later wins, and one of the two fields is simply never created — with a `200` and nothing in any log. `duplicateFields` mints a local id and a fresh name from `generateUniqueFieldName`, because an AcroForm identifies a field by name and `addField` does not check for a collision the way `updateField` does.

**A burst of arrow keys is one undo entry, and that is a data-loss guard rather than a nicety.** The stack is capped at ten and evicts from the front, freeing the bytes of any `document` entry it drops — so one entry per keypress would not merely fill the stack, it would destroy every document snapshot the session holds and make the text and image edits behind them unundoable, silently. `useFieldKeyboard.ts` opens a step on the first press and closes it after a pause (`BURST_IDLE_MS`) or a change of selection. Note that it closes on a **pause, not on `keyup`**: ten taps in a row are one act of nudging and would evict the history just as effectively as key repeat. `Ctrl/Cmd+D` duplicates, `Escape` clears the selection, and the arrow keys are exempt inside an `input`, a `textarea` or a `contenteditable` — the same three checks the `Ctrl+Z` handler makes, because the caret owns those keys while somebody is renaming a field.

**Snap to grid works on a field now, and the step is not the one it looks like** ([`features/0051`](../../features/0051-snap-to-grid-for-fields.md)). The toggle (now in `EditorTools.vue`) had existed for a long time and did nothing to a field: the magnet lived in `useDragAndDrop.ts`, which `FormFieldItem.vue` has never used — it has its own drag and resize. The arithmetic is now one pure function, `snapToStep` in `utils/fieldGeometry.ts`, and **the two callers pass different steps**, which is the thing to keep straight:

| Caller | What it moves | Space | Step |
|---|---|---|---|
| `useDragAndDrop.ts` | the text and image previews | canvas pixels | `gridSize` |
| `FormFieldItem.vue` | fields | stored, base-scale units | `gridSize / scaleFactor` |

The grid is drawn every `gridSize` **canvas** pixels (`useGridOverlay.ts`), so rounding a field's stored coordinate to `gridSize` — the one-line version — puts it on a grid that coincides with the visible one only at the base zoom. Two more rules come with it: the **delta** is snapped rather than each field, for the same reason the delta is clamped rather than each field, and resizing snaps only the edges its handle moves, **after** the `minSize` clamp rather than before it. The keyboard is deliberately exempt — the arrow keys are the precise tool, and a 1px nudge that jumps 20px is not a nudge — and so are align and distribute, which align fields to each other rather than to the page. Arming the magnet turns the grid on, because a magnet whose lines are invisible looks like the editor moving fields on its own.

**Geometry is refused while the page is rotated**, exactly as dragging already was: nudging, aligning and distributing all name a *screen* direction and write a *stored* axis, and on a turned page those are not the same thing. `useFieldEditing.ts` holds that rule once and both callers — the panel and the keyboard — read it.

The split between the two composables follows the store/composable rule and one hard constraint: `editor.store.ts` imports `formFields.store.ts`, so the field store cannot push undo entries itself without a cycle. The store mutates; `useFieldEditing.ts` captures, calls it, and records exactly one entry. `utils/fieldGeometry.ts` is pure — align and distribute are the easiest thing here to get subtly wrong and the easiest to test, so they are tested apart from any store, in stored coordinates.

The multi-selection panel deliberately carries **no per-field inputs**. A name typed into six fields at once is the properties-panel undo problem this repository has already decided not to solve by accident.

**Removing the selection is one request, one undo entry and one message** ([`features/0050`](../../features/0050-marquee-selection-and-multi-field-delete.md)). It is not a loop over the single-field delete, and the reason changed with [`features/0049`](../../features/0049-every-field-write-re-embeds-the-pdf.md): every field write re-embeds the stored PDF, so thirty deletions would be thirty rewrites of one document, one behind another, while the author waits. `POST /forms/:formId/fields/delete` does it in one transaction and one embed. What the client still has to do per field is the **undo** rule of [`features/0047`](../../features/0047-undo-covers-field-edits.md), applied to the set *before* anything is pushed: a hard-deleted field returns under a fresh local id, an archived one does not return at all (its way back is the rail's Restore), and every older entry forgets both — one dead id in one old entry `400`s every later save of the form until the page is reloaded. Fields that were never saved are dropped locally and are not in the request, because they have no row and an unknown id fails the whole thing.

### One thing ends an editor session

`useFormManagement().resetEditorSession()` closes the document, clears the fields, forgets the form and empties the undo stack — the four together. They live in stores that outlive the route and each other, and ending only one of them has been a bug every time: closing the document on its own left the fields behind, so the next PDF opened with the previous form's fields drawn on it, and saving would have written them into the new form. Everything that abandons a document goes through it: the editor's close button, discarding on the way out, `New form`, and opening an existing form. Undo belongs to a session too — an entry kept across a close would offer to restore one document's bytes, or one form's fields, into the next.

Because the edits are held, three things have to exist together and are easy to drop one of:

- `Save` saves the fields **first**, then the document bytes. The field save embeds the AcroForm into the PDF on the server; uploading the browser's copy afterwards is the only order that does not overwrite it.
- The editor says the edits are unsaved, next to the button that saves them.
- `EditorView.vue` guards both exits — `beforeunload` for closing the tab, `onBeforeRouteLeave` for **every** in-app navigation, whichever control started it.

The in-app guard is `UnsavedChangesDialog.vue`, in the product's own styling rather than a `window.confirm`. That matters less than what it offers: the browser dialog had two answers, *lose the work* or *stay*, and the one people want is **Save and leave**, which is the accent action.

It also covers a second way to lose work that is not an edit at all. A PDF that has been opened but never given a field has **no form row**, so closing the editor discarded the document itself. `saveDocumentToDatabase()` stores it with no fields — the document is the work — and `createFormForCurrentDocument` now uploads the open document's bytes whenever a form is created. Without that, `autoInitializeForm` produced a form with a null `pdfUrl`: listed on the dashboard, and failing to open with *"This form has no PDF"*.

`persistEditedDocument` uploads through the existing `POST /api/upload` and repoints the form with `PUT /api/forms/:id` (`formsService.update`); no new endpoint, because those two already do this. It does not re-save the extracted fields — the bytes already carry the embedded AcroForm, so that would duplicate every field — and it does not delete the file it replaced, deliberately: **the server does that on the repoint** ([`features/0046`](../../features/0046-editor-save-collects-the-replaced-document.md)). Only the API can answer whether another form still points at those bytes, so this client neither asks nor names bytes to destroy — and a `DELETE /api/uploads/:key` would also never run for the tab that is closed between the upload and the repoint.

### The base scale and the zoom are both called "scale"

A field's position is stored **once**, in canvas pixels at a base scale of `1.5` with the page upright, and that number is now `BASE_SCALE`, exported from `utils/pdfCoordinates.ts` ([`features/0052`](../../features/0052-stored-positions-round-trip.md)). It was a bare literal in nine places before that.

**`documentStore.activeDocument.scale` is not it.** That is the *zoom* — `setScale` writes it from the viewer's buttons and clamps it to 0.5–3.0 — and it is used as `scale / BASE_SCALE` to decide where a stored position is *drawn*. The two are equal by default, which is precisely why mistaking one for the other survives every manual check: it is invisible until somebody zooms.

Three places had made that mistake and are fixed: `useDownloadPDF.ts` and `useFormFieldsExport.ts` divided stored positions by the zoom before embedding, so a document downloaded after zooming in carried every field in the wrong place; `usePDFFieldsLoader.ts` multiplied by the zoom while reading an AcroForm *into* storage, so extracting while zoomed in wrote every position scaled by whatever the author happened to be looking through. `utils/pdfFieldEmbedder.ts` no longer takes a scale from its callers at all — a stored position has exactly one scale in it, so the function does not need to be told.

**A screen delta becomes a stored delta by dividing by both ratios** ([`features/0053`](../../features/0053-a-dragged-field-follows-the-pointer.md)). There is a third number beside those two: `displayScale`, `canvas.clientWidth / canvas.width` in `PDFViewer.vue`, which is what `canvas { max-width: 100% }` does to a page wider than its column. The overlay applies it as one `transform: scale(...)`, so a field is drawn at `stored × scaleFactor × displayScale` and one screen pixel is `1 / (scaleFactor × displayScale)` stored ones. `FormFieldItem.vue` converts the delta once, at the top of `onDrag` and `onResize`, and everything downstream — the edge clamp, the grid snap, `minSize`, the per-field offsets of a multi-selection — works in stored units.

Dragging used to add the screen delta straight to a stored coordinate, so a field crawled behind the cursor when zoomed in and ran ahead of it in a narrow window. **Dividing by the zoom alone is the half-fix to avoid**: at the default zoom `scaleFactor` is 1 and `displayScale` is whatever the window makes it, so that version stays wrong in the configuration most people use while looking correct to anybody testing by zooming. The arrow keys are exempt from all of this by definition — they nudge in stored units and have no screen delta.

**There are two embedders and they are pinned to each other by a shared worked example.** `pdf-processor.ts` on the server and `utils/pdfFieldEmbedder.ts` in the browser implement the same mapping; `backend/tests/pdf-processor.spec.ts` and `utils/pdfFieldEmbedder.spec.ts` assert the *same* stored rectangle produces the *same* PDF rectangle, on a deliberately non-square page. Before that each was pinned only to itself, which is how they drifted. The backend keeps its own `DEFAULT_SCALE` because the workspaces share no package, and a shared package for one number is worse than a comment in each.

One property of the round trip is worth knowing before it looks like a bug: `pdf-lib` **expands** a widget rectangle by half its border on each side, so a bordered field comes back 0.75 stored pixels up and left and 1.5 wider and taller. It is fixed and it does not accumulate — nothing writes an extracted position back over a stored one except `syncFieldsFromPDF`, and only for a form that has never had a field.

### Page rotation

Field positions are stored **once**, in canvas pixels at the base scale with the page upright, because that is what the backend embeds against (`pdf-processor.ts`). Rotating the view must never change what is stored — only where the field is drawn.

**Four** faults lived here, and the first fix only removed two of them:

1. pdf.js already renders a rotated page (`getViewport({ scale, rotation })`) and `PDFViewer.vue` **also** applied a CSS `rotate()` to the wrapper, so 90° displayed as 180°.
2. Nothing mapped field geometry through the rotation at all.
3. Removing that CSS binding broke the overlay in a new way. The canvas size reached it as `:canvas-width="canvasRef?.width"`, and **`canvas.width` is a plain DOM property — assigning it tells Vue nothing.** The `:style` binding on `rotation` had been forcing a re-render on every turn and hiding that. `PDFViewer.vue` now keeps a reactive `canvasSize`, and anything needing the canvas size reads it.
4. `canvas { max-width: 100%; height: auto }` means the canvas is usually *drawn* smaller than the pixels it holds — and always is once the page is turned a quarter, because the rotated canvas is wider than the column. `canvasSize.displayScale` carries that ratio, measured with a `ResizeObserver`. The observer is attached by a watcher on `canvasRef`, not only in `onMounted`: on the public form the viewer mounts before the canvas exists.

**The overlay applies that ratio once, to itself.** It is sized in the canvas's own pixels and given `transform: scale(displayScale)` with a top-left origin, so everything inside it is laid out in canvas pixels and nothing below needs to know the display ratio exists. The first attempt multiplied it into each field's geometry instead, which is an agreement every call site has to remember — and on a narrow window the fields drifted off the page. A click has to be divided back out (`getBoundingClientRect` reports the *visual* box), and that division lives in one place, next to the transform.

The lesson worth keeping: **a DOM property is not reactive state.** Two of these four were the same mistake, one of them introduced by fixing the other.

`utils/pdfCoordinates.ts` now holds three functions with tests, including the round trip that is the property that matters:

| | |
|---|---|
| `rotateFieldRect` | stored rect → where to draw it |
| `unrotateFieldPoint` | a click on the rotated page → what to store |
| `unrotatedPageSize` | the page's upright size, worked back out of the canvas pdf.js produced |

They are inverses, and a disagreement between them saves fields in the wrong place silently. Dragging and resizing are refused while the page is rotated rather than applying an unmapped screen delta — see [`docs/BACKLOG.md`](../BACKLOG.md).

The **landing page** is designed and unbuilt, and is a [parallel track](./10-saas-roadmap.md#parallel-track-the-landing-page) rather than a step in the chain.

## 9. What the frontend is missing

1. **A server-state library** (TanStack Query for Vue) for reads. Today every store hand-manages `loading` / `error` / caching, and there is no request deduplication or background refetch. `useAsyncAction` stays for writes; reads are where the manual approach is costing the most.
2. **A field-scale contract with the backend.** See section 4 — the highest-risk implicit coupling in the repo.
3. **Shared types generated from the backend Zod schemas**, so `CreateFieldData` cannot drift from the server's validator.
4. **i18n.** The UI is English except for a handful of Spanish placeholders (`"Escribe aquí..."`, `"Buscar en el documento..."`). That is drift, not a decision. Fix it with an i18n layer rather than string-by-string, because it will need one anyway.
5. **VueUse** for the hand-rolled `useDragAndDrop` and `useGridOverlay`. Evaluate individually — some of these encode editor-specific behaviour that a generic helper will not cover.
6. ~~**Error reporting from the browser.**~~ **Built** ([`features/0034`](../../features/0034-error-tracking-on-api-and-spa.md)). `services/error-tracking.ts` is the only module importing the SDK; `main.ts` wires `app.config.errorHandler` plus `unhandledrejection` and `error` listeners, because Vue's handler sees only what throws inside a component. Two things about it that shape frontend work rather than operations. **`ApiError` now carries `requestId`**, read from the `X-Request-Id` response header, so a browser report names the server request that failed — attach it when reporting from a new call site. And **nothing is reported from a route whose `meta.public` is true**, so an error on the public form or the invitation page still goes nowhere; that is a privacy decision, not an oversight, and it is filed in [`docs/BACKLOG.md`](../BACKLOG.md).
