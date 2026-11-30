import { test, expect, type WebSocketRoute } from '@playwright/test';
import { enterAsGuest, waitBars } from './helpers';

const SPAN = 8 * 365 * 86400; // 8 anos de velas de 15m (sem fins de semana)
const T_MIN = Math.floor(Date.now() / 1000) - SPAN;
let reqs = 0;
let oldReqs = 0;
function server(ws: WebSocketRoute) {
  ws.onMessage((raw) => {
    const msg = JSON.parse(String(raw));
    const reply = (o: Record<string, unknown>, delay = 0) => setTimeout(() => ws.send(JSON.stringify({ ...o, req_id: msg.req_id, echo_req: msg })), delay);
    if (msg.ping) return reply({ msg_type: 'ping', ping: 'pong' });
    if (msg.forget) return reply({ msg_type: 'forget', forget: 1 });
    if (msg.active_symbols) return reply({ msg_type: 'active_symbols', active_symbols: [{ underlying_symbol: 'R_75', underlying_symbol_name: 'Volatility 75 Index', market: 'synthetic_index', submarket: 'random_index', pip_size: 0.0001, exchange_is_open: 1, is_trading_suspended: 0 }] });
    if (msg.ticks_history && msg.style === 'ticks') return reply({ msg_type: 'history', history: { times: [Math.floor(Date.now() / 1000)], prices: ['400100.0000'] } });
    if (msg.ticks_history) {
      reqs++;
      if (msg.end !== 'latest' && ++oldReqs <= 2) return reply({ msg_type: 'candles', error: { code: 'InternalServerError', message: 'falha' } }, 100);
      const gran = msg.granularity as number;
      const end = msg.end === 'latest' ? Math.floor(Date.now() / 1000) : (msg.end as number);
      const last = Math.floor(end / gran) * gran;
      const want = msg.end === 'latest' ? Math.min(msg.count as number, 5000) : Math.min(msg.count as number, 5000);
      const candles: unknown[] = [];
      for (let t = last; candles.length < want && t >= T_MIN; t -= gran) {
        const wd = new Date(t * 1000).getUTCDay();
        if (wd === 6 || wd === 0) continue;
        const o = 400000 + 5000 * Math.sin(t / 50000);
        candles.unshift({ epoch: t, open: o.toFixed(4), high: (o + 50).toFixed(4), low: (o - 50).toFixed(4), close: (o + 10).toFixed(4) });
      }
      return reply({ msg_type: 'candles', candles, pip_size: 4 }, 900);
    }
    if (msg.ticks) return reply({ msg_type: 'tick', tick: { epoch: Math.floor(Date.now() / 1000), quote: 400100, symbol: msg.ticks, pip_size: 4 }, subscription: { id: 's' } });
    reply({ msg_type: 'error', error: { code: 'UnrecognisedRequest', message: 'x' } });
  });
}

test('passado antigo: carrega sozinho depois de falhas, sem mexer no gráfico', async ({ page }) => {
  test.setTimeout(120_000);
  await page.routeWebSocket(/binance/, (ws) => ws.close());
  await page.routeWebSocket(/derivws\.com|binaryws\.com/, (ws) => server(ws));
  await enterAsGuest(page);
  await waitBars(page, 100);
  const n = () => page.evaluate(() => [...(window as any).__rxCharts.values()][0].bars.length as number);
  const before = await n();
  // salta para o limite esquerdo e NÃO volta a mexer: as falhas têm de ser repetidas sozinhas
  await page.evaluate(() => { const c = [...(window as any).__rxCharts.values()][0]; c.chart.timeScale().setVisibleLogicalRange({ from: 0, to: 120 }); });
  await expect.poll(n, { timeout: 30_000 }).toBeGreaterThan(before + 1000);
});
