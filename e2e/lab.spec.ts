import { expect, test } from '@playwright/test';
import { enterAsGuest, waitBars } from './helpers';

/**
 * 30 dias úteis de M1 (formato MT5) com um padrão escondido: das 06h às 09h UTC o preço sobe e das 12h às 15h desce.
 * O laboratório tem de o encontrar e confirmar fora da amostra.
 */
function csv(endHour?: number, days = 30): string {
  let s = 99;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const norm = () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
  const rows = ['<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>'];
  let p = 1.27;
  let t = Date.UTC(2024, 0, 1) / 1000;
  let n = 0;
  while (n < days * 1440) {
    const d = new Date(t * 1000);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      t += 60;
      continue;
    }
    const h = d.getUTCHours();
    const drift = (h >= 6 && h < 9 ? 0.35 : h >= 12 && h < 15 ? -0.35 : 0) * 0.0001;
    const o = p;
    const c = o + drift + norm() * 0.0001;
    const f = (v: number) => v.toFixed(5);
    rows.push(`${d.toISOString().slice(0, 10).replace(/-/g, '.')}\t${d.toISOString().slice(11, 19)}\t${f(o)}\t${f(Math.max(o, c) + Math.abs(norm()) * 0.00005)}\t${f(Math.min(o, c) - Math.abs(norm()) * 0.00005)}\t${f(c)}`);
    p = c;
    t += 60;
    n++;
  }
  // acabar numa hora certa (para a última vela cair dentro da janela do padrão)
  if (endHour !== undefined) while (rows.length > 1 && !rows[rows.length - 1].split('\t')[1].startsWith(`${String(endHour).padStart(2, '0')}:30`)) rows.pop();
  return rows.join('\n');
}

test('laboratório: aprende um mercado importado, encontra o padrão escondido e explica as regras', async ({ page }) => {
  test.setTimeout(240_000);
  await enterAsGuest(page);
  await page.click('[data-testid=symbol-button]');
  await page.getByRole('button', { name: 'Importados' }).click();
  await page.getByTestId('csv-open').click();
  await page.getByTestId('csv-file').setInputFiles({ name: 'PLANT.csv', mimeType: 'text/csv', buffer: Buffer.from(csv()) });
  await expect(page.getByTestId('csv-summary')).toContainText(/43.?200 velas/);
  await page.getByTestId('csv-save').click();
  await waitBars(page, 100);
  await page.getByRole('button', { name: '1m', exact: true }).first().click();
  await waitBars(page, 1000);

  await page.getByTestId('bottom-tab-lab').click();
  await expect(page.getByTestId('lab-panel')).toContainText('PLANT');
  await page.getByTestId('lab-max').selectOption('50000');
  await page.getByTestId('lab-run').click();
  await expect(page.getByTestId('lab-progress')).toBeVisible();
  await expect(page.getByTestId('lab-summary')).toBeVisible({ timeout: 200_000 });
  await expect(page.getByTestId('lab-verdict')).toContainText('Encontrei vantagem');
  await expect(page.getByTestId('lab-rules')).toContainText('Confirmada fora da amostra');
  // a regra fala da hora do padrão escondido
  await expect(page.getByTestId('lab-rules')).toContainText(/entre as (06h e as 09h|12h e as 15h)/);

  // comparar timeframes: aprende também em M5 e aparece na tabela ao lado do M1
  await page.getByTestId('lab-view-compare').click();
  for (const tf of ['15m', '30m', '1h']) await page.getByTestId(`lab-cmp-${tf}`).uncheck();
  await page.getByTestId('lab-cmp-5m').check();
  await page.getByTestId('lab-cmp-run').click();
  await expect(page.getByTestId('lab-cmp-status')).toContainText('Feito', { timeout: 200_000 });
  await expect(page.getByTestId('lab-cmp-row')).toHaveCount(2);
  await expect(page.getByTestId('lab-cmp-table')).toContainText('5m');
  await expect(page.getByTestId('lab-cmp-table')).toContainText('1m');
  await page.getByTestId('lab-view-rules').click();

  // o resultado fica guardado: depois de recarregar, aparece sem reaprender
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __rxCharts?: Map<string, unknown> }).__rxCharts?.size);
  // o separador fica aberto depois de recarregar (só se abre se estiver fechado)
  if (!(await page.getByTestId('lab-panel').isVisible())) await page.getByTestId('bottom-tab-lab').click();
  await expect(page.getByTestId('lab-verdict')).toContainText('Encontrei vantagem');
});

test('laboratório: o sinal da última vela aparece como caixa no gráfico; no replay reaprende sozinho até ao cursor', async ({ page }) => {
  test.setTimeout(300_000);
  await enterAsGuest(page);
  await page.click('[data-testid=symbol-button]');
  await page.getByRole('button', { name: 'Importados' }).click();
  await page.getByTestId('csv-open').click();
  // 60 dias que acabam às 13:30 UTC, dentro da janela em que o padrão desce; em M15 (o replay da conta de demonstração é a partir de M15)
  await page.getByTestId('csv-file').setInputFiles({ name: 'SIG.csv', mimeType: 'text/csv', buffer: Buffer.from(csv(13, 60)) });
  await page.getByTestId('csv-save').click();
  await waitBars(page, 500);
  await page.getByTestId('bottom-tab-lab').click();
  await page.getByTestId('lab-run').click();
  await expect(page.getByTestId('lab-summary')).toBeVisible({ timeout: 200_000 });
  await expect(page.getByTestId('lab-signal')).toContainText('Venda');
  // a caixa do sinal aparece no gráfico, marcada como do laboratório
  const labBoxes = () =>
    page.evaluate(() => {
      const c = [...(window as unknown as { __rxCharts: Map<string, { drawings: { type: string; data?: { tags?: string[] } }[] }> }).__rxCharts.values()][0];
      return c.drawings.filter((d) => d.data?.tags?.includes('lab')).map((d) => d.type);
    });
  await expect.poll(labBoxes, { timeout: 10_000 }).toEqual(['short']);

  // replay: o modelo de hoje viu o futuro, por isso reaprende sozinho só até ao cursor
  await page.click('[data-testid=replay-button]');
  const cx = await page.evaluate(() => {
    const c = [...(window as unknown as { __rxCharts: Map<string, { bars: { time: number }[]; timeToX(t: number): number }> }).__rxCharts.values()][0];
    return c.timeToX(c.bars[c.bars.length - 40].time);
  });
  const cv = (await page.locator('canvas').first().boundingBox())!;
  await page.mouse.click(cv.x + cx, cv.y + 200);
  await expect(page.getByTestId('replay-bar')).toBeVisible();
  await expect(page.getByTestId('lab-auto')).toContainText('Modelo do replay aprendido até', { timeout: 200_000 });
});
