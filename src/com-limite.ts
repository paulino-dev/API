/** Resultado da tarefa ou, se ela não terminar no limite, o de `aoVencer`. */
export async function comLimite<T>(limiteMs: number, tarefa: () => Promise<T>, aoVencer: () => T): Promise<T> {
  let prazo: NodeJS.Timeout | undefined;
  const limite = new Promise<void>((resolver) => {
    prazo = setTimeout(resolver, limiteMs);
  });
  try {
    return await Promise.race([tarefa(), limite.then(aoVencer)]);
  } finally {
    clearTimeout(prazo);
  }
}
