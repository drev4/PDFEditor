import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { registerNewUser } from './helpers';

const FIXTURE_PDF = path.join(process.cwd(), 'backend', 'test-fixtures', 'valid.pdf');

async function openEditor(page: Page) {
  await page.goto('/dashboard/editor');
  await page.locator('input[type="file"]').first().setInputFiles(FIXTURE_PDF);
  await expect(page.locator('.pdf-viewer-container')).toBeVisible({ timeout: 30000 });
  // The text layer is the last thing a render draws.
  await expect(page.locator('.text-layer span').first()).toBeAttached({ timeout: 30000 });
}

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} has no box`);
  return found;
};

// What only a real browser can show about the editor's layout (features/0055).
test.describe('The editor', () => {
  test.beforeEach(async ({ page }) => {
    await registerNewUser(page, 'editor');
  });

  test('saves, renames and publishes from the top bar', async ({ page }) => {
    await openEditor(page);
    await expect(page.locator('[data-testid="save-state"]')).toHaveText('Unsaved changes');
    await expect(page.locator('[data-testid="share-button"]')).toBeDisabled();

    await page.locator('[data-testid="save-button"]').click();
    await expect(page.locator('[data-testid="save-state"]')).toHaveText('Saved', { timeout: 30000 });
    await expect(page.locator('[data-testid="form-status"]')).toHaveText('Draft');

    const title = page.locator('[data-testid="form-title-input"]');
    await title.fill('Supplier intake');
    await title.press('Enter');

    await page.locator('[data-testid="share-button"]').click();
    await page.locator('.p-dialog').getByRole('switch').first().click();
    await expect(page.locator('[data-testid="form-status"]')).toHaveText('Published');
    await page.keyboard.press('Escape');

    await page.locator('[data-testid="back-to-forms"]').click();
    await expect(page.locator('[data-testid="form-row"]')).toContainText('Supplier intake');
  });

  test('a page added in the rail is not lost by leaving', async ({ page }) => {
    await openEditor(page);
    await page.locator('[data-testid="save-button"]').click();
    await expect(page.locator('[data-testid="save-state"]')).toHaveText('Saved', { timeout: 30000 });

    await page.locator('[data-testid="add-page"]').click();
    await expect(page.locator('[data-testid="page-thumbnail-2"]')).toBeVisible();
    await expect(page.locator('[data-testid="save-state"]')).toHaveText('Unsaved changes');

    await page.locator('[data-testid="back-to-forms"]').click();
    await expect(page.locator('[data-testid="unsaved-changes-dialog"]')).toBeVisible();
  });

  // Saving takes as long as the network does, and the author keeps working.
  test('a field moved while its save is on the way stays where it was put', async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/fields/bulk', async route => {
      await held;
      await route.continue();
    });
    await openEditor(page);
    await page.locator('[data-testid="add-field-text"]').first().click();
    const sent = page.waitForRequest('**/fields/bulk');
    await page.locator('.form-fields-overlay').click({ position: { x: 160, y: 160 } });
    await sent;

    const before = await box(page, '.form-field-item');
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 60, before.y + before.height / 2 + 40, { steps: 4 });
    const answered = page.waitForResponse('**/fields/bulk');
    release();
    await answered;
    await page.waitForTimeout(300);
    // The save has renamed the field under the pointer by now.
    await page.mouse.move(before.x + before.width / 2 + 120, before.y + before.height / 2 + 80, { steps: 4 });
    await page.mouse.up();

    const after = await box(page, '.form-field-item');
    expect(Math.abs(after.x - before.x - 120)).toBeLessThan(3);
    await expect(page.locator('[data-testid="save-state"]')).toHaveText('Unsaved changes');

    await page.keyboard.press('Control+z');
    await expect.poll(async () => Math.round((await box(page, '.form-field-item')).x)).toBe(Math.round(before.x));
  });

  test('zooming in enlarges the page and the fields stay on it', async ({ page }) => {
    await openEditor(page);
    const before = await box(page, '.page-paper');

    await page.getByLabel('Zoom in').click();
    await page.getByLabel('Zoom in').click();

    await expect.poll(async () => (await box(page, '.page-paper')).width).toBeGreaterThan(before.width * 1.2);
    const paper = await box(page, '.page-paper');
    const overlay = await box(page, '.form-fields-overlay');
    expect(Math.abs(overlay.width - paper.width)).toBeLessThan(2);
    expect(Math.abs(overlay.x - paper.x)).toBeLessThan(2);
  });

  test('text is written where its preview was, on a narrow window', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openEditor(page);

    await page.locator('[data-testid="tool-text"]').click();
    await page.locator('.text-preview-input').fill('Written here');
    const preview = await box(page, '.text-preview-input');
    await page.getByRole('button', { name: 'Place text' }).click();

    const written = page.locator('.text-layer span', { hasText: 'Written here' });
    await expect(written).toBeAttached({ timeout: 30000 });
    const placed = (await written.boundingBox())!;
    expect(Math.abs(placed.x - preview.x)).toBeLessThan(6);
    expect(Math.abs(placed.y - preview.y)).toBeLessThan(10);
  });

  test('fits a phone: the page takes the width and the panel comes up on selection', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEditor(page);
    expect((await box(page, '.page-paper')).width).toBeGreaterThan(330);
    await expect(page.locator('[data-testid="field-panel"]')).toBeHidden();

    await page.locator('[data-testid="editor-menu-button"]').click();
    await page.locator('.p-drawer [data-testid="add-field-text"]').click();
    // The drawer covers the page the next tap is meant for.
    await expect(page.locator('.p-drawer')).toHaveCount(0);

    await page.locator('.form-fields-overlay').click({ position: { x: 120, y: 160 } });
    await expect(page.locator('.form-field-item')).toHaveCount(1);
    await expect(page.locator('[data-testid="field-panel"]')).toBeVisible();
  });
});
