/**
 * Espera a tarefa, no máximo por `limiteMs` ou até desistirem dela. Termina na hora mesmo que ela não pare: o sinal que ela
 * recebe diz que o que ainda fizer não vale mais. Lança o que ela lançar antes disso.
 */
export async function noPrazo(tarefa: (desistir: AbortSignal) => Promise<unknown>, limiteMs: number, desistir?: AbortSignal): Promise<void> {
  const parada = new AbortController();
  const acabou = Promise.withResolvers<void>();
  const parar = () => {
    parada.abort();
    acabou.resolve();
  };
  const prazo = setTimeout(parar, limiteMs);
  desistir?.addEventListener('abort', parar);
  if (desistir?.aborted) parar();
  try {
    await Promise.race([(async () => tarefa(parada.signal))(), acabou.promise]);
  } finally {
    clearTimeout(prazo);
    desistir?.removeEventListener('abort', parar);
  }
}
