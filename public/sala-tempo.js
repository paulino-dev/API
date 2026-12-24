/** 42 s; 3 min 05 s. */
export function formatarTempo(ms) {
  const segundos = Math.floor(ms / 1000);
  if (segundos < 60) return `${segundos} s`;
  return `${Math.floor(segundos / 60)} min ${String(segundos % 60).padStart(2, '0')} s`;
}

/** A API não informa o início de cada etapa: ele é a criação da sala mais o tempo das concluídas. */
export function tempoDaEtapaCorrente({ criadaEm, temposMs }, agora) {
  const concluidas = Object.values(temposMs).reduce((soma, ms) => soma + ms, 0);
  return Math.max(0, agora - Date.parse(criadaEm) - concluidas) || 0; // sem `criadaEm`, a conta dá NaN
}
