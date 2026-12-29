import { test, expect } from '@playwright/test';
import { API_URL, createPublishedForm, freshAuthHeaders, type SeededForm } from './helpers';

// This suite used to point at a hardcoded shareId ('53SGWRKS0N8E') that existed
// on nobody's machine, so both tests failed everywhere. Each test now creates
// its own published form over the API and submits to that.
test.describe('Public Form Submission', () => {
    let form: SeededForm;

    test.beforeEach(async ({ request }) => {
        form = await createPublishedForm(request);
    });

    test('should allow a public user to fill and submit a form', async ({ page }) => {
        const response = await page.goto(`/form/${form.shareId}`);
        expect(response?.status()).toBe(200);

        // `.pdf-viewer-container` is the real class; `.pdf-viewer` never existed.
        await page.waitForSelector('.pdf-viewer-container', { timeout: 30000 });

        const fields = page.locator('.public-field-item');
        await expect(fields.first()).toBeVisible({ timeout: 30000 });

        // The respondent notice (features/0032). The form is created by the
        // fixture without asking for metadata, so the default holds and the
        // notice must **not** claim an address is recorded. A notice that
        // over-claims is as wrong as one that under-claims, and this is the
        // assertion that catches the flag being ignored end to end.
        const notice = page.locator('[data-testid="respondent-notice"]');
        await expect(notice).toBeVisible();
        await expect(notice).toContainText('sent to the organization');
        await expect(notice).not.toContainText('IP address');

        const textInput = page.locator('.text-input').first();
        await expect(textInput).toBeVisible();
        await textInput.fill('E2E Test Submission');
        await textInput.blur();

        await page.locator('[data-testid="public-submit-button"]').click();

        // The dialog is headed "Review Your Responses" and its confirm button
        // reads "Confirm and Submit" - see SubmitPreviewModal.vue.
        await expect(page.locator('text=Review Your Responses')).toBeVisible();
        await page.locator('[data-testid="confirm-submit-button"]').click();

        // The route is /form/:shareId/confirmation - the old /form/confirm never matched.
        await page.waitForURL(/\/form\/[^/]+\/confirmation/, { timeout: 30000 });
        await expect(page.locator('text=Response Submitted')).toBeVisible();
    });

    // The page is drawn shrunk to fit a phone, and the fields have to shrink with
    // it. They did not: the viewer never measured a canvas that appeared after it
    // mounted, so every field kept its desktop size and position.
    test('lines the fields up with the document on a phone', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`/form/${form.shareId}`);
        await expect(page.locator('.public-field-item').first()).toBeVisible({ timeout: 30000 });

        // The fixture stores the field at x 50, y 50, 200 wide, in canvas pixels
        // at the default zoom — so on screen each is that times the shrink.
        await expect.poll(() => page.evaluate(() => {
            const canvas = document.querySelector<HTMLCanvasElement>('.page-paper')!;
            const box = canvas.getBoundingClientRect();
            const field = document.querySelector('.public-field-item')!.getBoundingClientRect();
            const shrink = box.width / canvas.width;
            return shrink < 0.9 && Math.max(
                Math.abs(field.x - box.x - 50 * shrink),
                Math.abs(field.y - box.y - 50 * shrink),
                Math.abs(field.width - 200 * shrink)
            ) < 1.5;
        })).toBe(true);
    });

    // pdf.js decodes scanned pages with files it fetches while rendering. When it
    // cannot find them the page is blank and nothing else fails. The fixture is
    // one fax-encoded image, solid black.
    test('draws a scanned document', async ({ page, request }) => {
        const scanned = await createPublishedForm(request, 'Your answer', 'scanned.pdf');
        await page.goto(`/form/${scanned.shareId}`);

        await expect.poll(() => page.evaluate(() => {
            const canvas = document.querySelector<HTMLCanvasElement>('.page-paper');
            if (!canvas?.width) return null;
            return [...canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data];
        }), { timeout: 30000 }).toEqual([0, 0, 0, 255]);
    });

    // The PDF's own fields are drawn by the overlay, so the canvas must not show
    // them too. This fixture holds one checkbox and nothing else.
    test("leaves the PDF's own checkbox off the canvas", async ({ page, request }) => {
        const withCheckbox = await createPublishedForm(request, 'Your answer', 'checkbox-field.pdf');
        await page.goto(`/form/${withCheckbox.shareId}`);

        await expect.poll(() => page.evaluate(() => {
            const canvas = document.querySelector<HTMLCanvasElement>('.page-paper');
            if (!canvas?.width) return null;
            const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
            return data.every(channel => channel === 255);
        }), { timeout: 30000 }).toBe(true);
    });

    // features/0054, end to end: the author turns the setting on, the notice
    // says so, confirming is blocked until a name is typed, and the stored
    // response carries the normalised name.
    test('asks for a declared name when the form requires one', async ({ page, request }) => {
        const updated = await request.put(`${API_URL}/forms/${form.formId}`, {
            headers: await freshAuthHeaders(request, form.author),
            data: { asksRespondentName: true }
        });
        expect(updated.ok(), `update failed: ${await updated.text()}`).toBeTruthy();

        await page.goto(`/form/${form.shareId}`);
        await page.waitForSelector('.pdf-viewer-container', { timeout: 30000 });
        await expect(page.locator('.public-field-item').first()).toBeVisible({ timeout: 30000 });

        await expect(page.locator('[data-testid="respondent-notice"]')).toContainText('not verified');

        await page.locator('.text-input').first().fill('E2E answer');
        await page.locator('[data-testid="public-submit-button"]').click();

        const confirm = page.locator('[data-testid="confirm-submit-button"]');
        await expect(confirm).toBeDisabled();

        await page.locator('[data-testid="respondent-name-input"]').fill('  Ada   Lovelace ');
        await expect(confirm).toBeEnabled();
        await confirm.click();

        await page.waitForURL(/\/form\/[^/]+\/confirmation/, { timeout: 30000 });

        const listed = await request.get(`${API_URL}/forms/${form.formId}/responses`, {
            headers: await freshAuthHeaders(request, form.author)
        });
        const { responses } = await listed.json();
        expect(responses[0].respondentName).toBe('Ada Lovelace');
    });

    test('should persist drafts in localStorage', async ({ page }) => {
        await page.goto(`/form/${form.shareId}`);
        await page.waitForSelector('.pdf-viewer-container', { timeout: 30000 });

        const textInput = page.locator('.text-input').first();
        await expect(textInput).toBeVisible({ timeout: 30000 });
        await textInput.fill('Persistent Draft Test');
        await textInput.blur();

        // The draft save is debounced.
        await page.waitForTimeout(1500);

        await page.reload();
        await page.waitForSelector('.pdf-viewer-container', { timeout: 30000 });

        await expect(page.locator('.text-input').first()).toHaveValue('Persistent Draft Test');
    });
});
