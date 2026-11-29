/**
 * Modo disciplina do replay: sem reprodução automática e com um tempo mínimo entre passos, para analisares cada vela
 * antes de avançar. Devolve quantos milissegundos faltam para poderes avançar (0 = já podes).
 */
export function slowWaitMs(lastStepAt: number, now: number, seconds: number): number {
  if (!(seconds > 0) || !lastStepAt) return 0;
  return Math.max(0, lastStepAt + seconds * 1000 - now);
}
