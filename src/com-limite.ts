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

/** Desistir não espera a tarefa, que pode estar presa. */
export async function ateDesistir<T>(desistir: AbortSignal, tarefa: () => Promise<T>): Promise<T> {
  const desistencia = Promise.withResolvers<never>();
  const aoDesistir = () => desistencia.reject(desistir.reason);
  desistir.addEventListener('abort', aoDesistir);
  if (desistir.aborted) aoDesistir();
  try {
    return await Promise.race([tarefa(), desistencia.promise]);
  } finally {
    desistir.removeEventListener('abort', aoDesistir);
  }
}
