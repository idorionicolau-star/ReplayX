import {
  AreaSeries,
  BarSeries,
  BaselineSeries,
  CandlestickSeries,
  createChart,
  createSeriesMarkers,
  createTextWatermark,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  ColorType,
  LineType,
  PriceScaleMode,
  TickMarkType,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type ITextWatermarkPluginApi,
  type Logical,
  type MouseEventParams,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Bar, ChartType, SymbolInfo } from '@/core/types';
import { GradientCandles } from './gradientCandles';
import { swingPivots, type Pivot, type PivotSensitivity } from '@/core/priceSnap';
import { heikinAshi, lowerBound, mergeBars, upperBound } from '@/core/bars';
import { alignTime, parseTf, tfSeconds, tfShort } from '@/core/timeframes';
import { barEnd, dataFeed } from '@/core/feed/datafeed';
import { nowSec } from '@/core/feed/provider';
import { getIndicator, instanceLabel, type IndicatorDef, type IndicatorInstance, type ParamValue } from '@/core/indicators/registry';
import { pipSize } from '@/core/symbols';
import { OverlayPrimitive, PaneOverlayPrimitive, type ChartEvent, type OverlayHost, type TradingOverlay } from './overlay';
import { BandFill } from './fill';
import { SegmentLayer } from './layer';
import type { Viewport } from './drawings/tools';
import type { Drawing, PositionSizing } from './drawings/types';
import { usePick } from './pick';
import { fmtCountdown, resolveAppearance, type Appearance, type ResolvedAppearance } from './appearance';
import { withAlpha } from './drawings/geometry';
import { fmtDateTime, fmtPrice, fmtTick } from '@/lib/format';
import type { PlotOutput, ShapeOutput } from '@/core/strategy/types';
import type { PlotStyle } from '@/core/indicators/registry';
import { locale, tr } from '@/i18n';

export interface ChartTheme {
  dark: boolean;
  upColor: string;
  downColor: string;
  timezone: string;
  watermark: boolean;
  appearance: Appearance;
}

const SCALE_MODE = { normal: PriceScaleMode.Normal, log: PriceScaleMode.Logarithmic, percent: PriceScaleMode.Percentage, indexed: PriceScaleMode.IndexedTo100 } as const;
const CROSS_STYLE = [LineStyle.Solid, LineStyle.Dotted, LineStyle.Dashed, LineStyle.LargeDashed] as const;

export interface LegendValue {
  label: string;
  color: string;
  value: string;
}

export interface LegendIndicator {
  uid: string;
  label: string;
  values: LegendValue[];
  hidden: boolean;
  pane: number;
  error?: string;
}

export interface CrosshairInfo {
  bar: Bar | null;
  prevClose: number | null;
  indicators: LegendIndicator[];
}

export type ChartStatus = { state: 'idle' | 'loading' | 'ready' | 'error'; message?: string };

export interface ScriptIndicatorResult {
  title: string;
  overlay: boolean;
  plots: PlotOutput[];
  shapes: ShapeOutput[];
  hlines: { value: number; title: string; color: string }[];
  error?: string;
}

export interface ChartCallbacks {
  onStatus(s: ChartStatus): void;
  onLegend(info: CrosshairInfo): void;
  onPanes(layout: { top: number; height: number }[]): void;
  /** Os dados visíveis mudaram (para scripts/estratégias recalcularem). */
  onBars?(bars: readonly Bar[]): void;
  /** Cursor atual do replay (null = tempo real). */
  getCursor?(): number | null;
  /** O utilizador mexeu na escala de preços à mão: a escala automática desliga-se até voltar a ligá-la. */
  onManualScale?(): void;
  /** Como carregar o passado que os indicadores pedem: perguntar antes de passar de 5000 velas, carregar sempre, ou parar nas 5000. */
  getHistoryPolicy?(): 'ask' | 'always' | 'limit';
  /** Segundos em segundo plano antes de parar o tempo real. */
  getPauseAfterMs?(): number;
  /** Os indicadores querem mais histórico do que o limite sem perguntar (null = já respondido). */
  onHistoryAsk?(ask: HistoryAsk | null): void;
}

export interface HistoryAsk {
  /** Velas já carregadas e velas a mais que seriam pedidas. */
  loaded: number;
  extra: number;
  /** Estimativa dos dados a descarregar (MB). */
  mb: number;
}

/** A partir de quantas velas carregadas, o histórico automático dos indicadores pede confirmação. */
export const HISTORY_ASK_AT = 5000;
/** Tamanho típico de uma vela em JSON na Deriv (bytes), para estimar os dados. */
const BYTES_PER_BAR = 95;

interface IndicatorView {
  inst: IndicatorInstance;
  key: string;
  def: IndicatorDef | null;
  script?: ScriptIndicatorResult;
  series: { key: string; label: string; s: ISeriesApi<SeriesType>; color: string; style: PlotStyle; offset: number; sparse: boolean; visible?: boolean }[];
  fills: { fill: BandFill; a: string; b: string }[];
  /** Camada de linhas, etiquetas e cartão (indicadores que desenham por cima do gráfico). */
  layer?: SegmentLayer;
  /** Desenhos do utilizador dentro do painel deste indicador (só indicadores com painel próprio). */
  paneOverlay?: PaneOverlayPrimitive;
  lines: IPriceLine[];
  values: Record<string, number[]>;
  colors?: Record<string, (string | undefined)[]>;
  overlay: boolean;
  error?: string;
}

type AnySeries = ISeriesApi<SeriesType>;

const HISTORY_COUNT = 1500;
const MORE_COUNT = 1500;
/** Quando um indicador pede mais passado, o gráfico carrega sozinho até este total de velas. */
const AUTO_HISTORY_MAX = 20000;
/** E no máximo este número de cargas seguidas por símbolo e intervalo. */
const AUTO_HISTORY_ROUNDS = 15;

let chartSeq = 0;


/** Ecrã tátil como meio principal (telemóvel, tablet). */
/** Menor espaço entre barras (zoom máximo para fora). */
export const MIN_BAR_SPACING = 0.5;
/** Menor número de barras visíveis (zoom máximo para dentro). */
export const MIN_VISIBLE_BARS = 5;

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function coarsePointer(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
}

export class ChartController {
  readonly id: string;
  chart: IChartApi;
  main!: AnySeries;
  overlay: OverlayPrimitive;
  private overlayHost!: OverlayHost;
  private gradient: GradientCandles;
  private gradBars: { key: string; bars: readonly { open: number; close: number }[] } = { key: '', bars: [] };
  private markersApi: ISeriesMarkersPluginApi<Time> | null = null;
  private watermark: ITextWatermarkPluginApi<Time> | null = null;

  symbol: SymbolInfo | null = null;
  tf = '15m';
  chartType: ChartType = 'candles';
  theme: ChartTheme;

  /** Barras mostradas (já cortadas pelo replay). */
  bars: Bar[] = [];
  private times: number[] = [];
  /** Replay: todas as barras carregadas do timeframe (passado e futuro). */
  private replayBars: Bar[] = [];
  cursor: number | null = null;
  private startReached = false;
  private loadingMore = false;
  private gen = 0;
  private liveUnsub: (() => void) | null = null;
  private indicators = new Map<string, IndicatorView>();
  private indicatorOrder: string[] = [];
  private scriptResults = new Map<string, ScriptIndicatorResult>();
  private extraMarkers: { exec: SeriesMarker<Time>[]; strategy: SeriesMarker<Time>[] } = { exec: [], strategy: [] };
  private destroyed = false;
  private lastLegendIdx: number | null = null;
  private rafLegend = 0;
  private status: ChartStatus = { state: 'idle' };

  // estado do overlay (alimentado pelo componente)
  drawings: Drawing[] = [];
  selectedId: string | null = null;
  hoveredId: string | null = null;
  preview: Drawing | null = null;
  trading: TradingOverlay | null = null;
  /** Lote, risco e tipo de ordem das ferramentas de posição (definido pelo painel, que conhece o ativo e a conta). */
  positionSizing: ((d: Drawing) => PositionSizing | null) | null = null;
  alerts: { price: number; label: string }[] = [];
  hint: { x: number; y: number; text: string } | null = null;
  /** Onde acabou o último desenho (px no gráfico): a barra do desenho abre aí, junto ao rato. */
  floatAnchor: { id: string; x: number; y: number; kind: 'new' | 'click' } | null = null;
  /** Ponto onde o íman prendeu (círculo no ecrã). */
  snapMark: { x: number; y: number } | null = null;
  /** Pivôs a que o íman de preço pode prender (pontos discretos enquanto está ativo). */
  pivotDots: { time: number; price: number }[] | null = null;
  /** Cursor de pontaria no ecrã tátil (posiciona-se primeiro, toca-se nele para marcar o ponto). */
  aimMark: { x: number; y: number } | null = null;
  clearAim() {
    if (!this.aimMark) return;
    this.aimMark = null;
    this.chart.clearCrosshairPosition();
    this.redraw();
  }
  events: ChartEvent[] = [];
  replayPickX: number | null = null;
  /** Barra escolhida para começar o replay (modo de arrastar, no telemóvel) e posição livre do dedo. */
  pickTime: number | null = null;
  pickDragX: number | null = null;
  private resizeObs: ResizeObserver | null = null;
  private countdownTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    readonly container: HTMLElement,
    theme: ChartTheme,
    private readonly cb: ChartCallbacks,
  ) {
    this.id = `chart${++chartSeq}`;
    this.theme = theme;
    this.chart = createChart(container, this.chartOptions(theme));
    const host: OverlayHost = this.overlayHost = {
      viewport: () => this.viewport(),
      drawings: () => this.drawings,
      selectedId: () => this.selectedId,
      hoveredId: () => this.hoveredId,
      preview: () => this.preview,
      trading: () => this.trading,
      replayPick: () => {
        if (this.pickTime !== null) {
          const x = this.pickDragX ?? this.timeToX(this.pickTime);
          return x === null ? null : { x, label: fmtDateTime(this.pickTime, this.theme.timezone), handle: true };
        }
        return this.replayPickX === null ? null : { x: this.replayPickX };
      },
      alerts: () => this.alerts,
      dark: () => this.theme.dark,
      background: () => this.look.background,
      hint: () => this.hint,
      snapMark: () => this.snapMark,
      pivotDots: () => this.pivotDots,
      markPane: () => this.markPane,
      paneViewport: (uid) => this.paneViewport(uid),
      aimMark: () => this.aimMark,
      coarse: () => coarsePointer(),
      countdown: () => this.countdownLabel(),
      events: () => this.events,
    };
    this.overlay = new OverlayPrimitive(host);
    this.gradient = new GradientCandles(() => this.gradientBodies());
    this.overlay.fmtTime = (t) => fmtDateTime(t, this.theme.timezone);
    this.createMainSeries();
    this.chart.subscribeCrosshairMove(this.onCrosshair);
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(this.onRange);
    this.resizeObs = new ResizeObserver(() => this.emitPanes());
    this.resizeObs.observe(container);
    // arrastar o separador entre painéis também reposiciona as etiquetas
    container.addEventListener('pointermove', this.onPaneDrag);
    container.addEventListener('pointerup', this.onPaneDrag);
    // se a escala de preços ficou manual (arrastar o eixo ou o gráfico na vertical), a escala automática desliga-se
    container.addEventListener('pointerup', this.onManualCheck);
    container.addEventListener('pointercancel', this.onManualCheck);
    document.addEventListener('visibilitychange', this.onVisibility);
    // o contador da vela anda de segundo a segundo
    this.countdownTimer = setInterval(() => {
      if (this.theme.appearance.countdown && this.cursor === null && this.bars.length) this.overlay.update();
    }, 1000);
  }

  // ------------------------------------------------------------------ tema

  /** Cores e opções de aparência já resolvidas (automáticos → cores do tema). */
  get look(): ResolvedAppearance {
    const t = this.theme;
    return resolveAppearance(t.appearance, t.dark, t.upColor, t.downColor);
  }

  private chartOptions(t: ChartTheme) {
    const a = resolveAppearance(t.appearance, t.dark, t.upColor, t.downColor);
    const tz = t.timezone;
    const crossLabel = t.dark ? '#363a45' : '#131722';
    return {
      autoSize: true,
      layout: {
        background: a.background2 ? { type: ColorType.VerticalGradient as const, topColor: a.background, bottomColor: a.background2 } : { type: ColorType.Solid as const, color: a.background },
        textColor: a.textColor,
        fontSize: a.fontSize,
        fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
        attributionLogo: false,
        panes: { separatorColor: a.border, separatorHoverColor: 'rgba(41,98,255,0.3)', enableResize: true },
      },
      grid: {
        vertLines: { color: a.gridVert, visible: a.gridVertVisible },
        horzLines: { color: a.gridHorz, visible: a.gridHorzVisible },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: a.crosshair, labelBackgroundColor: crossLabel, style: CROSS_STYLE[a.crosshairStyle] },
        horzLine: { color: a.crosshair, labelBackgroundColor: crossLabel, style: CROSS_STYLE[a.crosshairStyle] },
      },
      rightPriceScale: { borderColor: a.border, mode: SCALE_MODE[a.scaleMode], scaleMargins: { top: 0.08, bottom: 0.08 } },
      timeScale: {
        borderColor: a.border,
        timeVisible: true,
        secondsVisible: this.secs,
        rightOffset: 12,
        barSpacing: 8,
        minBarSpacing: MIN_BAR_SPACING,
        shiftVisibleRangeOnNewBar: true,
        tickMarkFormatter: (time: Time, type: TickMarkType) => {
          const sec = time as number;
          switch (type) {
            case TickMarkType.Year:
              return fmtTick(sec, 'year', tz);
            case TickMarkType.Month:
              return fmtTick(sec, 'month', tz);
            case TickMarkType.DayOfMonth:
              return fmtTick(sec, 'day', tz);
            case TickMarkType.TimeWithSeconds:
              return fmtTick(sec, 'seconds', tz);
            default:
              return fmtTick(sec, 'time', tz);
          }
        },
      },
      localization: {
        locale: locale(),
        timeFormatter: (time: Time) => fmtDateTime(time as number, tz, this.secs),
      },
      kineticScroll: { mouse: false, touch: true },
      handleScale: { mouseWheel: true, pinch: false, axisPressedMouseMove: true },
    };
  }

  setTheme(t: ChartTheme) {
    const changed = JSON.stringify(t) !== JSON.stringify(this.theme);
    this.theme = t;
    if (!changed) return;
    this.chart.applyOptions(this.chartOptions(t));
    this.overlay.fmtTime = (tt) => fmtDateTime(tt, t.timezone, this.secs);
    this.applyMainStyle();
    this.updateWatermark();
    this.rebuildIndicators();
    this.redraw();
  }

  // ------------------------------------------------------------------ série principal

  private mainOptions() {
    const a = this.look;
    const up = a.bodyUp;
    const down = a.bodyDown;
    const precision = this.symbol?.precision ?? 2;
    const priceFormat = { type: 'price' as const, precision, minMove: Math.pow(10, -precision) };
    const common = { priceFormat, priceLineVisible: a.priceLine, lastValueVisible: a.lastValueLabel };
    const clear = 'rgba(0,0,0,0)';
    switch (this.chartType) {
      case 'hollow':
        return { ...common, upColor: clear, downColor: down, borderVisible: true, borderUpColor: a.borderUp, borderDownColor: a.borderDown, wickVisible: a.showWick, wickUpColor: a.wickUp, wickDownColor: a.wickDown };
      case 'bars':
        return { ...common, upColor: up, downColor: down, thinBars: false };
      case 'line':
        return { ...common, color: a.lineColor, lineWidth: a.lineWidth };
      case 'area':
        return { ...common, lineColor: a.lineColor, topColor: withAlpha(a.lineColor, 0.35), bottomColor: withAlpha(a.lineColor, 0.02), lineWidth: a.lineWidth };
      case 'baseline':
        return {
          baseValue: { type: 'price' as const, price: this.bars[0]?.close ?? 0 },
          topLineColor: up,
          topFillColor1: withAlpha(up, 0.28),
          topFillColor2: withAlpha(up, 0.05),
          bottomLineColor: down,
          bottomFillColor1: withAlpha(down, 0.05),
          bottomFillColor2: withAlpha(down, 0.28),
          ...common,
        };
      case 'columns':
        return { ...common };
      default:
        return {
          ...common,
          upColor: a.showBody && !this.gradientOn() ? up : clear,
          downColor: a.showBody && !this.gradientOn() ? down : clear,
          borderVisible: a.showBorder || !a.showBody,
          borderUpColor: a.borderUp,
          borderDownColor: a.borderDown,
          wickVisible: a.showWick,
          wickUpColor: a.wickUp,
          wickDownColor: a.wickDown,
        };
    }
  }

  private createMainSeries() {
    const opts = this.mainOptions() as never;
    switch (this.chartType) {
      case 'bars':
        this.main = this.chart.addSeries(BarSeries, opts) as AnySeries;
        break;
      case 'line':
        this.main = this.chart.addSeries(LineSeries, opts) as AnySeries;
        break;
      case 'area':
        this.main = this.chart.addSeries(AreaSeries, opts) as AnySeries;
        break;
      case 'baseline':
        this.main = this.chart.addSeries(BaselineSeries, opts) as AnySeries;
        break;
      case 'columns':
        this.main = this.chart.addSeries(HistogramSeries, opts) as AnySeries;
        break;
      default:
        this.main = this.chart.addSeries(CandlestickSeries, opts) as AnySeries;
    }
    this.main.attachPrimitive(this.overlay);
    this.main.attachPrimitive(this.gradient);
    this.syncGradient();
    this.markersApi = createSeriesMarkers(this.main, []);
  }

  private applyMainStyle() {
    this.main.applyOptions(this.mainOptions() as never);
    this.syncGradient();
  }

  /** Gradiente só nas velas normais e Heikin-Ashi. */
  private gradientOn(): boolean {
    return this.look.gradient && this.look.showBody && (this.chartType === 'candles' || this.chartType === 'heikin');
  }

  private syncGradient() {
    const a = this.look;
    this.gradient.setLook({ enabled: this.gradientOn(), up: a.bodyUp, up2: a.bodyUp2, down: a.bodyDown, down2: a.bodyDown2 });
  }

  /** Corpos (abertura/fecho) por posição, na mesma ordem das velas do gráfico (Heikin-Ashi calculado uma vez por dados). */
  private gradientBodies(): readonly { open: number; close: number }[] {
    if (this.chartType !== 'heikin') return this.bars;
    const last = this.bars[this.bars.length - 1];
    const key = `${this.bars.length}:${last?.time}:${last?.close}:${last?.high}:${last?.low}`;
    if (this.gradBars.key !== key) this.gradBars = { key, bars: heikinAshi(this.bars) };
    return this.gradBars.bars;
  }

  setChartType(type: ChartType) {
    if (type === this.chartType) return;
    this.chartType = type;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    this.main.detachPrimitive(this.overlay);
    this.main.detachPrimitive(this.gradient);
    this.markersApi?.detach();
    this.chart.removeSeries(this.main);
    this.createMainSeries();
    this.main.setData(this.toSeriesData(this.bars) as never);
    this.updateMarkers();
    if (range) this.chart.timeScale().setVisibleLogicalRange(range);
  }

  private toSeriesData(bars: readonly Bar[]): unknown[] {
    const t = (b: Bar) => b.time as UTCTimestamp;
    switch (this.chartType) {
      case 'heikin':
        return heikinAshi(bars).map((b) => ({ time: t(b), open: b.open, high: b.high, low: b.low, close: b.close }));
      case 'line':
      case 'area':
      case 'baseline':
        return bars.map((b) => ({ time: t(b), value: b.close }));
      case 'columns':
        return bars.map((b) => ({ time: t(b), value: b.close, color: b.close >= b.open ? this.look.bodyUp : this.look.bodyDown }));
      default:
        return bars.map((b) => ({ time: t(b), open: b.open, high: b.high, low: b.low, close: b.close }));
    }
  }

  // ------------------------------------------------------------------ coordenadas

  get tfSec(): number {
    return tfSeconds(this.tf);
  }

  /**
   * No replay: velas que ainda não apareceram mas já estão carregadas (depois do cursor). Servem só para posicionar o que
   * está à frente do cursor (desenhos, caixa de posição) onde ficará quando as velas aparecerem — sem isto, esses objetos
   * eram posicionados como se não houvesse fins de semana e saltavam centenas de velas ao cruzar um.
   */
  private ahead: number[] = [];

  /** Tempo da posição `i` da linha do tempo (as velas à vista e, a seguir, as já carregadas à frente do cursor). */
  private mapAt(i: number): number {
    const n = this.times.length;
    return i < n ? this.times[i] : this.ahead[i - n];
  }

  timeToLogical(t: number): number | null {
    const times = this.times;
    const n = times.length;
    if (!n) return null;
    const m = n + this.ahead.length;
    const sec = this.tfSec;
    const lastT = this.mapAt(m - 1);
    if (t <= times[0]) return (t - times[0]) / sec;
    if (t >= lastT) return m - 1 + (t - lastT) / sec;
    // última posição com tempo <= t
    let lo = 0;
    let hi = m - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.mapAt(mid) <= t) lo = mid;
      else hi = mid - 1;
    }
    const a = this.mapAt(lo);
    const span = this.mapAt(lo + 1) - a;
    return lo + Math.min(1, (t - a) / Math.min(span, sec));
  }

  logicalToTime(l: number): number | null {
    const times = this.times;
    const n = times.length;
    if (!n) return null;
    const m = n + this.ahead.length;
    const sec = this.tfSec;
    if (l <= 0) return Math.round(times[0] + l * sec);
    if (l >= m - 1) return Math.round(this.mapAt(m - 1) + (l - (m - 1)) * sec);
    const i = Math.floor(l);
    const f = l - i;
    return Math.round(this.mapAt(i) + f * Math.min(this.mapAt(i + 1) - this.mapAt(i), sec));
  }

  /** O lightweight-charts só converte índices inteiros: interpolamos as posições entre barras. */
  logicalToX(l: number): number | null {
    const ts = this.chart.timeScale();
    const i = Math.floor(l);
    const x0 = ts.logicalToCoordinate(i as Logical);
    if (x0 === null) return null;
    const f = l - i;
    if (f < 1e-9) return x0;
    const x1 = ts.logicalToCoordinate((i + 1) as Logical);
    return x1 === null ? x0 : x0 + (x1 - x0) * f;
  }

  timeToX(t: number): number | null {
    const l = this.timeToLogical(t);
    if (l === null) return null;
    return this.logicalToX(l);
  }

  xToLogical(x: number): number | null {
    const l = this.chart.timeScale().coordinateToLogical(x);
    return l === null ? null : (l as number);
  }

  priceToY(p: number): number | null {
    return this.main.priceToCoordinate(p);
  }

  yToPrice(y: number): number | null {
    const p = this.main.coordinateToPrice(y);
    return p === null ? null : (p as number);
  }

  fmtPrice = (p: number) => fmtPrice(p, this.symbol?.precision ?? 2);

  private vpCache: Viewport | null = null;
  private paneVpCache = new Map<string, Viewport>();

  /** Viewport de um painel: o principal (`series` null) ou o de um indicador, com a escala de preço dessa série. */
  private makeViewport(series: AnySeries | null, size: { width: number; height: number }): Viewport {
    const toY = (p: number) => (series ? series.priceToCoordinate(p) : this.priceToY(p));
    const toPrice = (y: number) => {
      if (!series) return this.yToPrice(y);
      const p = series.coordinateToPrice(y);
      return p === null ? null : (p as number);
    };
    return {
      width: size.width,
      height: size.height,
      timeToX: (t) => this.timeToX(t),
      priceToY: toY,
      fromXY: (x, y) => {
        const l = this.xToLogical(x);
        const price = toPrice(y);
        if (l === null || price === null) return null;
        const time = this.logicalToTime(l);
        return time === null ? null : { time, price };
      },
      fmtPrice: (p) => (series ? (Math.abs(p) >= 1000 ? p.toFixed(0) : p.toFixed(2)) : this.fmtPrice(p)),
      barsBetween: (a, b) => (this.timeToLogical(b) ?? 0) - (this.timeToLogical(a) ?? 0),
      tfSec: this.tfSec,
      bars: this.bars,
      dark: this.theme.dark,
      cursor: this.cursor,
      sizing: (d) => this.positionSizing?.(d) ?? null,
    };
  }

  /** Viewport do painel principal (o que desenha o overlay). */
  viewport(): Viewport | null {
    if (!this.times.length) return null;
    const size = this.paneSize();
    if (!this.vpCache) this.vpCache = this.makeViewport(null, size);
    return Object.assign(this.vpCache, { width: size.width, height: size.height, bars: this.bars, tfSec: this.tfSec, dark: this.theme.dark, cursor: this.cursor });
  }

  /** Viewport do painel do indicador `uid`. */
  paneViewport(uid: string): Viewport | null {
    const ctx = this.indicatorPane(uid);
    if (!ctx || !this.times.length) return null;
    const size = this.sizeOfPane(ctx.index);
    let vp = this.paneVpCache.get(uid);
    if (!vp || (vp as { __s?: unknown }).__s !== ctx.series) {
      vp = this.makeViewport(ctx.series, size);
      (vp as { __s?: unknown }).__s = ctx.series;
      this.paneVpCache.set(uid, vp);
    }
    return Object.assign(vp, { width: size.width, height: size.height, bars: this.bars, tfSec: this.tfSec, dark: this.theme.dark, cursor: this.cursor });
  }

  // ---- painel ativo da interação (desenhar dentro de um indicador) ----

  /** Painel de indicador onde o rato/dedo está agora (null = o principal). Só a interação o define. */
  paneCtx: { uid: string; index: number } | null = null;
  /** Painel onde estão o anel do íman, os pontos dos pivôs e a mira. */
  markPane: string | null = null;

  /** Painéis de indicadores (com escala própria) onde se pode desenhar. */
  private indicatorPane(uid: string): { uid: string; index: number; series: AnySeries } | null {
    const v = this.indicators.get(uid);
    const s = v && !v.overlay ? v.series[0]?.s : undefined;
    if (!v || !s) return null;
    try {
      return { uid, index: s.getPane().paneIndex(), series: s };
    } catch {
      return null;
    }
  }

  private sizeOfPane(index: number): { width: number; height: number } {
    try {
      const s = this.chart.paneSize(index);
      return { width: s.width, height: s.height };
    } catch {
      return { width: this.chart.timeScale().width(), height: 0 };
    }
  }

  /** Escolhe o painel pelo ponto do ecrã. Devolve true se mudou de painel. */
  setPaneAt(clientX: number, clientY: number): boolean {
    let found: { uid: string; index: number } | null = null;
    const panes = this.chart.panes();
    for (let i = 1; i < panes.length; i++) {
      const r = panes[i].getHTMLElement()?.getBoundingClientRect();
      if (!r || clientY < r.top || clientY > r.bottom) continue;
      for (const uid of this.indicatorOrder) {
        const ip = this.indicatorPane(uid);
        if (ip && ip.index === i) {
          found = { uid, index: i };
          break;
        }
      }
      break;
    }
    const changed = (found?.uid ?? null) !== (this.paneCtx?.uid ?? null);
    this.paneCtx = found;
    return changed;
  }

  /** Como `priceToY`, no painel ativo da interação. */
  ctxPriceToY(p: number): number | null {
    const c = this.paneCtx && this.indicatorPane(this.paneCtx.uid);
    return c ? c.series.priceToCoordinate(p) : this.priceToY(p);
  }

  ctxYToPrice(y: number): number | null {
    const c = this.paneCtx && this.indicatorPane(this.paneCtx.uid);
    if (!c) return this.yToPrice(y);
    const p = c.series.coordinateToPrice(y);
    return p === null ? null : (p as number);
  }

  ctxPaneSize(): { width: number; height: number } {
    return this.paneCtx ? this.sizeOfPane(this.paneCtx.index) : this.paneSize();
  }

  ctxPaneElement(): HTMLElement | null {
    return this.paneCtx ? (this.chart.panes()[this.paneCtx.index]?.getHTMLElement() ?? null) : this.paneElement();
  }

  ctxViewport(): Viewport | null {
    return this.paneCtx ? this.paneViewport(this.paneCtx.uid) : this.viewport();
  }

  /** Distância do topo do painel ativo ao topo do gráfico (para posicionar a barra do desenho). */
  ctxPaneOffsetTop(): number {
    const el = this.ctxPaneElement();
    const base = this.container.getBoundingClientRect().top;
    return el ? el.getBoundingClientRect().top - base : 0;
  }

  /** Valores do indicador do painel ativo, por vela (para o íman prender às linhas do indicador). */
  ctxPaneSeries(): { time: number; value: number }[][] | null {
    const v = this.paneCtx && this.indicators.get(this.paneCtx.uid);
    if (!v) return null;
    return v.series
      .filter((s) => s.visible !== false)
      .map((s) => {
        const arr = v.values[s.key] ?? [];
        const out: { time: number; value: number }[] = [];
        for (let i = 0; i < this.bars.length; i++) {
          const src = i - s.offset;
          const val = src >= 0 && src < arr.length ? arr[src] : NaN;
          if (Number.isFinite(val)) out.push({ time: this.bars[i].time, value: val });
        }
        return out;
      });
  }

  /** Etiqueta "mm:ss" até fechar a vela atual (só em tempo real; no replay o tempo está parado). */
  private countdownLabel(): { y: number; text: string; color: string } | null {
    const a = this.theme.appearance;
    if (!a.countdown || !a.lastValueLabel || this.cursor !== null || !this.bars.length) return null;
    const last = this.bars[this.bars.length - 1];
    const left = barEnd(last.time, this.tf) - Date.now() / 1000;
    // vela já devia ter fechado (mercado fechado ou sem dados novos)
    if (left <= 0 || left > tfSeconds(this.tf) * 1.01 + 86400 * 4) return null;
    const y = this.main.priceToCoordinate(last.close);
    if (y === null) return null;
    const look = this.look;
    return { y: y + a.fontSize + 9, text: fmtCountdown(left), color: last.close >= last.open ? look.bodyUp : look.bodyDown };
  }

  setEvents(list: ChartEvent[]) {
    this.events = list;
    this.redraw();
  }

  setDrawings(list: Drawing[], selectedId: string | null) {
    this.drawings = list;
    this.selectedId = selectedId;
    this.redraw();
  }

  setTrading(t: TradingOverlay | null) {
    this.trading = t ? { ...t, dragging: this.trading?.dragging ?? null } : null;
    this.redraw();
  }

  setAlerts(a: { price: number; label: string }[]) {
    this.alerts = a;
    this.redraw();
  }

  setCursorStyle(c: string) {
    this.container.style.cursor = c;
  }

  paneSize(): { width: number; height: number } {
    try {
      const s = this.chart.paneSize(0);
      return { width: s.width, height: s.height };
    } catch {
      return { width: this.chart.timeScale().width(), height: this.container.clientHeight };
    }
  }

  /** Elemento HTML do painel principal (para converter coordenadas do rato). */
  paneElement(): HTMLElement | null {
    return this.chart.panes()[0]?.getHTMLElement() ?? null;
  }

  redraw() {
    this.overlay.update();
    for (const v of this.indicators.values()) v.paneOverlay?.update();
  }

  // ------------------------------------------------------------------ carregar dados

  private setStatus(s: ChartStatus) {
    this.status = s;
    this.cb.onStatus(s);
  }

  /** Último carregamento (para quem precisa de esperar pelos dados, ex.: botões 1D/5D…). */
  lastLoad: Promise<void> = Promise.resolve();

  /** Muda de símbolo/timeframe (em replay mantém o cursor). */
  load(symbol: SymbolInfo, tf: string, cursor: number | null): Promise<void> {
    const p = this.loadInner(symbol, tf, cursor);
    this.lastLoad = p.catch(() => undefined);
    return p;
  }

  /** Em intervalos de segundos o eixo e a etiqueta da mira mostram os segundos. */
  private secs = false;
  private setSecondsAxis(on: boolean) {
    if (on === this.secs) return;
    this.secs = on;
    const tz = this.theme.timezone;
    this.chart.applyOptions({ timeScale: { secondsVisible: on }, localization: { timeFormatter: (time: Time) => fmtDateTime(time as number, tz, on) } });
    this.overlay.fmtTime = (tt) => fmtDateTime(tt, tz, on);
  }

  private async loadInner(symbol: SymbolInfo, tf: string, cursor: number | null) {
    const same = this.symbol?.id === symbol.id && this.tf === tf && this.cursor === cursor && this.bars.length > 0;
    if (same) return;
    // outro símbolo/intervalo: o aviso do histórico deixa de valer
    if (this.historyAsked) {
      this.historyAsked = null;
      this.cb.onHistoryAsk?.(null);
    }
    const symbolChanged = this.symbol?.id !== symbol.id;
    this.symbol = symbol;
    this.tf = tf;
    this.setSecondsAxis(parseTf(tf).unit === 's');
    this.vpCache = null;
    this.applyMainStyle();
    this.updateWatermark();
    if (cursor === null) await this.loadLive(symbolChanged);
    else {
      const gen = ++this.gen;
      this.replayBars = [];
      this.stopLive();
      try {
        await this.prepareReplay(cursor);
      } catch {
        return;
      }
      if (gen !== this.gen || this.destroyed) return;
      // o replay pode ter avançado entretanto
      const latest = this.cb.getCursor?.() ?? cursor;
      if (latest !== cursor && latest !== null) {
        try {
          await this.prepareReplay(latest);
        } catch {
          return;
        }
        if (gen !== this.gen || this.destroyed) return;
      }
      this.applyReplay(latest ?? cursor, true);
      if (symbolChanged) this.chart.priceScale('right').applyOptions({ autoScale: true });
    }
  }

  private async loadLive(_symbolChanged: boolean) {
    const gen = ++this.gen;
    const sym = this.symbol!;
    const tf = this.tf;
    this.stopLive();
    this.cursor = null;
    this.ahead = [];
    this.replayBars = [];
    this.setStatus({ state: 'loading' });
    try {
      const res = await dataFeed().history(sym, tf, nowSec() + tfSeconds(tf), dataFeed().historyCount(sym, tf, HISTORY_COUNT));
      if (gen !== this.gen || this.destroyed) return;
      this.startReached = res.startReached;
      this.setBars(res.bars, true);
      this.chart.priceScale('right').applyOptions({ autoScale: true });
      this.chart.timeScale().scrollToRealTime();
      this.setStatus(res.bars.length ? { state: 'ready' } : { state: 'error', message: tr('Sem dados para este símbolo/timeframe.') });
      this.liveUnsub = dataFeed().subscribe(sym, tf, (bar) => this.onLiveBar(bar, gen));
      this.livePaused = false;
    } catch (e) {
      if (gen !== this.gen) return;
      this.setStatus({ state: 'error', message: (e as Error).message || tr('Falha ao carregar dados') });
    }
  }

  private stopLive() {
    this.liveUnsub?.();
    this.liveUnsub = null;
  }

  // ---- segundo plano: o tempo real pára e, ao voltar, só se pedem as velas que faltam ----

  /** O tempo real está parado porque a app ficou em segundo plano. */
  livePaused = false;
  /** Tempo em segundo plano antes de parar o tempo real; sem valor, vale o da aplicação (30 s, ou 10 s com a poupança de dados). */
  pauseAfterMs: number | undefined = undefined;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;

  private hiddenAt = 0;

  private onVisibility = () => {
    const after = this.pauseAfterMs ?? this.cb.getPauseAfterMs?.() ?? 30_000;
    if (document.visibilityState === 'hidden') {
      this.hiddenAt = Date.now();
      if (this.pauseTimer || this.livePaused) return;
      this.pauseTimer = setTimeout(() => {
        this.pauseTimer = null;
        void this.pauseLive();
      }, after);
    } else {
      if (this.pauseTimer) clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
      const away = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
      this.hiddenAt = 0;
      if (this.livePaused) void this.resumeLive();
      // o telemóvel congela os temporizadores em standby: a pausa nunca chegou a acontecer, mas o tempo real
      // pode ter morrido e faltam as velas desse tempo; refaz como se tivesse havido pausa
      else if (away >= after && this.liveUnsub && this.cursor === null) {
        this.stopLive();
        void this.resumeLive();
      }
    }
  };

  private pauseLive() {
    if (this.destroyed || this.cursor !== null || !this.liveUnsub) return;
    this.livePaused = true;
    this.stopLive();
  }

  private async resumeLive() {
    this.livePaused = false;
    if (this.destroyed || this.cursor !== null || !this.symbol || this.liveUnsub) return;
    const gen = this.gen;
    const sym = this.symbol;
    const tf = this.tf;
    const last = this.bars[this.bars.length - 1];
    try {
      // só as velas que ficaram em falta desde a última (o resto já está em memória)
      if (last) {
        const missed = await dataFeed().range(sym, tf, last.time, nowSec() + tfSeconds(tf));
        if (gen === this.gen && !this.destroyed) for (const b of missed) this.onLiveBar(b, gen);
      }
    } catch {
      /* sem rede: retoma o tempo real na mesma */
    }
    if (gen !== this.gen || this.destroyed || this.cursor !== null || this.liveUnsub) return;
    this.liveUnsub = dataFeed().subscribe(sym, tf, (bar) => this.onLiveBar(bar, gen));
  }

  /** Volta ao modo em tempo real. */
  async exitReplay() {
    this.cursor = null;
    this.ahead = [];
    this.replayBars = [];
    if (this.symbol) await this.loadLive(false);
  }

  reload() {
    if (!this.symbol) return;
    const sym = this.symbol;
    this.bars = [];
    const c = this.cursor;
    this.cursor = null;
    void this.load(sym, this.tf, c);
  }

  private onLiveBar(bar: Bar, gen: number) {
    if (gen !== this.gen || this.cursor !== null) return;
    const n = this.bars.length;
    if (!n) return;
    const last = this.bars[n - 1];
    if (bar.time < last.time) return;
    if (bar.time === last.time) this.bars[n - 1] = bar;
    else this.bars.push(bar);
    this.times = this.bars.map((b) => b.time);
    const data = this.chartType === 'heikin' ? this.toSeriesData(this.bars.slice(-2)) : this.toSeriesData([bar]);
    this.main.update(data[data.length - 1] as never);
    this.scheduleIndicators(false);
    this.redraw();
    if (this.lastLegendIdx === null) this.emitLegend(null);
  }

  private setBars(bars: Bar[], reset: boolean) {
    this.bars = bars;
    this.times = bars.map((b) => b.time);
    this.main.setData(this.toSeriesData(bars) as never);
    if (this.chartType === 'baseline') this.applyMainStyle();
    if (reset) this.lastLegendIdx = null;
    this.updateIndicators(true);
    this.updateMarkers();
    this.cb.onBars?.(this.bars);
    this.emitLegend(null);
    this.redraw();
  }

  /** Mantém a escala de preços ajustada aos dados visíveis (sem mexer na posição no tempo). */
  autoFit = true;

  isAutoScale(): boolean {
    return this.chart.priceScale('right').options().autoScale;
  }

  setAutoFit(on: boolean) {
    this.autoFit = on;
    if (on) this.autoScale();
  }

  /** Depois de um gesto: se a escala de preços deixou de ser automática, foi o utilizador. A escolha dele fica até repor. */
  private onManualCheck = () => {
    requestAnimationFrame(() => {
      if (this.destroyed || !this.autoFit) return;
      try {
        if (this.isAutoScale()) return;
      } catch {
        return;
      }
      this.autoFit = false;
      this.cb.onManualScale?.();
    });
  };

  /** Ajustar à tela: escala de preços aos dados que estão à vista; se não houver dados à vista, volta ao fim dos dados. */
  fitView() {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!r || !this.bars.length || r.to < 0 || r.from > this.bars.length - 1) this.resetView();
    else this.autoScale();
  }

  /** O gráfico mostra algo útil? (escala manual ou vista sem dados → mostra o botão de ajustar) */
  needsFit(): boolean {
    if (!this.bars.length) return false;
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!r || r.to < 0 || r.from > this.bars.length - 1) return true;
    return !this.isAutoScale();
  }

  private rangeRaf = 0;

  /** Indicadores que dependem do que se vê (perfil de volume do intervalo visível) recalculam quando o gráfico mexe. */
  private scheduleRangeIndicators() {
    if (this.rangeRaf) return;
    for (const v of this.indicators.values()) {
      if (v.def?.usesRange && !v.inst.hidden) {
        this.rangeRaf = requestAnimationFrame(() => {
          this.rangeRaf = 0;
          this.refreshRangeIndicators();
        });
        return;
      }
    }
  }

  private refreshRangeIndicators() {
    const bars = this.bars;
    if (!bars.length || this.destroyed) return;
    const ctx = this.indicatorCtx();
    for (const view of this.indicators.values()) {
      if (!view.def?.usesRange) continue;
      try {
        const r = view.def.compute(bars, { ...Object.fromEntries(view.def.inputs.map((i) => [i.key, i.default])), ...view.inst.params } as Record<string, ParamValue>, ctx);
        view.layer?.set(view.inst.hidden ? null : (r.draw ?? null));
        view.error = undefined;
      } catch (e) {
        view.error = (e as Error).message;
      }
    }
  }

  private indicatorCtx() {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    return { historyDone: this.historyDone(), pip: this.symbol ? pipSize(this.symbol) : undefined, range: r ? { from: r.from, to: r.to } : undefined };
  }

  private onRange = (range: { from: number; to: number } | null) => {
    this.scheduleRangeIndicators();
    if (range && this.autoFit && !this.isAutoScale()) this.chart.priceScale('right').applyOptions({ autoScale: true });
    if (!range || this.loadingMore || this.startReached || !this.symbol || !this.bars.length) return;
    if (range.from > 30) return;
    void this.loadMore();
  };

  private moreFails = 0;
  private moreTimer: ReturnType<typeof setTimeout> | null = null;

  /** Depois de carregar (ou falhar), se a vista ainda está colada à esquerda, pede mais: sem isto parava até mexer no gráfico. */
  private recheckEdge(delay: number) {
    if (this.moreTimer) clearTimeout(this.moreTimer);
    this.moreTimer = setTimeout(() => {
      this.moreTimer = null;
      if (this.destroyed) return;
      this.onRange(this.chart.timeScale().getVisibleLogicalRange());
    }, delay);
  }

  private async loadMore() {
    const sym = this.symbol!;
    const tf = this.tf;
    const gen = this.gen;
    this.loadingMore = true;
    try {
      const first = (this.cursor !== null ? this.replayBars[0] : this.bars[0])?.time;
      if (first === undefined) return;
      const res = await dataFeed().history(sym, tf, first, dataFeed().historyCount(sym, tf, MORE_COUNT));
      if (gen !== this.gen || this.destroyed || this.symbol?.id !== sym.id || this.tf !== tf) return;
      this.startReached = res.startReached || res.bars.length === 0;
      const older = res.bars.filter((b) => b.time < first);
      if (!older.length) {
        // nada de novo: duas tentativas seguidas assim e damos o início por atingido (evita pedir para sempre)
        if (++this.moreFails >= 3) this.startReached = true;
        return;
      }
      this.moreFails = 0;
      const ts = this.chart.timeScale();
      const range = ts.getVisibleLogicalRange();
      if (this.cursor !== null) {
        this.replayBars = mergeBars(older, this.replayBars);
        this.applyReplay(this.cursor, true, false);
      } else this.setBars(mergeBars(older, this.bars), false);
      if (range) ts.setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length });
    } catch {
      // falha de rede: tenta outra vez sozinho (1,5 s, 3 s, 6 s…) em vez de ficar parado
      this.moreFails = Math.min(this.moreFails + 1, 6);
      this.loadingMore = false;
      this.recheckEdge(750 * 2 ** this.moreFails);
      return;
    } finally {
      this.loadingMore = false;
    }
    this.recheckEdge(this.moreFails ? 750 * 2 ** this.moreFails : 0);
  }

  // ------------------------------------------------------------------ replay

  /** Garante os dados (passado, futuro próximo e barra parcial) para o cursor. */
  async prepareReplay(cursor: number): Promise<void> {
    const sym = this.symbol;
    if (!sym) return;
    const feed = dataFeed();
    const tf = this.tf;
    const sec = tfSeconds(tf);
    this.stopLive();
    const bars = this.replayBars;
    const first = bars[0]?.time;
    const lastEnd = bars.length ? barEnd(bars[bars.length - 1].time, tf) : undefined;
    // cursor fora do bloco carregado: recomeça a cache local
    const outside = first === undefined || cursor < first || lastEnd === undefined || cursor > lastEnd + sec * 50;
    if (outside) {
      this.replayBars = [];
      this.startReached = false;
    }
    const tasks: Promise<unknown>[] = [];
    const before = lowerBound(this.replayBars, cursor);
    if (outside || (before < 300 && !this.startReached)) {
      if (outside && this.status.state !== 'loading') this.setStatus({ state: 'loading' });
      tasks.push(
        feed.history(sym, tf, cursor, feed.historyCount(sym, tf, HISTORY_COUNT)).then((r) => {
          if (this.symbol?.id !== sym.id || this.tf !== tf) return;
          this.startReached = r.startReached;
          this.replayBars = mergeBars(r.bars, this.replayBars);
        }),
      );
    }
    // futuro próximo (para os passos seguintes)
    const loadedTo = this.replayBars.length ? barEnd(this.replayBars[this.replayBars.length - 1].time, tf) : 0;
    const now = nowSec();
    if (loadedTo < Math.min(cursor + sec * 60, now)) {
      tasks.push(
        feed.range(sym, tf, Math.max(cursor, loadedTo || cursor), Math.min(cursor + sec * 400, now + sec)).then((more) => {
          if (this.symbol?.id !== sym.id || this.tf !== tf) return;
          this.replayBars = mergeBars(this.replayBars, more);
        }),
      );
    }
    try {
      await Promise.all(tasks);
      const open = this.partialOpen(cursor);
      if (open !== null && open < cursor) await feed.preparePartial(sym, tf, open, cursor);
    } catch (e) {
      this.setStatus({ state: 'error', message: (e as Error).message });
      throw e;
    }
  }

  private partialOpen(cursor: number): number | null {
    const bars = this.replayBars;
    const tf = this.tf;
    // primeira barra que ainda não terminou no cursor
    let lo = 0;
    let hi = bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (barEnd(bars[mid].time, tf) <= cursor) lo = mid + 1;
      else hi = mid;
    }
    if (lo < bars.length) return bars[lo].time < cursor ? bars[lo].time : null;
    const open = alignTime(cursor, tf);
    return open < cursor ? open : null;
  }

  /** Mostra o gráfico tal como estava no instante `cursor`. Síncrono. */
  applyReplay(cursor: number, reset = false, keepView = true) {
    if (!this.symbol) return;
    const prevCursor = this.cursor;
    this.cursor = cursor;
    const tf = this.tf;
    const bars = this.replayBars;
    let k = 0;
    let hi = bars.length;
    while (k < hi) {
      const mid = (k + hi) >>> 1;
      if (barEnd(bars[mid].time, tf) <= cursor) k = mid + 1;
      else hi = mid;
    }
    const visible = bars.slice(0, k);
    const open = this.partialOpen(cursor);
    if (open !== null) {
      const p = dataFeed().peekPartial(this.symbol, tf, open, cursor);
      if (p) visible.push(p);
    }
    // velas já carregadas à frente do cursor (a parcial, com o mesmo tempo da última à vista, não conta)
    const lastVisible = visible.length ? visible[visible.length - 1].time : -Infinity;
    this.ahead = bars.slice(k).filter((b) => b.time > lastVisible).map((b) => b.time);
    const old = this.bars;
    const sameStart = old.length && visible.length && old[0].time === visible[0].time;
    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!reset && sameStart && visible.length === old.length + 1 && old.length && visible[old.length - 1].time === old[old.length - 1].time) {
      // avançou uma barra: atualiza a anterior (que pode ter deixado de ser parcial) e acrescenta
      this.bars = visible;
      this.times = visible.map((b) => b.time);
      const data = this.toSeriesData(this.chartType === 'heikin' ? visible : visible.slice(-2));
      this.main.update(data[data.length - 2] as never, true);
      this.main.update(data[data.length - 1] as never);
      this.updateIndicators(false);
    } else if (!reset && sameStart && visible.length === old.length && old.length && visible[visible.length - 1].time === old[old.length - 1].time) {
      this.bars = visible;
      this.times = visible.map((b) => b.time);
      const data = this.toSeriesData(this.chartType === 'heikin' ? visible : visible.slice(-1));
      this.main.update(data[data.length - 1] as never);
      this.updateIndicators(false);
    } else {
      this.bars = visible;
      this.times = visible.map((b) => b.time);
      this.main.setData(this.toSeriesData(visible) as never);
      this.updateIndicators(true);
      if (reset || prevCursor === null) {
        if (!keepView || !range || prevCursor === null) {
          ts.scrollToRealTime();
          // ao entrar no replay a câmara não salta: aproxima-se suavemente do ponto de partida
          if (prevCursor === null && visible.length > 20 && !prefersReducedMotion()) {
            const width = Math.min(400, Math.max(40, range ? range.to - range.from : 150));
            const to = visible.length - 1 + 12;
            this.glide({ from: to - width * 1.9, to: to + width * 0.25 }, { from: to - width, to }, 900);
          }
        } else ts.setVisibleLogicalRange(range);
      }
    }
    this.vpCache = null;
    this.updateMarkers();
    this.cb.onBars?.(this.bars);
    if (this.status.state !== 'ready' && visible.length) this.setStatus({ state: 'ready' });
    else if (!visible.length) this.setStatus({ state: 'error', message: tr('Sem dados antes desta data. Escolha outro ponto de partida.') });
    this.emitLegend(null);
    this.redraw();
  }

  // ------------------------------------------------------------------ indicadores

  setScriptResult(uid: string, r: ScriptIndicatorResult | null) {
    if (r) this.scriptResults.set(uid, r);
    else this.scriptResults.delete(uid);
    this.syncIndicatorViews();
  }

  private wantedList: IndicatorInstance[] = [];

  setIndicators(list: IndicatorInstance[]) {
    this.wantedList = list;
    this.syncIndicatorViews();
  }

  private syncIndicatorViews() {
    const list = this.wantedList;
    const keys = new Set(list.map((i) => i.uid));
    for (const [uid, view] of this.indicators) {
      const inst = list.find((i) => i.uid === uid);
      const key = inst ? JSON.stringify(inst) + (this.scriptResults.get(uid) ? JSON.stringify(this.scriptResults.get(uid)!.plots.map((p) => [p.title, p.color, p.style, p.overlay])) : '') : '';
      if (!keys.has(uid) || key !== view.key) {
        this.removeView(view);
        this.indicators.delete(uid);
      } else if (view.script) {
        // mesma estrutura: só os valores mudaram
        const r = this.scriptResults.get(uid);
        if (r) {
          view.script = r;
          view.error = r.error;
        }
      }
    }
    for (const inst of list) {
      if (!this.indicators.has(inst.uid)) this.indicators.set(inst.uid, this.createView(inst));
    }
    this.indicatorOrder = list.map((i) => i.uid);
    this.layoutPanes();
    this.updateIndicators(true);
    this.updateMarkers();
    this.emitLegend(this.lastLegendIdx);
  }

  private rebuildIndicators() {
    for (const v of this.indicators.values()) this.removeView(v);
    this.indicators.clear();
    this.syncIndicatorViews();
  }

  private removeView(v: IndicatorView) {
    for (const f of v.fills) {
      try {
        v.series.find((s) => s.key === f.a)?.s.detachPrimitive(f.fill);
      } catch {
        /* nada */
      }
    }
    if (v.layer) {
      try {
        this.main.detachPrimitive(v.layer);
      } catch {
        /* nada */
      }
      v.layer = undefined;
    }
    for (const s of v.series) {
      try {
        this.chart.removeSeries(s.s);
      } catch {
        /* já removida */
      }
    }
    v.series = [];
  }

  private nextPaneIndex(): number {
    return this.chart.panes().length;
  }

  private createView(inst: IndicatorInstance): IndicatorView {
    const script = inst.type.startsWith('script:') ? this.scriptResults.get(inst.uid) : undefined;
    const def = script ? null : getIndicator(inst.type) ?? null;
    const view: IndicatorView = {
      inst,
      key: JSON.stringify(inst) + (script ? JSON.stringify(script.plots.map((p) => [p.title, p.color, p.style, p.overlay])) : ''),
      def,
      script,
      series: [],
      fills: [],
      lines: [],
      values: {},
      overlay: script ? script.overlay : def?.overlay ?? true,
      error: script?.error,
    };
    if (!def && !script) return view;
    const pane = view.overlay ? 0 : this.nextPaneIndex();
    const priceScaleId = def?.overlayScale === 'volume' ? 'volume' : view.overlay ? 'right' : 'right';
    const precision = def?.overlay || script?.overlay ? this.symbol?.precision ?? 2 : 2;
    const outputs = def
      ? def.outputs.map((o) => ({ key: o.key, label: o.label, style: o.style, color: inst.styles[o.key]?.color ?? o.color, width: inst.styles[o.key]?.width ?? o.width ?? 1, visible: inst.styles[o.key]?.visible ?? !o.hiddenByDefault, offset: o.offset?.(inst.params) ?? 0, sparse: !!o.sparse }))
      : script!.plots.map((p, i) => ({ key: `p${i}`, label: p.title, style: p.style, color: inst.styles[`p${i}`]?.color ?? p.color, width: inst.styles[`p${i}`]?.width ?? p.width, visible: inst.styles[`p${i}`]?.visible ?? true, offset: 0, sparse: false }));
    for (const o of outputs) {
      const common = {
        priceScaleId,
        lastValueVisible: !inst.hidden && o.visible && o.style !== 'dots',
        priceLineVisible: false,
        visible: !inst.hidden && o.visible,
        title: '',
        crosshairMarkerVisible: o.style !== 'histogram',
        // o ponto que acompanha o cursor nas linhas é pequeno e translúcido: deixa ver a linha e o ponto exato por baixo
        crosshairMarkerBackgroundColor: 'rgba(0,0,0,0)',
        crosshairMarkerBorderColor: withAlpha(o.color, 0.4),
        crosshairMarkerBorderWidth: 1,
        crosshairMarkerRadius: 3,
        priceFormat: def?.overlayScale === 'volume' ? { type: 'volume' as const } : { type: 'price' as const, precision, minMove: Math.pow(10, -precision) },
        ...(def?.scale && !view.overlay ? { autoscaleInfoProvider: () => ({ priceRange: { minValue: def.scale!.min ?? 0, maxValue: def.scale!.max ?? 100 } }) } : {}),
      };
      let s: AnySeries;
      if (o.style === 'histogram') s = this.chart.addSeries(HistogramSeries, { ...common, color: o.color, base: 0 } as never, pane) as AnySeries;
      else if (o.style === 'area') s = this.chart.addSeries(AreaSeries, { ...common, lineColor: o.color, topColor: o.color.replace(/^#(..)(..)(..)$/, (_m, r, g, b) => `rgba(${parseInt(r, 16)},${parseInt(g, 16)},${parseInt(b, 16)},0.25)`), bottomColor: 'rgba(0,0,0,0)', lineWidth: o.width } as never, pane) as AnySeries;
      else
        s = this.chart.addSeries(
          LineSeries,
          {
            ...common,
            color: o.color,
            lineWidth: Math.max(1, Math.min(4, o.width)),
            lineType: o.style === 'step' ? LineType.WithSteps : LineType.Simple,
            lineVisible: o.style !== 'dots',
            pointMarkersVisible: o.style === 'dots',
            pointMarkersRadius: o.style === 'dots' ? 2 : undefined,
          } as never,
          pane,
        ) as AnySeries;
      view.series.push({ key: o.key, label: o.label, s, color: o.color, style: o.style, offset: o.offset, sparse: o.sparse, visible: o.visible });
    }
    if (def?.overlayScale === 'volume') {
      try {
        this.chart.priceScale('volume', 0).applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false });
      } catch {
        /* nada */
      }
    }
    const first = view.series[0]?.s;
    if (first && !view.overlay) {
      view.paneOverlay = new PaneOverlayPrimitive(this.overlayHost, inst.uid);
      first.attachPrimitive(view.paneOverlay);
    }
    const levels = def?.levels ?? script?.hlines.map((h) => ({ value: h.value, color: h.color })) ?? [];
    if (first && !inst.hidden) {
      for (const lv of levels) {
        view.lines.push(first.createPriceLine({ price: lv.value, color: lv.color ?? '#787b86', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '' }));
      }
    }
    if (def?.fills && !inst.hidden) {
      for (const f of def.fills) {
        const a = view.series.find((x) => x.key === f.a);
        if (!a) continue;
        const fill = def.id === 'ichimoku' ? new BandFill('rgba(76,175,80,0.14)', 'rgba(242,54,69,0.14)') : new BandFill(f.color);
        a.s.attachPrimitive(fill);
        view.fills.push({ fill, a: f.a, b: f.b });
      }
    }
    if (def?.layer && !inst.hidden) {
      const layer = new SegmentLayer();
      this.main.attachPrimitive(layer);
      view.layer = layer;
    }
    return view;
  }

  private layoutPanes() {
    const panes = this.chart.panes();
    if (panes.length > 1) {
      panes[0].setStretchFactor(Math.max(2, panes.length + 1));
      for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(1);
    }
    this.emitPanes();
  }

  private onPaneDrag = (e: PointerEvent) => {
    if (e.type === 'pointerup' || e.buttons) this.emitPanes();
  };

  private paneRaf = 0;
  private paneKey = '';
  private observedPanes = new Set<Element>();

  /** Posição e altura reais de cada painel (medidas no ecrã), para a legenda acompanhar quando os painéis mudam. */
  private emitPanes() {
    if (this.paneRaf) return;
    this.paneRaf = requestAnimationFrame(() => {
      this.paneRaf = 0;
      if (this.destroyed) return;
      try {
        const panes = this.chart.panes();
        const base = this.container.getBoundingClientRect().top;
        const layout = panes.map((p) => {
          const el = p.getHTMLElement();
          if (el && !this.observedPanes.has(el)) {
            // quando um painel muda de altura (arrastar o separador, novo indicador…) volta a medir
            this.observedPanes.add(el);
            this.resizeObs?.observe(el);
          }
          return { top: el ? Math.round(el.getBoundingClientRect().top - base) : 0, height: p.getHeight() };
        });
        const key = JSON.stringify(layout);
        if (key === this.paneKey) return;
        this.paneKey = key;
        this.cb.onPanes(layout);
      } catch {
        /* gráfico removido */
      }
    });
  }

  private indTimer: ReturnType<typeof setTimeout> | null = null;
  private scheduleIndicators(full: boolean) {
    if (this.indTimer) return;
    this.indTimer = setTimeout(() => {
      this.indTimer = null;
      this.updateIndicators(full);
    }, 250);
  }

  private futureTime(i: number): number {
    const n = this.times.length;
    if (i < n) return this.times[Math.max(0, i)];
    return this.times[n - 1] + (i - (n - 1)) * this.tfSec;
  }

  private historyKey = '';
  private historyRounds = 0;

  private loadedCount(): number {
    return this.cursor !== null ? this.replayBars.length : this.bars.length;
  }

  /** Não há mais passado para carregar a pedido dos indicadores. */
  private historyDone(): boolean {
    const key = `${this.symbol?.id}|${this.tf}`;
    if (key !== this.historyKey) {
      this.historyKey = key;
      this.historyRounds = 0;
    }
    const policy = this.cb.getHistoryPolicy?.() ?? 'ask';
    const loaded = this.loadedCount();
    const cap = policy === 'limit' ? this.historyAskAt : AUTO_HISTORY_MAX;
    // disse "agora não": fica pelas velas que já tem
    if (this.historyDecision.get(key) === 'no' && loaded >= this.historyAskAt) return true;
    return this.startReached || loaded >= cap || this.historyRounds >= AUTO_HISTORY_ROUNDS;
  }

  /** Velas a partir das quais se pergunta (5000; os testes baixam-no). */
  historyAskAt = HISTORY_ASK_AT;
  private historyDecision = new Map<string, 'yes' | 'no'>();
  private historyAsked: string | null = null;

  /** Passou do limite sem perguntar e o utilizador ainda não decidiu para este símbolo/intervalo. */
  private historyNeedsApproval(): boolean {
    if ((this.cb.getHistoryPolicy?.() ?? 'ask') !== 'ask') return false;
    const key = `${this.symbol?.id}|${this.tf}`;
    return !this.startReached && this.loadedCount() >= this.historyAskAt && !this.historyDecision.has(key);
  }

  /** Resposta do utilizador ao aviso: carregar o resto, ou ficar pelas velas que já tem. */
  answerHistory(yes: boolean) {
    const key = `${this.symbol?.id}|${this.tf}`;
    this.historyDecision.set(key, yes ? 'yes' : 'no');
    this.historyAsked = null;
    this.cb.onHistoryAsk?.(null);
    if (yes) this.requestHistory();
    else this.updateIndicators(true);
  }

  private historyTimer: ReturnType<typeof setTimeout> | null = null;

  /** Um indicador pediu mais passado: carrega mais um bloco (ele volta a pedir se ainda faltar). */
  private requestHistory() {
    if (this.historyTimer || this.destroyed || !this.symbol || this.historyDone()) return;
    if (this.historyNeedsApproval()) {
      const key = `${this.symbol.id}|${this.tf}`;
      if (this.historyAsked !== key) {
        this.historyAsked = key;
        const loaded = this.loadedCount();
        const extra = Math.max(0, AUTO_HISTORY_MAX - loaded);
        this.cb.onHistoryAsk?.({ loaded, extra, mb: Math.max(0.1, Math.round(((extra * BYTES_PER_BAR) / 1e6) * 10) / 10) });
      }
      return;
    }
    this.historyTimer = setTimeout(async () => {
      this.historyTimer = null;
      if (this.destroyed || this.historyDone()) return;
      // já está a carregar (por exemplo, o arrastar do gráfico): tenta outra vez a seguir
      if (this.loadingMore) return this.requestHistory();
      this.historyRounds++;
      await this.loadMore();
      // acabou o passado: o cartão do indicador passa a dizê-lo
      if (this.historyDone()) this.updateIndicators(true);
    }, 80);
  }

  private updateIndicators(full: boolean) {
    const bars = this.bars;
    if (!bars.length) return;
    let wantHistory = false;
    const ctx = this.indicatorCtx();
    for (const view of this.indicators.values()) {
      try {
        if (view.def) {
          const r = view.def.compute(bars, { ...Object.fromEntries(view.def.inputs.map((i) => [i.key, i.default])), ...view.inst.params } as Record<string, ParamValue>, ctx);
          if (r.wantHistory && !view.inst.hidden) wantHistory = true;
          view.values = r.values;
          view.colors = r.colors;
          (view as IndicatorView & { markers?: unknown }).markers = r.markers;
          view.layer?.set(view.inst.hidden ? null : (r.draw ?? null));
        } else if (view.script) {
          // resultados de scripts vêm já calculados (worker)
          view.values = Object.fromEntries(view.script.plots.map((p, i) => [`p${i}`, p.data]));
          view.colors = Object.fromEntries(view.script.plots.map((p, i) => [`p${i}`, p.colors ?? []]));
        }
        view.error = undefined;
      } catch (e) {
        view.error = (e as Error).message;
        continue;
      }
      const n = bars.length;
      for (const s of view.series) {
        const vals = view.values[s.key];
        if (!vals) continue;
        const colors = view.colors?.[s.key];
        const point = (i: number) => {
          const src = i - s.offset;
          const v = src >= 0 && src < vals.length ? vals[src] : NaN;
          const time = this.futureTime(i) as UTCTimestamp;
          if (!Number.isFinite(v)) return s.sparse ? null : { time };
          const c = src >= 0 ? colors?.[src] : undefined;
          return c ? { time, value: v, color: c } : { time, value: v };
        };
        const total = s.offset > 0 ? n + s.offset : n;
        const startIdx = s.offset < 0 ? 0 : 0;
        if (full || s.sparse || s.offset !== 0) {
          const data: unknown[] = [];
          for (let i = startIdx; i < total; i++) {
            const p = point(i);
            if (p) data.push(p);
          }
          s.s.setData(data as never);
        } else {
          const p = point(n - 1);
          if (p) {
            try {
              s.s.update(p as never);
            } catch {
              const data: unknown[] = [];
              for (let i = 0; i < total; i++) {
                const q = point(i);
                if (q) data.push(q);
              }
              s.s.setData(data as never);
            }
          }
        }
      }
      for (const f of view.fills) {
        const a = view.values[f.a];
        const b = view.values[f.b];
        const offA = view.series.find((x) => x.key === f.a)?.offset ?? 0;
        if (!a || !b) continue;
        f.fill.setPoints(a.map((v, i) => ({ i: i + offA, a: v, b: b[i] })));
      }
    }
    if (full) this.updateMarkers();
    else this.scheduleMarkers();
    if (wantHistory) this.requestHistory();
  }

  private markerTimer: ReturnType<typeof setTimeout> | null = null;
  private scheduleMarkers() {
    if (this.markerTimer) return;
    this.markerTimer = setTimeout(() => {
      this.markerTimer = null;
      this.updateMarkers();
    }, 120);
  }

  // ------------------------------------------------------------------ marcadores

  setExecMarkers(m: SeriesMarker<Time>[]) {
    this.extraMarkers.exec = m;
    this.updateMarkers();
  }

  setStrategyMarkers(m: SeriesMarker<Time>[]) {
    this.extraMarkers.strategy = m;
    this.updateMarkers();
  }

  /** Converte um instante qualquer para a abertura da barra correspondente no gráfico. */
  barTimeAt(t: number): number | null {
    if (!this.bars.length) return null;
    const i = upperBound(this.bars, t) - 1;
    if (i < 0) return null;
    return this.bars[i].time;
  }

  private updateMarkers() {
    if (!this.markersApi) return;
    const out: SeriesMarker<Time>[] = [];
    const n = this.bars.length;
    for (const view of this.indicators.values()) {
      if (view.inst.hidden) continue;
      const ms = (view as IndicatorView & { markers?: { index: number; position: 'above' | 'below'; shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square'; color: string; text?: string }[] }).markers;
      const shapes = view.script?.shapes ?? [];
      for (const m of [...(ms ?? []), ...shapes]) {
        if (m.index < 0 || m.index >= n) continue;
        out.push({ time: this.bars[m.index].time as UTCTimestamp, position: m.position === 'above' ? 'aboveBar' : 'belowBar', shape: m.shape, color: m.color, text: m.text });
      }
    }
    const last = this.bars[n - 1];
    const lastEnd = last ? (this.cursor ?? barEnd(last.time, this.tf)) : 0;
    for (const m of [...this.extraMarkers.strategy, ...this.extraMarkers.exec]) {
      const t = m.time as number;
      if (!last || t >= lastEnd) continue;
      const bt = this.barTimeAt(t);
      if (bt === null) continue;
      out.push({ ...m, time: bt as UTCTimestamp });
    }
    out.sort((a, b) => (a.time as number) - (b.time as number));
    this.markersApi.setMarkers(out);
  }

  // ------------------------------------------------------------------ marca de água

  private updateWatermark() {
    if (!this.symbol) return;
    const text = `${this.symbol.name}, ${tfShort(this.tf)}`;
    const color = this.look.watermarkColor;
    const opts = { horzAlign: 'center' as const, vertAlign: 'center' as const, lines: this.theme.watermark ? [{ text, color, fontSize: 56, fontStyle: '600' }, { text: this.symbol.description, color, fontSize: 18 }] : [] };
    try {
      if (!this.watermark) this.watermark = createTextWatermark(this.chart.panes()[0], opts);
      else this.watermark.applyOptions(opts);
    } catch {
      /* nada */
    }
  }

  // ------------------------------------------------------------------ legenda

  private onCrosshair = (p: MouseEventParams<Time>) => {
    if (p.logical === undefined || p.time === undefined) {
      this.lastLegendIdx = null;
    } else {
      const idx = Math.round(p.logical as number);
      this.lastLegendIdx = idx >= 0 && idx < this.bars.length ? idx : null;
    }
    if (!this.rafLegend) {
      this.rafLegend = requestAnimationFrame(() => {
        this.rafLegend = 0;
        this.emitLegend(this.lastLegendIdx);
      });
    }
    onCrosshairHook?.(this, p);
  };

  private emitLegend(idx: number | null) {
    const n = this.bars.length;
    const i = idx === null ? n - 1 : idx;
    const bar = i >= 0 && i < n ? this.bars[i] : null;
    const prevClose = i > 0 && i - 1 < n ? this.bars[i - 1].close : null;
    const indicators: LegendIndicator[] = [];
    for (const uid of this.indicatorOrder) {
      const v = this.indicators.get(uid);
      if (!v) continue;
      const label = v.def ? instanceLabel(v.def, v.inst.params) : v.script?.title ?? 'Script';
      // os traços escondidos (ex.: limites das zonas do Apocalypse) não entram na legenda
      const values: LegendValue[] = v.series.filter((s) => s.visible !== false).map((s) => {
        const arr = v.values[s.key];
        const src = i - s.offset;
        const val = arr && src >= 0 && src < arr.length ? arr[src] : NaN;
        const digits = v.overlay && v.def?.overlayScale !== 'volume' ? this.symbol?.precision ?? 2 : Math.abs(val) >= 1000 ? 0 : 2;
        return { label: s.label, color: v.colors?.[s.key]?.[src] ?? s.color, value: Number.isFinite(val) ? val.toFixed(digits) : '—' };
      });
      let pane = 0;
      try {
        pane = v.series[0]?.s.getPane().paneIndex() ?? 0;
      } catch {
        pane = 0;
      }
      indicators.push({ uid, label, values, hidden: !!v.inst.hidden, pane, error: v.error ?? v.script?.error });
    }
    this.cb.onLegend({ bar, prevClose, indicators });
  }

  // ------------------------------------------------------------------ outros

  // ---- linha de corte do replay (arrastar até ao ponto de partida)

  private setPickTime(t: number | null) {
    this.pickTime = t;
    usePick.setState({ chartId: t === null ? null : this.id, time: t });
    this.redraw();
  }

  /** Mostra a linha de corte (por omissão a 2/3 do ecrã) se ainda não existir. */
  initPick() {
    if (this.pickTime !== null || !this.bars.length) return;
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const last = this.bars.length - 1;
    const l = r ? Math.min(last, Math.max(0, Math.round(r.from + (r.to - r.from) * 0.66))) : last;
    this.setPickTime(this.bars[l]?.time ?? null);
  }

  clearPick() {
    this.pickDragX = null;
    if (this.pickTime !== null) this.setPickTime(null);
  }

  /** X atual da linha (livre enquanto se arrasta). */
  pickX(): number | null {
    return this.pickDragX ?? (this.pickTime === null ? null : this.timeToX(this.pickTime));
  }

  /** Põe a linha debaixo do dedo. `free` = segue o dedo sem saltos; ao largar encaixa na barra mais próxima. */
  setPickAtX(x: number, free: boolean) {
    const l = this.xToLogical(x);
    if (l === null || !this.bars.length) return;
    const i = Math.max(0, Math.min(this.bars.length - 1, Math.round(l)));
    this.pickDragX = free ? x : null;
    this.setPickTime(this.bars[i].time);
  }

  /** Ajuste fino: avança/recua barras. */
  nudgePick(n: number) {
    if (this.pickTime === null || !this.bars.length) return;
    const cur = Math.max(0, Math.min(this.bars.length - 1, Math.round(this.timeToLogical(this.pickTime) ?? 0)));
    const i = Math.max(0, Math.min(this.bars.length - 1, cur + n));
    this.pickDragX = null;
    this.setPickTime(this.bars[i].time);
    // mantém a linha à vista
    const x = this.timeToX(this.bars[i].time);
    const w = this.paneSize().width;
    if (x !== null && (x < 40 || x > w - 40)) this.scrollToTime(this.bars[i].time);
  }

  /** Carrega histórico para trás até `t` (ou até ao início dos dados). */
  async ensureFrom(t: number, maxRounds = 40) {
    for (let i = 0; i < maxRounds; i++) {
      const first = (this.cursor !== null ? this.replayBars[0] : this.bars[0])?.time;
      if (first === undefined || first <= t || this.startReached || this.destroyed) return;
      if (this.loadingMore) {
        await new Promise((r) => setTimeout(r, 60));
        continue;
      }
      await this.loadMore();
    }
  }

  /** Mostra do instante `from` até à última barra (botões 1D, 5D, 1M… como no TradingView). */
  async showRange(from: number) {
    await this.ensureFrom(from);
    if (!this.bars.length) return;
    const lf = Math.max(0, this.timeToLogical(from) ?? 0);
    const last = this.bars.length - 1;
    const width = Math.max(10, last - lf);
    this.chart.timeScale().setVisibleLogicalRange({ from: lf, to: last + Math.max(3, width * 0.05) });
    this.chart.priceScale('right').applyOptions({ autoScale: true });
  }

  /** Leva o gráfico até uma data (sem replay). */
  async goToTime(t: number) {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const span = r ? (r.to - r.from) * this.tfSec : 200 * this.tfSec;
    await this.ensureFrom(t - span);
    this.scrollToTime(t);
  }

  /** Zoom no tempo (fator < 1 aproxima), mantendo a margem direita. */
  private glideRaf = 0;

  /** Anima a vista de `from` até `to` (intervalos lógicos) com aceleração e travagem suaves. Qualquer toque no gráfico cancela. */
  glide(start: { from: number; to: number }, end: { from: number; to: number }, ms = 800) {
    this.cancelGlide();
    const ts = this.chart.timeScale();
    const t0 = performance.now();
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const onUser = () => {
      this.cancelGlide();
    };
    const el = this.container;
    el.addEventListener('pointerdown', onUser, { once: true, capture: true });
    el.addEventListener('wheel', onUser, { once: true, capture: true });
    const step = (now: number) => {
      if (this.destroyed) return;
      const k = Math.min(1, (now - t0) / ms);
      const e = ease(k);
      ts.setVisibleLogicalRange({ from: start.from + (end.from - start.from) * e, to: start.to + (end.to - start.to) * e });
      if (k < 1) this.glideRaf = requestAnimationFrame(step);
      else {
        this.glideRaf = 0;
        el.removeEventListener('pointerdown', onUser, true);
        el.removeEventListener('wheel', onUser, true);
      }
    };
    ts.setVisibleLogicalRange(start);
    this.glideRaf = requestAnimationFrame(step);
  }

  cancelGlide() {
    if (this.glideRaf) cancelAnimationFrame(this.glideRaf);
    this.glideRaf = 0;
  }

  zoom(factor: number) {
    const ts = this.chart.timeScale();
    const r = ts.getVisibleLogicalRange();
    if (!r) return;
    const maxW = this.paneSize().width / MIN_BAR_SPACING;
    const w = Math.min(maxW, Math.max(10, (r.to - r.from) * factor));
    ts.setVisibleLogicalRange({ from: r.to - w, to: r.to });
  }

  /** Desloca a vista uma fração da largura (negativo = para o passado). */
  scrollBy(fraction: number) {
    const ts = this.chart.timeScale();
    const r = ts.getVisibleLogicalRange();
    if (!r) return;
    const d = (r.to - r.from) * fraction;
    ts.setVisibleLogicalRange({ from: r.from + d, to: r.to + d });
  }

  /** Escala de preços automática. */
  autoScale() {
    this.chart.priceScale('right').applyOptions({ autoScale: true });
  }

  resetView() {
    this.chart.timeScale().resetTimeScale();
    this.chart.priceScale('right').applyOptions({ autoScale: true });
    this.chart.timeScale().scrollToRealTime();
  }

  scrollToTime(t: number) {
    const l = this.timeToLogical(t);
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (l === null || !r) return;
    const half = (r.to - r.from) / 2;
    this.chart.timeScale().setVisibleLogicalRange({ from: l - half, to: l + half });
  }

  screenshot(): HTMLCanvasElement {
    return this.chart.takeScreenshot(true, false);
  }

  setCrosshair(time: number | null, price: number | null) {
    if (time === null || !this.bars.length) {
      this.chart.clearCrosshairPosition();
      return;
    }
    const bt = this.barTimeAt(time);
    if (bt === null) {
      this.chart.clearCrosshairPosition();
      return;
    }
    const bar = this.bars[lowerBound(this.bars, bt)];
    this.chart.setCrosshairPosition(price ?? bar?.close ?? 0, bt as UTCTimestamp, this.main);
  }

  /** Pivôs (topos e fundos isolados) à vista: os pontos a que o íman de preço pode prender. */
  snapPivots(sensitivity: PivotSensitivity = 'normal', upTo?: number): Pivot[] {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!r) return [];
    // num painel de indicador, os pivôs são os da linha do indicador (a primeira série)
    const line = this.paneCtx ? this.ctxPaneSeries()?.[0] : null;
    if (this.paneCtx) {
      if (!line?.length) return [];
      const byTime = new Map(line.map((p) => [p.time, p.value]));
      let prev = line[0].value;
      const pseudo = this.bars.map((b) => {
        const v = byTime.get(b.time) ?? prev;
        prev = v;
        return { time: b.time, open: v, high: v, low: v, close: v, volume: 0 };
      });
      return swingPivots(pseudo, r.from, r.to, sensitivity, upTo);
    }
    return swingPivots(this.bars, r.from, r.to, sensitivity, upTo);
  }

  /** Apaga o anel do íman e os pontos dos pivôs. */
  clearSnap() {
    this.snapMark = null;
    this.pivotDots = null;
  }

  /** Último preço (no cursor, se em replay). */
  lastPrice(): number | undefined {
    return this.bars[this.bars.length - 1]?.close;
  }

  getStatus(): ChartStatus {
    return this.status;
  }

  destroy() {
    if (this.historyTimer) clearTimeout(this.historyTimer);
    this.historyTimer = null;
    this.destroyed = true;
    if (this.moreTimer) clearTimeout(this.moreTimer);
    this.gen++;
    this.stopLive();
    if (this.rafLegend) cancelAnimationFrame(this.rafLegend);
    if (this.rangeRaf) cancelAnimationFrame(this.rangeRaf);
    if (this.indTimer) clearTimeout(this.indTimer);
    if (this.markerTimer) clearTimeout(this.markerTimer);
    this.resizeObs?.disconnect();
    this.container.removeEventListener('pointermove', this.onPaneDrag);
    this.container.removeEventListener('pointerup', this.onPaneDrag);
    this.container.removeEventListener('pointerup', this.onManualCheck);
    this.container.removeEventListener('pointercancel', this.onManualCheck);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    if (this.paneRaf) cancelAnimationFrame(this.paneRaf);
    if (this.countdownTimer) clearInterval(this.countdownTimer);
    try {
      this.chart.remove();
    } catch {
      /* nada */
    }
  }
}

/** Gancho global para sincronizar a mira entre gráficos (definido pelo componente). */
export let onCrosshairHook: ((c: ChartController, p: MouseEventParams<Time>) => void) | null = null;
export function setCrosshairHook(fn: typeof onCrosshairHook) {
  onCrosshairHook = fn;
}
