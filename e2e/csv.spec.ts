import { expect, test } from '@playwright/test';
import { enterAsGuest, waitBars } from './helpers';

/** M1 de 5 dias úteis (2024-03-04 a 2024-03-08), 08:00–20:00 UTC, no formato do MT5 com o relógio em UTC+2. */
function mt5Csv(): string {
  const rows = ['<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>'];
  let p = 1.27;
  for (let d = 4; d <= 8; d++) {
    for (let m = 8 * 60; m < 20 * 60; m++) {
      const t = new Date(Date.UTC(2024, 2, d, 0, m + 120)); // relógio do servidor = UTC+2
      const o = p;
      p += Math.sin((d * 1000 + m) / 37) * 0.00035 + 0.00001;
      const c = p;
      rows.push(`${t.toISOString().slice(0, 10).replace(/-/g, '.')}\t${t.toISOString().slice(11, 19)}\t${o.toFixed(5)}\t${(Math.max(o, c) + 0.0002).toFixed(5)}\t${(Math.min(o, c) - 0.0002).toFixed(5)}\t${c.toFixed(5)}\t100\t0\t10`);
    }
  }
  return rows.join('\n');
}

test('importar CSV: lê o ficheiro do MT5, abre o símbolo, mantém-no depois de recarregar e permite replay e caixa de backtest', async ({ page }) => {
  await enterAsGuest(page);
  await page.click('[data-testid=symbol-button]');
  await page.getByRole('button', { name: 'Importados' }).click();
  await page.getByTestId('csv-open').click();
  await page.getByTestId('csv-file').setInputFiles({ name: 'GBPUSD_M1.csv', mimeType: 'text/csv', buffer: Buffer.from(mt5Csv()) });
  await expect(page.getByTestId('csv-summary')).toContainText('3600 velas');
  await expect(page.getByTestId('csv-summary')).toContainText('2024-03-04 → 2024-03-08');
  await expect(page.getByTestId('csv-tf')).toHaveValue('1m');
  await page.getByTestId('csv-name').fill('GBPUSD-ALPHA');
  await page.getByTestId('csv-offset').selectOption({ label: 'UTC+2 (servidor MT5 no inverno)' });
  await expect(page.getByTestId('csv-summary')).toContainText('2024-03-04 → 2024-03-08');
  // convidado: a sincronização com a conta fica desligada e explicada
  await expect(page.getByTestId('csv-cloud')).toBeDisabled();
  await page.getByTestId('csv-save').click();

  await waitBars(page, 100);
  const info = await page.evaluate(() => {
    const c = [...(window as unknown as { __rxCharts: Map<string, { symbol: { id: string; precision: number }; bars: { time: number }[] }> }).__rxCharts.values()][0];
    return { id: c.symbol.id, precision: c.symbol.precision, first: c.bars[0].time, last: c.bars[c.bars.length - 1].time, n: c.bars.length };
  });
  expect(info.id).toBe('CSV:GBPUSD-ALPHA');
  expect(info.precision).toBe(5);
  // 08:00 do servidor UTC+2 → 06:00 UTC: a primeira vela do ficheiro é 2024-03-04 06:00 UTC… nós gerámos 08:00 UTC já com +2 somado
  expect(new Date(info.first * 1000).toISOString()).toBe('2024-03-04T08:00:00.000Z');
  expect(info.n).toBe(240);

  // sobrevive a recarregar a página (vem do IndexedDB)
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __rxCharts?: Map<string, { symbol: { id: string } | null; bars: unknown[] }> }).__rxCharts?.size);
  await waitBars(page, 100);
  const after = await page.evaluate(() => {
    const c = [...(window as unknown as { __rxCharts: Map<string, { symbol: { id: string; precision: number }; bars: { time: number }[] }> }).__rxCharts.values()][0];
    return { id: c.symbol.id, last: c.bars[c.bars.length - 1].time, precision: c.symbol.precision };
  });
  expect(after).toEqual({ id: 'CSV:GBPUSD-ALPHA', last: info.last, precision: 5 });

  // replay a meio da série e uma caixa de posição → o backtest funciona com estes dados
  await page.click('[data-testid=replay-button]');
  await page.mouse.click(600, 450);
  await expect(page.getByTestId('replay-bar')).toBeVisible();
  await page.waitForTimeout(1200);
  await page.click('[data-testid=fav-tool-long]');
  const canvas = (await page.locator('canvas').first().boundingBox())!;
  await page.mouse.click(canvas.x + 500, canvas.y + 300);
  await expect(page.getByTestId('backtest-chip')).toBeVisible();
  for (let i = 0; i < 40; i++) await page.click('[data-testid=replay-forward]');
  const cur = await page.evaluate(() => (window as unknown as { __rxCharts: Map<string, { cursor: number | null }> }).__rxCharts.values().next().value!.cursor);
  expect(cur).not.toBeNull();
  expect(cur!).toBeLessThanOrEqual(info.last + 900);
});

test('importar CSV: ficheiro sem velas mostra erro e apagar pede confirmação', async ({ page }) => {
  await enterAsGuest(page);
  await page.click('[data-testid=symbol-button]');
  await page.getByRole('button', { name: 'Importados' }).click();
  await page.getByTestId('csv-open').click();
  await page.getByTestId('csv-file').setInputFiles({ name: 'mau.csv', mimeType: 'text/csv', buffer: Buffer.from('nome,idade\nana,3\nrui,5\n') });
  await expect(page.getByTestId('csv-error')).toBeVisible();
  await page.getByTestId('csv-file').setInputFiles({ name: 'EURUSD.csv', mimeType: 'text/csv', buffer: Buffer.from(mt5Csv()) });
  await page.getByTestId('csv-save').click();
  await waitBars(page, 100);
  await page.click('[data-testid=symbol-button]');
  await page.getByRole('button', { name: 'Importados' }).click();
  await page.getByTestId('csv-open').click();
  const row = page.getByTestId('csv-row-EURUSD');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Apagar' }).click(); // 1.º clique só pede confirmação
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Apagar' }).click();
  await expect(row).toHaveCount(0);
});

test('importar CSV: vários ficheiros de uma vez juntam-se num só símbolo', async ({ page }) => {
  await enterAsGuest(page);
  await page.click('[data-testid=symbol-button]');
  await page.getByRole('button', { name: 'Importados' }).click();
  await page.getByTestId('csv-open').click();
  const all = mt5Csv().split('\n');
  const head = all[0];
  const rows = all.slice(1);
  const half = Math.floor(rows.length / 2);
  const f = (name: string, r: string[]) => ({ name, mimeType: 'text/csv', buffer: Buffer.from([head, ...r].join('\n')) });
  // fora de ordem e com 100 linhas em comum
  await page.getByTestId('csv-file').setInputFiles([f('b.csv', rows.slice(half - 100)), f('a.csv', rows.slice(0, half))]);
  await expect(page.getByTestId('csv-summary')).toContainText('3600 velas');
  await expect(page.getByTestId('csv-preview')).toContainText('100 velas apareciam em mais de um ficheiro');
  await page.getByTestId('csv-name').fill('JUNTO');
  await page.getByTestId('csv-save').click();
  await waitBars(page, 100);
  const n = await page.evaluate(() => (window as unknown as { __rxCharts: Map<string, { bars: unknown[]; symbol: { id: string } }> }).__rxCharts.values().next().value!.bars.length);
  expect(n).toBe(240);
});
