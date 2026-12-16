import { expect, test, type Page } from '@playwright/test';

// Warnings that are expected in a GPU-less CI browser.
const BENIGN = [/WebGPU is not available/, /No available adapters/, /GL Driver Message/, /PCFSoftShadowMap has been removed/, /GPU stall due to ReadPixels/];

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !BENIGN.some((r) => r.test(m.text()))) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`${e.name}: ${e.message}`));
  return errors;
}

type MD = { state(): string; phase(): string | undefined; speed(): number; autopilot(a: object | null): void; finishNow(): void };
const md = (page: Page) => page.evaluate.bind(page);

test('boots, menu renders, race starts, car moves, results show — with no console errors', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?quality=low');

  // menu
  await page.waitForFunction(() => (window as unknown as { __md?: MD }).__md?.state() === 'menu', null, { timeout: 120_000 });
  await expect(page.locator('.title')).toContainText('Modulo');
  await expect(page.locator('.item.focus')).toContainText('Race');

  // menu → track select → race (keyboard path, like a player)
  await page.keyboard.press('Enter');
  await expect(page.locator('.card').first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('.loading')).toBeVisible();
  await page.waitForFunction(() => (window as unknown as { __md: MD }).__md.state() === 'race', null, { timeout: 180_000 });
  await expect(page.locator('.hud')).toBeVisible();

  // countdown → racing
  await page.waitForFunction(() => (window as unknown as { __md: MD }).__md.phase() === 'racing', null, { timeout: 120_000 });
  await md(page)(() => (window as unknown as { __md: MD }).__md.autopilot({ throttle: 1 }));
  await page.waitForFunction(() => (window as unknown as { __md: MD }).__md.speed() > 8, null, { timeout: 120_000 });

  // pause menu
  await md(page)(() => (window as unknown as { __md: MD }).__md.autopilot(null));
  await page.keyboard.press('Escape');
  await expect(page.locator('.screen .item', { hasText: 'Resume' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.screen .item', { hasText: 'Resume' })).toHaveCount(0);

  // results
  await md(page)(() => (window as unknown as { __md: MD }).__md.finishNow());
  await expect(page.locator('.results')).toBeVisible();
  await expect(page.locator('.results tr.me')).toHaveCount(1);

  expect(errors, errors.join('\n')).toEqual([]);
});
