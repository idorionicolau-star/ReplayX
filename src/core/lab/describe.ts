import type { Cond, RuleOut } from './discover';
import type { FeatureId } from './features';
import { tr } from '@/i18n';

/** As regras em português claro (o sistema encontra-as; aqui só se põem em palavras). */

const FIVE: Partial<Record<FeatureId, () => string[]>> = {
  move1: () => [tr('última vela a descer com força'), tr('última vela a descer'), tr('última vela sem direção'), tr('última vela a subir'), tr('última vela a subir com força')],
  move5: () => [tr('últimas 5 velas a cair muito'), tr('últimas 5 velas a cair'), tr('últimas 5 velas sem direção'), tr('últimas 5 velas a subir'), tr('últimas 5 velas a subir muito')],
  move20: () => [tr('últimas 20 velas a cair muito'), tr('últimas 20 velas a cair'), tr('últimas 20 velas sem direção'), tr('últimas 20 velas a subir'), tr('últimas 20 velas a subir muito')],
  body: () => [tr('corpo grande de baixa'), tr('corpo de baixa'), tr('corpo pequeno (indecisão)'), tr('corpo de alta'), tr('corpo grande de alta')],
  upWick: () => [tr('sem sombra em cima'), tr('sombra de cima pequena'), tr('sombra de cima média'), tr('sombra de cima grande'), tr('sombra de cima muito grande (rejeição em cima)')],
  lowWick: () => [tr('sem sombra em baixo'), tr('sombra de baixo pequena'), tr('sombra de baixo média'), tr('sombra de baixo grande'), tr('sombra de baixo muito grande (rejeição em baixo)')],
  size: () => [tr('vela muito pequena'), tr('vela pequena'), tr('vela de tamanho normal'), tr('vela grande'), tr('vela muito grande')],
  pos20: () => [tr('fecho no fundo das últimas 20 velas'), tr('fecho perto do fundo das últimas 20 velas'), tr('fecho a meio das últimas 20 velas'), tr('fecho perto do topo das últimas 20 velas'), tr('fecho no topo das últimas 20 velas')],
  pos100: () => [tr('fecho no fundo das últimas 100 velas'), tr('fecho perto do fundo das últimas 100 velas'), tr('fecho a meio das últimas 100 velas'), tr('fecho perto do topo das últimas 100 velas'), tr('fecho no topo das últimas 100 velas')],
  prevDay: () => [tr('preço bem abaixo do dia de ontem'), tr('preço na parte de baixo do dia de ontem'), tr('preço a meio do dia de ontem'), tr('preço na parte de cima do dia de ontem'), tr('preço no topo ou acima do dia de ontem')],
  today: () => [tr('preço no mínimo do dia'), tr('preço na parte de baixo do dia'), tr('preço a meio do dia'), tr('preço na parte de cima do dia'), tr('preço no máximo do dia')],
  vol: () => [tr('mercado muito calmo'), tr('mercado calmo'), tr('volatilidade normal'), tr('mercado agitado'), tr('mercado muito agitado')],
  sinceHigh: () => [tr('o máximo das últimas 100 velas foi agora mesmo'), tr('o máximo das últimas 100 velas foi há pouco'), tr('o máximo das últimas 100 velas foi a meio'), tr('o máximo das últimas 100 velas foi há bastante tempo'), tr('o máximo das últimas 100 velas foi há muito tempo')],
  sinceLow: () => [tr('o mínimo das últimas 100 velas foi agora mesmo'), tr('o mínimo das últimas 100 velas foi há pouco'), tr('o mínimo das últimas 100 velas foi a meio'), tr('o mínimo das últimas 100 velas foi há bastante tempo'), tr('o mínimo das últimas 100 velas foi há muito tempo')],
};

const NAME: Record<FeatureId, () => string> = {
  move1: () => tr('força da última vela'),
  move5: () => tr('movimento das últimas 5 velas'),
  move20: () => tr('movimento das últimas 20 velas'),
  body: () => tr('corpo da vela'),
  upWick: () => tr('sombra de cima'),
  lowWick: () => tr('sombra de baixo'),
  size: () => tr('tamanho da vela'),
  pos20: () => tr('posição nas últimas 20 velas'),
  pos100: () => tr('posição nas últimas 100 velas'),
  streak: () => tr('velas seguidas na mesma direção'),
  prevDay: () => tr('posição no dia de ontem'),
  today: () => tr('posição no dia de hoje'),
  hour: () => tr('hora'),
  weekday: () => tr('dia da semana'),
  season: () => tr('época do ano'),
  vol: () => tr('agitação do mercado'),
  sinceHigh: () => tr('tempo desde o máximo'),
  sinceLow: () => tr('tempo desde o mínimo'),
};

const fmt = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2)).replace('.', ',');

function range(c: Cond): string {
  if (c.lo === null && c.hi !== null) return tr('até {0}', fmt(c.hi));
  if (c.lo !== null && c.hi === null) return tr('acima de {0}', fmt(c.lo));
  if (c.lo !== null && c.hi !== null) return tr('entre {0} e {1}', fmt(c.lo), fmt(c.hi));
  return '';
}

export function describeCond(c: Cond): string {
  if (c.f === 'hour') return tr('entre as {0}h e as {1}h (UTC)', String(c.b * 3).padStart(2, '0'), String(c.b * 3 + 3).padStart(2, '0'));
  if (c.f === 'weekday') return [tr('ao domingo'), tr('à segunda-feira'), tr('à terça-feira'), tr('à quarta-feira'), tr('à quinta-feira'), tr('à sexta-feira'), tr('ao sábado')][c.b] ?? '';
  if (c.f === 'season') return [tr('entre janeiro e março'), tr('entre abril e junho'), tr('entre julho e setembro'), tr('entre outubro e dezembro')][c.b] ?? '';
  if (c.f === 'streak') {
    const r = range(c);
    return r ? `${NAME.streak()}: ${r}` : NAME.streak();
  }
  const words = FIVE[c.f]?.();
  const r = range(c);
  if (words && c.nb === 5) return r ? `${words[c.b]} (${r})` : words[c.b];
  return r ? `${NAME[c.f]()}: ${r}` : `${NAME[c.f]()} (${c.b + 1}/${c.nb})`;
}

export function describeRule(r: Pick<RuleOut, 'conds' | 'long' | 'stop' | 'rr'>): { when: string; action: string } {
  return {
    when: r.conds.map(describeCond).join(tr(' e ')),
    action: tr('{0} na abertura da vela seguinte · stop a {1}× o tamanho típico da vela · alvo 1:{2}', r.long ? tr('Compra') : tr('Venda'), String(r.stop).replace('.', ','), String(r.rr).replace('.', ',')),
  };
}

export const STATUS_LABEL = (): Record<RuleOut['status'], string> => ({
  confirmed: tr('Confirmada fora da amostra'),
  promising: tr('Promissora (ainda pode ser sorte)'),
  new: tr('Nova (sem prova)'),
  failing: tr('Falhou fora da amostra'),
});
