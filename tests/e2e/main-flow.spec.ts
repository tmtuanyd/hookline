/// <reference lib="dom" />
import { expect, test, type Page } from '@playwright/test';

/** Collects everything the browser reports as wrong, so a clean run means a clean console. */
function watchForProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  return problems;
}

test('a visitor sends an event, reads its request and replays a dead letter', async ({ page }) => {
  const problems = watchForProblems(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open a live workspace' }).click();

  // The board: a lane for each endpoint, filled from the seeded history and the live stream.
  const lane = page.getByRole('listbox', { name: /Attempts for Billing ledger/ });
  await expect(lane.getByRole('option').first()).toBeAttached();

  // Send an event and follow it to the receiver.
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: /Send/ }).click();
  await page.getByRole('button', { name: 'Send the event' }).click();
  await expect(page.getByRole('heading', { name: /^Accepted for/ })).toBeVisible();
  // Sooner than the next regular refresh, which comes every five seconds.
  await expect(page.getByText('You have sent 1 of 1,000 events')).toBeVisible({ timeout: 1_000 });
  const receipt = page.getByRole('button', { name: /Billing ledger.*Delivered/ });
  await expect(receipt).toBeVisible({ timeout: 15_000 });
  await receipt.click();
  const sheet = page.getByRole('dialog', { name: 'Delivery' });
  await expect(sheet.getByRole('heading', { name: 'invoice.paid' })).toBeVisible();
  await expect(sheet.getByText('It accepted the event once and processed it once.')).toBeVisible();
  await sheet.getByText('Request', { exact: true }).click();
  await expect(sheet.getByText('webhook-signature')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(receipt).toBeFocused();

  // Repair the receiver that always fails, then replay one of its dead letters.
  await nav.getByRole('link', { name: 'Board' }).click();
  await page.getByLabel('How the test receiver Fraud screening behaves').selectOption('healthy');
  await nav.getByRole('link', { name: /Dead/ }).click();
  await page.getByLabel('Endpoint', { exact: true }).selectOption({ label: 'Fraud screening' });
  await page
    .getByLabel(/^Select .* for Fraud screening$/)
    .first()
    .check();
  await page.getByRole('button', { name: 'Replay 1 selected' }).click();
  await expect(page.getByText('1 delivery back in the queue')).toBeVisible();

  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
  expect(problems).toEqual([]);
});

test('keeps filters and the open delivery in the address', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open a live workspace' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Deliveries' }).click();
  await page.getByLabel('Status').selectOption('dead');
  await expect(page).toHaveURL(/status=dead/);
  await page.locator('main li a').first().click();
  await expect(page).toHaveURL(/delivery=dlv_/);

  await page.reload();
  await expect(
    page.getByRole('dialog', { name: 'Delivery' }).getByText('Dead, no attempts left'),
  ).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Delivery' })).toBeHidden();
  await expect(page.getByLabel('Status')).toHaveValue('dead');
});

test('says so when the workspace is gone', async ({ page }) => {
  await page.goto('/app/deliveries');
  await expect(page.getByRole('heading', { name: 'There is no workspace here' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open a new workspace' })).toBeVisible();
});
