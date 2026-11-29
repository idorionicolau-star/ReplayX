import { expect, test, type Page } from '@playwright/test';
import { chooseSymbol, enterAsGuest, waitBars } from './helpers';

/** Desenha `n` caixas (alternando longa/curta) em velas do passado, com a entrada no fecho da vela. */
async function drawBoxes(page: Page, n: number) {
  const canvas = (await page.locator('canvas').first().boundingBox())!;
  for (let k = 0; k < n; k++) {
    await page.click(`[data-testid=fav-tool-${k % 2 ? 'short' : 'long'}]`);
    const pt = await page.evaluate((k) => {
      const c = [...(window as unknown as { __rxCharts: Map<string, { bars: { time: number; close: number }[]; timeToX(t: number): number; priceToY(p: number): number }> }).__rxCharts.values()][0];
      const b = c.bars[c.bars.length - 30 - k * 9];
      return { x: c.timeToX(b.time), y: c.priceToY(b.close) };
    }, k);
    await page.mouse.click(canvas.x + pt.x, canvas.y + pt.y);
    await page.waitForTimeout(120);
  }
}

test('regras e etiquetas: marcar na caixa e ver o resultado no backtest; simulador de prop firm', async ({ page }) => {
  await enterAsGuest(page);
  await chooseSymbol(page, 'SIM-FX', 'DEMO:SIMFX');
  await waitBars(page, 300);
  await drawBoxes(page, 24);

  // a última caixa fica selecionada: marca itens e uma etiqueta
  await page.getByTestId('box-rules').click();
  await expect(page.getByTestId('box-checklist')).toBeVisible();
  for (const id of ['struct', 'fifty', 'trend', 'session', 'stop']) await page.getByTestId(`box-check-${id}`).check();
  await page.getByTestId('box-tag-Lateral').click();
  await page.getByTestId('box-note').fill('teste');
  await page.getByTestId('box-note').blur();
  const marked = await page.evaluate(() => {
    const c = [...(window as unknown as { __rxCharts: Map<string, { drawings: { data?: { checks?: string[]; tags?: string[]; note?: string } }[] }> }).__rxCharts.values()][0];
    const d = c.drawings[c.drawings.length - 1];
    return d.data;
  });
  expect(marked?.checks).toHaveLength(5);
  expect(marked?.tags).toEqual(['Lateral']);
  expect(marked?.note).toBe('teste');
  await page.keyboard.press('Escape');

  await page.getByTestId('backtest-chip').click();
  await page.getByTestId('bt-rules-toggle').click();
  await expect(page.getByTestId('bt-rules')).toBeVisible();
  // a caixa marcada pode ter ficado sem entrada: só conta se for um trade; a vista diz o que falta ou mostra o resumo
  const summary = page.getByTestId('bt-rules-summary');
  if (await summary.count()) await expect(summary).toContainText('checklist completa');

  // simulador
  await page.getByTestId('bt-prop-toggle').click();
  await expect(page.getByTestId('bt-prop')).toBeVisible();
  await expect(page.getByTestId('bt-prop-run')).toBeVisible();
  await expect(page.getByTestId('bt-prop-odds')).toContainText(/Simulação|precisa de pelo menos/);
  await page.getByTestId('bt-prop-preset').selectOption('alpha-pro-6');
  expect(await page.getByTestId('bt-prop-targetPct').inputValue()).toBe('6');
  expect(await page.getByTestId('bt-prop-dailyPct').inputValue()).toBe('3');
  await page.getByTestId('bt-prop-riskPct').fill('1');
  await expect(page.getByTestId('bt-prop-run')).toBeVisible();
});

test('alerta de pausa: perdas seguidas mostram o aviso no cartão e no selo', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('rx-settings', JSON.stringify({ state: { pauseLosses: 2, pauseDayLossR: 0 }, version: 3 })));
  await enterAsGuest(page);
  await chooseSymbol(page, 'SIM-FX', 'DEMO:SIMFX');
  await waitBars(page, 300);
  await drawBoxes(page, 30);
  await page.getByTestId('backtest-chip').click();
  // com 30 caixas há perdas seguidas no fim; se calhar acabar em ganho, o aviso não aparece (por isso confirmamos pela contagem)
  const info = await page.evaluate(() => {
    const raw = document.querySelector('[data-testid=backtest-panel]')?.textContent ?? '';
    return raw;
  });
  const streak = /Perdas seguidas\s*(\d+)/.exec(info);
  expect(streak).toBeTruthy();
  const hasPause = await page.getByTestId('bt-pause').count();
  const lastLoss = await page.evaluate(() => {
    const items = [...document.querySelectorAll('[data-testid=backtest-trades] li')];
    // lista dos últimos trades: do mais recente para o mais antigo
    return items.slice(0, 2).every((li) => li.textContent?.includes('-1.00R'));
  });
  expect(!!hasPause).toBe(lastLoss);
});

test('modo lento: sem reprodução automática e tempo mínimo entre velas', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('rx-settings', JSON.stringify({ state: { slowMode: true, slowSeconds: 4 }, version: 3 })));
  await enterAsGuest(page);
  await chooseSymbol(page, 'SIM-FX', 'DEMO:SIMFX');
  await waitBars(page, 300);
  await page.click('[data-testid=replay-button]');
  await page.mouse.click(600, 450);
  await expect(page.getByTestId('replay-bar')).toBeVisible();
  const cursor = () => page.evaluate(() => (window as unknown as { __rxCharts: Map<string, { cursor: number | null }> }).__rxCharts.values().next().value!.cursor);
  const c0 = await cursor();

  // 1.º passo passa; o 2.º, logo a seguir, é recusado com um aviso
  await page.click('[data-testid=replay-forward]');
  await expect.poll(cursor).not.toBe(c0);
  const c1 = await cursor();
  await page.click('[data-testid=replay-forward]');
  await expect(page.getByText(/Modo disciplina: espera \d s/)).toBeVisible();
  expect(await cursor()).toBe(c1);

  // sem reprodução automática
  await page.getByTestId('replay-play').click();
  await expect(page.getByText(/reprodução automática está desligada/)).toBeVisible();
  expect(await cursor()).toBe(c1);

  // passado o tempo, avança
  await page.waitForTimeout(4200);
  await page.click('[data-testid=replay-forward]');
  await expect.poll(cursor).not.toBe(c1);
});

test('campos móveis: Alvo, Stop e RR arrastam-se; o selo do backtest e a barra da caixa também (com duplo clique a repor)', async ({ page }) => {
  await enterAsGuest(page);
  await chooseSymbol(page, 'SIM-FX', 'DEMO:SIMFX');
  await waitBars(page, 300);
  const canvas = (await page.locator('canvas').first().boundingBox())!;
  await page.click('[data-testid=fav-tool-long]');
  await page.mouse.click(canvas.x + 500, canvas.y + 420);
  await page.waitForTimeout(300);

  type Geo = { x0: number; x1: number; yt: number; ye: number; ys: number; pts: { time: number; price: number }[]; off: Record<string, { dx: number; dy: number }> | undefined };
  const geo = (): Promise<Geo> =>
    page.evaluate(() => {
      const c = [...(window as unknown as { __rxCharts: Map<string, { drawings: { points: { time: number; price: number }[]; data: { stop: number; target: number; labelOffsets?: Record<string, { dx: number; dy: number }> } }[]; timeToX(t: number): number; priceToY(p: number): number }> }).__rxCharts.values()][0];
      const d = c.drawings[c.drawings.length - 1];
      return { x0: c.timeToX(d.points[0].time), x1: c.timeToX(d.points[1].time), yt: c.priceToY(d.data.target), ye: c.priceToY(d.points[0].price), ys: c.priceToY(d.data.stop), pts: d.points, off: d.data.labelOffsets };
    });
  const g0 = await geo();
  expect(g0.off).toBeUndefined();

  // o campo "Alvo" fica por cima do alvo (longa), ao centro da caixa
  const cx = canvas.x + (g0.x0 + g0.x1) / 2;
  const cy = canvas.y + g0.yt - 4 - 11;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 40, cy + 30, { steps: 6 });
  await page.mouse.up();
  const g1 = await geo();
  expect(g1.off?.target?.dx).toBeCloseTo(40, 0);
  expect(g1.off?.target?.dy).toBeCloseTo(30, 0);
  // a caixa não se mexeu
  expect(g1.pts).toEqual(g0.pts);
  expect(g1.yt).toBeCloseTo(g0.yt, 3);
  // repor
  await page.getByTestId('box-rules').click();
  await page.getByTestId('box-reset-labels').click();
  expect((await geo()).off).toBeUndefined();
  await page.keyboard.press('Escape');

  // selo do backtest: arrasta pela pega, guarda a posição e repõe com duplo clique
  const grip = page.getByTestId('backtest-grip');
  await expect(grip).toBeVisible();
  const gb = (await grip.boundingBox())!;
  await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
  await page.mouse.down();
  await page.mouse.move(gb.x - 200, gb.y + 150, { steps: 6 });
  await page.mouse.up();
  const moved = await page.evaluate(() => JSON.parse(localStorage.getItem('rx-settings') || '{}').state?.backtestChipPos);
  expect(moved).toBeTruthy();
  const gb2 = (await grip.boundingBox())!;
  expect(gb.x - gb2.x).toBeGreaterThan(150);
  await page.getByTestId('backtest-chip').click();
  await expect(page.getByTestId('backtest-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Fechar', exact: true }).last().click();
  await grip.dblclick();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rx-settings') || '{}').state?.backtestChipPos)).toBeNull();

  // barra da caixa: arrasta pela pega e repõe
  await page.mouse.click(canvas.x + (g0.x0 + g0.x1) / 2, canvas.y + (g0.ye + g0.yt) / 2); // seleciona a caixa
  const fg = page.getByTestId('float-grip');
  await expect(fg).toBeVisible();
  const fb = (await fg.boundingBox())!;
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
  await page.mouse.down();
  await page.mouse.move(fb.x + 60, fb.y + 120, { steps: 6 });
  await page.mouse.up();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rx-settings') || '{}').state?.floatBarPos)).toBeTruthy();
  await page.getByTestId('float-grip').dblclick();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rx-settings') || '{}').state?.floatBarPos)).toBeNull();
});

test('breakeven: a tabela de alvos compara com e sem BE (acerto, saídas no BE e diferença)', async ({ page }) => {
  await enterAsGuest(page);
  await chooseSymbol(page, 'SIM-FX', 'DEMO:SIMFX');
  await waitBars(page, 300);
  await drawBoxes(page, 24);
  await page.getByTestId('backtest-chip').click();
  await page.getByTestId('bt-whatif-toggle').click();
  await expect(page.getByTestId('bt-be-table')).toHaveCount(0);
  await page.getByTestId('bt-be-at').selectOption('0.5');
  await expect(page.getByTestId('bt-be-table')).toBeVisible();
  for (const rr of ['1', '1.5', '2', '3', '5', '10', '20']) await expect(page.getByTestId(`bt-be-${rr}`)).toBeVisible();
  await page.getByTestId('bt-be-cost').uncheck();
  await expect(page.getByTestId('bt-be-table')).toBeVisible();
  await page.getByTestId('bt-be-at').selectOption('0');
  await expect(page.getByTestId('bt-be-table')).toHaveCount(0);
});
