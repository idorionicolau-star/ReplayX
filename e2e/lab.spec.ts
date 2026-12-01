import { expect, test } from '@playwright/test';
import { enterAsGuest, waitBars } from './helpers';

/**
 * 30 dias úteis de M1 (formato MT5) com um padrão escondido: das 06h às 09h UTC o preço sobe e das 12h às 15h desce.
 * O laboratório tem de o encontrar e confirmar fora da amostra.
 */
function csv(): string {
  let s = 99;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const norm = () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
  const rows = ['<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>'];
  let p = 1.27;
  let t = Date.UTC(2024, 0, 1) / 1000;
  let n = 0;
  while (n < 30 * 1440) {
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

  // o resultado fica guardado: depois de recarregar, aparece sem reaprender
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __rxCharts?: Map<string, unknown> }).__rxCharts?.size);
  // o separador fica aberto depois de recarregar (só se abre se estiver fechado)
  if (!(await page.getByTestId('lab-panel').isVisible())) await page.getByTestId('bottom-tab-lab').click();
  await expect(page.getByTestId('lab-verdict')).toContainText('Encontrei vantagem');
});
