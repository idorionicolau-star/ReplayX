import { expect, test } from '@playwright/test';
import { enterAsGuest } from './helpers';

test('definições: interruptor do replay e desenhos em tempo real entre aparelhos (ligado por omissão)', async ({ page }) => {
  await enterAsGuest(page);
  await page.getByRole('button', { name: 'Definições', exact: true }).first().click();
  await page.getByRole('tab', { name: 'Replay' }).click();
  await expect(page.getByText('Vários aparelhos')).toBeVisible();
  const row = page.getByText('Replay e desenhos em tempo real entre os meus aparelhos (mesma conta)');
  await expect(row).toBeVisible();
  const sw = row.locator('xpath=ancestor::*[self::div or self::label][1]').getByRole('switch');
  await expect(sw).toBeChecked();
  await sw.click();
  await expect(sw).not.toBeChecked();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rx-settings') ?? '{}').state?.liveSync)).toBe(false);
});
