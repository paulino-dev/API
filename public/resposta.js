const SEM_CORPO = [202, 204]; // os sucessos que a plataforma responde vazios

/**
 * O status só diz algo se a resposta for da plataforma: com ela fora do ar, quem responde é o túnel, em HTML, com um 404
 * que não é de sala nenhuma, ou com um 200 que não fez nada. Essas são como a falta de conexão: lança.
 */
export async function lerResposta(resposta) {
  const { ok, status } = resposta;
  const texto = await resposta.text();
  const dados = texto === '' && SEM_CORPO.includes(status) ? null : interpretar(texto);
  if (dados === undefined || (!ok && typeof dados?.erro !== 'string')) throw new Error('A resposta não é da plataforma.');
  return { ok, status, dados };
}

function interpretar(texto) {
  try {
    return JSON.parse(texto);
  } catch {
    return undefined;
  }
}
