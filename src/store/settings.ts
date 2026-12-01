import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_LOT_RULES, type LotRules } from '@/core/trading/lots';
import type { DrawingStyle, ToolId } from '@/chart/drawings/types';
import { DEFAULT_APPEARANCE, type Appearance } from '@/chart/appearance';
import { findPreset, presetPatch, type ChartPreset } from '@/chart/presets';
import type { PivotSensitivity } from '@/core/priceSnap';
import type { DataSaverSetting } from '@/lib/dataSaver';
import { DEFAULT_CHECKLIST, DEFAULT_TAGS, type ChecklistItem } from '@/core/btControl';
import { DEFAULT_PROP } from '@/core/propSim';

export type Theme = 'dark' | 'light';
export type { Magnet } from '@/core/magnet';
import type { Magnet } from '@/core/magnet';
import { tr } from '@/i18n';

export interface TradingSettings {
  initialBalance: number;
  currency: string;
  /** Spread em pips/pontos aplicado nas execuções simuladas. */
  spreadPoints: number;
  slippagePoints: number;
  commission: { type: 'none' | 'percent' | 'perLot'; value: number };
  defaultRiskPct: number;
  defaultQty: number;
  sizing: 'qty' | 'risk';
  /** Mostrar confirmação antes de enviar ordens. */
  confirmOrders: boolean;
}

export type LoupePos = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'follow';

export interface DrawingTemplate {
  id: string;
  name: string;
  style: DrawingStyle;
}

export interface SettingsState {
  theme: Theme;
  /** Estilo do gráfico escolhido (id): muda de versão clara/escura com o tema. null = cores manuais. */
  chartStyle: string | null;
  /** Estilos do gráfico guardados pelo utilizador (versão clara e escura). */
  userPresets: ChartPreset[];
  /** Custos no backtest das caixas: 'ref' usa a referência de conta raw típica; 'none' não desconta nada. */
  costMode: 'none' | 'ref';
  /** O teu custo por trade (spread + comissão ida e volta) por símbolo, na unidade do ativo (pips, pontos ou %). */
  costOverride: Record<string, number>;
  /** Controlo do backtest: checklist de entrada e etiquetas de contexto que marcas em cada caixa; regras da avaliação de prop firm. */
  checklist: ChecklistItem[];
  tagOptions: string[];
  propRules: typeof DEFAULT_PROP;
  /** Alerta de pausa: perdas seguidas e perda do dia (em R) a partir dos quais avisa (0 = desligado). */
  pauseLosses: number;
  pauseDayLossR: number;
  /** Modo disciplina do replay: sem reprodução automática e com um tempo mínimo (segundos) entre passos. */
  slowMode: boolean;
  slowSeconds: number;
  /** Laboratório: desenhar as caixas dos sinais das regras confirmadas e reaprender sozinho no replay. */
  labSignals: boolean;
  labAutoLearn: boolean;
  /** Replay e desenhos em tempo real entre os aparelhos da mesma conta. */
  liveSync: boolean;
  timezone: string;
  upColor: string;
  downColor: string;
  showGrid: boolean;
  showWatermark: boolean;
  logScale: boolean;
  magnet: Magnet;
  stayInDrawingMode: boolean;
  /** Ferramentas de desenho favoritas (barra flutuante e topo da barra lateral). */
  favoriteTools: ToolId[];
  /** Barra flutuante de favoritos visível. */
  favoritesBar: boolean;
  /** Posição da barra flutuante (px a partir do canto superior esquerdo da área dos gráficos). */
  favoritesBarPos: { x: number; y: number } | null;
  /** Posição (px a partir do canto do gráfico) do selo do backtest e da barra flutuante do desenho; null = a de origem. */
  backtestChipPos: { x: number; y: number } | null;
  floatBarPos: { x: number; y: number } | null;
  /** Barra de favoritos na vertical. */
  favoritesBarVertical: boolean;
  /** Posição da barra do replay (null = por baixo, ao centro). */
  replayBarPos: { x: number; y: number } | null;
  /** Indicadores favoritos (id). */
  favoriteIndicators: string[];
  /** Linhas encaixam em ângulos de 15° (também com Shift). */
  angleSnap: boolean;
  /** Sensibilidade dos pivôs do íman de preço (só age com Alt ou com o botão do telemóvel). */
  pivotSensitivity: PivotSensitivity;
  /** Fora do replay, o íman de preço pode prender aos pivôs à frente do cursor. */
  pivotFuture: boolean;
  /** Lista de observação: segundos entre atualizações (pedido único), ou 0 = tempo real (subscrição contínua, gasta mais dados). */
  watchRefresh: 0 | 5 | 15 | 60;
  /** Histórico que os indicadores carregam sozinhos além de 5000 velas: perguntar, carregar sempre ou ficar pelas 5000. */
  autoHistory: 'ask' | 'always' | 'limit';
  /** Poupança de dados: automática (ligada se o navegador a pede ou a ligação é lenta), ligada ou desligada. */
  dataSaver: DataSaverSetting;
  /** A barra do desenho aparece junto ao rato (onde se fez o último clique) ao terminar um desenho. */
  floatNearMouse: boolean;
  /** O mesmo ao clicar num desenho que já existia (a barra abre junto ao clique). */
  floatOnSelect: boolean;
  /** Selo com o resultado (acerto e R) das caixas de posição do símbolo. */
  backtestChip: boolean;
  /** Lupa ao desenhar com o dedo. */
  loupe: boolean;
  /** Onde fica a lupa: num canto fixo ou junto ao dedo. */
  loupePos: LoupePos;
  /** Escala de preços sempre ajustada aos dados à vista. */
  autoFit: boolean;
  /** Vibração ao rodar o seletor de símbolo/intervalo (Android). */
  haptics: boolean;
  /** Lote mínimo, passo e máximo por tipo de mercado. */
  lotRules: LotRules;
  /** Esconde as barras de baixo (separadores, períodos, navegação) para ver mais gráfico. */
  hideBottomBars: boolean;
  /** Aparência do gráfico (cores do símbolo, fundo, grelha, escalas…). */
  appearance: Appearance;
  /** Cores guardadas pelo utilizador no seletor de cores. */
  customColors: string[];
  /** Modelos de estilo (cores, texto…) guardados por ferramenta. */
  drawingTemplates: Partial<Record<ToolId, DrawingTemplate[]>>;
  sound: boolean;
  trading: TradingSettings;
  replaySpeedMs: number;
  replayIntrabar: boolean;
  updatedAt: number;
  set: (patch: Partial<Omit<SettingsState, 'set' | 'setTrading'>>) => void;
  setTrading: (patch: Partial<TradingSettings>) => void;
}

export const DEFAULT_TRADING: TradingSettings = {
  initialBalance: 10000,
  currency: 'USD',
  spreadPoints: 0,
  slippagePoints: 0,
  commission: { type: 'none', value: 0 },
  defaultRiskPct: 1,
  defaultQty: 1,
  sizing: 'risk',
  confirmOrders: false,
};

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      theme: 'dark',
      chartStyle: null,
      userPresets: [],
      costMode: 'ref',
      costOverride: {},
      checklist: DEFAULT_CHECKLIST,
      tagOptions: DEFAULT_TAGS,
      propRules: DEFAULT_PROP,
      pauseLosses: 3,
      pauseDayLossR: 3,
      slowMode: false,
      liveSync: true,
      slowSeconds: 3,
      labSignals: true,
      labAutoLearn: true,
      timezone: 'local',
      upColor: '#089981',
      downColor: '#f23645',
      showGrid: true,
      showWatermark: true,
      logScale: false,
      magnet: 'off',
      stayInDrawingMode: false,
      favoriteTools: ['trendline', 'hline', 'fib', 'rect', 'long', 'short'],
      favoritesBar: true,
      favoritesBarPos: null,
      backtestChipPos: null,
      floatBarPos: null,
      favoritesBarVertical: false,
      replayBarPos: null,
      favoriteIndicators: ['ema', 'rsi', 'macd', 'bb'],
      angleSnap: false,
      pivotSensitivity: 'normal',
      pivotFuture: true,
      watchRefresh: 5,
      autoHistory: 'ask',
      dataSaver: 'auto',
      floatNearMouse: true,
      floatOnSelect: false,
      backtestChip: true,
      loupe: true,
      loupePos: 'top-right',
      autoFit: true,
      haptics: true,
      lotRules: DEFAULT_LOT_RULES,
      // no telemóvel as barras de baixo começam recolhidas (o botão no canto do gráfico mostra-as)
      hideBottomBars: typeof window !== 'undefined' && window.innerWidth < 640,
      appearance: DEFAULT_APPEARANCE,
      customColors: [],
      drawingTemplates: {},
      sound: true,
      trading: DEFAULT_TRADING,
      replaySpeedMs: 1000,
      replayIntrabar: true,
      updatedAt: 0,
      set: (patch) =>
        set((st) => {
          let next: Partial<SettingsState> = patch;
          // trocar o tema (botão sol/lua) troca também a versão clara/escura do estilo do gráfico
          const style = 'chartStyle' in patch ? patch.chartStyle : st.chartStyle;
          const theme = patch.theme ?? st.theme;
          const preset = findPreset(style, patch.userPresets ?? st.userPresets);
          if (preset && patch.theme && patch.theme !== st.theme && !('appearance' in patch)) {
            const pp = presetPatch(preset, theme === 'dark');
            next = { ...patch, upColor: pp.upColor, downColor: pp.downColor, appearance: { ...st.appearance, ...pp.appearance } };
          }
          // mexer à mão nas cores do gráfico deixa de seguir o estilo
          if (!('chartStyle' in patch) && ('appearance' in patch || 'upColor' in patch || 'downColor' in patch)) next = { ...next, chartStyle: null };
          return { ...next, updatedAt: Date.now() };
        }),
      setTrading: (patch) => set((s) => ({ trading: { ...s.trading, ...patch }, updatedAt: Date.now() })),
    }),
    {
      name: 'rx-settings',
      version: 3,
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as Partial<SettingsState>;
        if (version < 2) {
          // a grelha e a escala log passaram para a aparência
          p.appearance = {
            ...DEFAULT_APPEARANCE,
            gridVertVisible: p.showGrid !== false,
            gridHorzVisible: p.showGrid !== false,
            scaleMode: p.logScale ? 'log' : 'normal',
          };
        }
        if (version < 3 && typeof window !== 'undefined' && window.innerWidth < 640) p.hideBottomBars = true;
        return p as SettingsState;
      },
      // campos novos da aparência ficam com o valor por omissão
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<SettingsState> & { priceSnap?: boolean; priceSnapLevel?: number };
        // o íman de preço já não tem modo automático nem níveis: só Alt ou o botão do telemóvel
        delete p.priceSnap;
        delete p.priceSnapLevel;
        delete (p as { priceSnapAuto?: boolean }).priceSnapAuto;
        return { ...current, ...p, appearance: { ...DEFAULT_APPEARANCE, ...(p.appearance ?? {}) }, lotRules: { ...DEFAULT_LOT_RULES, ...(p.lotRules ?? {}) }, trading: { ...DEFAULT_TRADING, ...(p.trading ?? {}) } };
      },
    },
  ),
);

export const TIMEZONES: { value: string; label: string }[] = [
  { value: 'local', label: tr('Do navegador') },
  { value: 'UTC', label: 'UTC' },
  { value: 'Africa/Maputo', label: '(UTC+2) Maputo' },
  { value: 'Africa/Johannesburg', label: tr('(UTC+2) Joanesburgo') },
  { value: 'Africa/Luanda', label: '(UTC+1) Luanda' },
  { value: 'Europe/Lisbon', label: tr('Lisboa') },
  { value: 'Europe/London', label: tr('Londres') },
  { value: 'Europe/Berlin', label: 'Frankfurt' },
  { value: 'America/New_York', label: tr('Nova Iorque') },
  { value: 'America/Sao_Paulo', label: 'São Paulo' },
  { value: 'Asia/Tokyo', label: tr('Tóquio') },
  { value: 'Asia/Dubai', label: 'Dubai' },
  { value: 'Australia/Sydney', label: 'Sydney' },
];
