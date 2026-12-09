import { expect, test } from '@playwright/test';

test.describe('TK103B app', () => {
  test('health reports version', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.version).toBeTruthy();
  });

  test('loads the tracker shell with the main map', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('header.toolbar')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Main' })).toBeVisible();
    await expect(page.getByLabel('Tracker')).not.toContainText('Main');
    await expect(page.locator('.status-bar-live .last-known')).toBeVisible();
    await expect(page.locator('.app-version')).toContainText(/ci|dev|e2e|v/i);
  });

  test('trackers API responds', async ({ request }) => {
    const res = await request.get('/api/trackers');
    expect(res.ok()).toBeTruthy();
    const rows = await res.json();
    expect(Array.isArray(rows)).toBe(true);
  });
});
