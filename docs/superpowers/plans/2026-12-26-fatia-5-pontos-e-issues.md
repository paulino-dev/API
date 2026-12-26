# Fatia 5 — Pontos definidos e issues: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O que o cliente combina na sala vira uma lista de pontos, que ele revisa e envia, e cada ponto vira uma issue no repositório do projeto.

**Architecture:** O agente registra operações (mudança publicada, desfeita, ponto registrado, alterado, removido) num arquivo da VM. A plataforma as busca, confere e aplica no banco, que é a única lista que vale, e a devolve ao agente em cada pedido. O envio grava os pontos numa fila; um trabalhador cria as issues pela API do GitHub e anexa as imagens com o `gh`.

**Tech Stack:** O das fatias anteriores, sem dependência nova no `package.json`. O `gh` (2.103 ou mais novo) passa a ser usado na workstation, só para anexar imagens; sem ele, tudo o mais funciona.

**Spec:** `docs/superpowers/specs/2026-12-26-fatia-5-pontos-e-issues-design.md`, sobre `docs/superpowers/specs/2026-12-24-area-de-prototipacao-interativa-design.md`.

## Global Constraints

- Valem todas as das fatias 1 a 4, em especial: tudo em português, com acentuação correta; **repositório público**: nunca versionar `.env`, `config/projeto.json`, segredos, nem código, nome ou dados de projeto privado.
- **A chave do GitHub e a da Anthropic nunca entram na VM.** Nenhuma chave nem segredo de teste aparece em argumento de processo, log, evento, mensagem de erro, anotação, ponto ou resposta da API.
- O que vem da VM é conteúdo não confiável: tamanho limitado, formato conferido, nada executado na workstation.
- Só quem abriu a sala edita na tela e envia os pontos dela. O serviço da VM não tem como pedir um envio.
- Limites: 50 pontos por sala; título de 120 caracteres, descrição de 4.000 e frase de 1.000; até 3 telas por publicação; imagem PNG de até 5 MB; 200 mudanças com imagem por sala.
- Aviso fixo, igual em toda tela: "A equipe analisa cada solicitação antes de implementar, para validar a melhor solução. Se tiver uma alternativa, ela entra em contato com você."
- Situações para o cliente: "enviado", "na fila para a equipe", "não foi possível enviar; fale com a equipe". Ele nunca vê número nem link de issue, nem motivo técnico.
- A plataforma não edita o texto, não comenta nem fecha issue, com uma exceção: anexar as imagens da própria issue que acabou de criar.
- Testes automáticos nunca chamam a Anthropic nem o GitHub. Passos **[GitHub]** criam issue de verdade e exigem o aval do dono, com o repositório que ele indicar. Passos **[gasta a chave]** têm teto de US$ 2 cada.
- Migração nova: a 012. `git push` da branch `feat/fatia-5-pontos-e-issues` ao fim de cada tarefa. A `main` só muda com aprovação do dono do produto.
- Encerrar só processos que a própria tarefa iniciou, pelo PID anotado, nunca por nome. Avisar o dono antes de reiniciar a plataforma que ele usa.

## Review Focus

1. **A plataforma cai, ou a resposta do GitHub se perde, depois de a issue ser criada:** ao voltar, nenhuma issue se repete. Testes nas Tasks 5 e 6.
2. **O cliente desfaz uma mudança com o ponto dela na fila, ou cancela no instante em que a issue começa a ser criada:** ou não há issue, ou o ponto consta como enviado; nunca os dois. Testes nas Tasks 3 e 6.
3. **O cliente escreve `@fulano`, `closes #1`, um link ou HTML no pedido:** ninguém é notificado, nenhuma issue é citada ou fechada, e o texto continua legível. Testes na Task 5.
4. **A lista muda entre a revisão e o envio, ou há duas abas abertas:** nada é enviado sem ter sido visto; a tela pede para conferir de novo. Testes nas Tasks 3 e 4.
5. **Uma captura falha ou demora:** a publicação acontece do mesmo jeito, e o ponto fica sem a imagem. Testes na Task 2.

## Decisões deste plano

- **Um arquivo só de operações na VM, `pontos.jsonl`**, com número crescente, como o das anotações. O cursor da plataforma muda na mesma transação que as operações: nada se repete.
- **Os números de mudança e de ponto nascem na VM**, porque o agente precisa deles na hora. Os pontos que a tela cria usam o próximo número do banco, que vai para a VM no pedido seguinte. Não há conflito: a tela só mexe na lista com o agente parado.
- **As imagens são buscadas antes de a operação ser aplicada.** Se a busca falhar, a operação inteira é tentada de novo.
- **A situação `criando`** existe só no banco: é gravada antes de chamar o GitHub, e é o que separa "ainda dá para cancelar" de "pode já existir". Um ponto que ficou nela é procurado no GitHub, pela marca, antes de qualquer nova tentativa.
- **A issue sempre diz que as imagens também estão na administração**, com a sala e o número do ponto. Assim, o texto é verdadeiro com ou sem anexo.
- **Mudança de um ponto removido não volta como "fora da lista":** o cliente já decidiu sobre ela.

---

## Estrutura de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `agente/src/pontos.ts` | `pontos.jsonl`: operações, números, conferência da frase |
| `agente/src/imagens.ts` | Captura das telas de uma publicação e os arquivos delas |
| `agente/src/ferramentas-dos-pontos.ts` | `registrar_ponto`, `alterar_ponto`, `remover_ponto`, `ver_pontos` |
| `src/salas/busca-na-sala.ts` | O laço de busca com espera e repetição, comum a anotações e pontos |
| `src/pontos/pontos.ts` | A lista no banco: receber, incluir, editar, remover, enviar, cancelar |
| `src/pontos/imagens.ts` | Conferir, guardar e abrir as imagens em `dados/salas/<id>/pontos/` |
| `src/pontos/texto-da-issue.ts` | Título e corpo da issue, com o texto neutralizado |
| `src/pontos/fila.ts` | Quando criar cada issue, repetição, retomada na subida |
| `src/github/issues.ts` | Criar, procurar pela marca, conferir permissão, anexar imagens |
| `src/rotas/pontos.ts` | Rotas da sala e das imagens |
| `public/pontos.js`, `public/pontos-estado.js` | A linha, a revisão e o envio; a parte sem DOM, testável |
| `public/admin-pontos.js` | A lista na aba Salas |

---

### Task 1: Teste com o GitHub de verdade **[GitHub]**

Só esta tarefa espera o dono; as Tasks 2 a 4 não dependem dela. Nenhum código do produto.

**Files:** Create `docs/medicoes/fatia-5.md` (a primeira seção, sem nome de repositório, projeto ou domínio). O roteiro fica no scratchpad, fora do git.

- [ ] **Step 1: Pedir ao dono** o repositório de teste, a permissão *Issues: Read and write* na chave dele e o aval para criar até duas issues. A chave é lida do banco pela plataforma (`Projetos.acessoAoGithub`), nunca pedida no chat nem mostrada.
- [ ] **Step 2: Conferir sem criar.** Com a chave: `POST /repos/{dono}/{nome}/issues` com corpo `{}`, e anotar o status e o cabeçalho `x-accepted-github-permissions`. Esperado: 422 com a permissão, 403 ou 404 sem ela. Se der para o dono, repetir com uma chave sem Issues.
- [ ] **Step 3: Criar uma issue** com título "Teste da plataforma: pode ser apagada", uma marca `<!-- api-ponto:teste -->` no corpo e, no texto, `@​fulano` e `#​1` neutralizados com U+200B. Conferir que não houve menção nem referência, e que `GET /issues?state=all&since=…` devolve a marca, e em quanto tempo.
- [ ] **Step 4: Anexar uma imagem** com `gh issue edit <n> --attach` e, se não servir, `gh issue comment <n> --attach`, com `GH_TOKEN` no ambiente e `GH_CONFIG_DIR` numa pasta temporária vazia. Anotar código de saída, mensagem, se o corpo original ficou igual e se a imagem aparece só para quem tem acesso ao repositório.
- [ ] **Step 5: Registrar** os resultados em `docs/medicoes/fatia-5.md`: qual forma anexa, qual status prova a permissão. Se o anexo não funcionar, registrar que `anexarImagens` (Task 5) não será construída. Commit `docs(medições): o que o GitHub aceita da chave do projeto`.

### Task 2: Mudanças, imagens e pontos na VM

**Files:** Create `agente/src/pontos.ts`, `agente/src/imagens.ts`, `agente/src/ferramentas-dos-pontos.ts`, `tests/agente/{pontos,imagens,ferramentas-dos-pontos}.test.ts`. Modify `agente/src/{protocolo,publicacao,ferramentas,servidor,conversa,principal,instrucoes}.ts` e os testes deles.

**Interfaces — Produces** (em `agente/src/protocolo.ts`, que a plataforma importa):
```ts
export interface TelaDaMudanca { caminho: string; largura: 'computador' | 'celular'; antes: boolean; depois: boolean } // se há imagem
export interface ConteudoDoPonto {
  titulo: string; descricao: string; frase: string; fraseDe?: string; // quem a escreveu, se não foi quem abriu a sala
  mudancas: number[]; tela?: string; simulado?: string; reve?: number; // o número do ponto que ele revê
}
export type OperacaoDePonto = { n: number } & (
  | { tipo: 'mudanca'; numero: number; commit: string; resumo: string; pedido: string; pedidoDe?: string; telas: TelaDaMudanca[] }
  | { tipo: 'desfeita'; commit: string }
  | { tipo: 'registrar'; numero: number; conteudo: ConteudoDoPonto }
  | { tipo: 'alterar'; numero: number; conteudo: Partial<Omit<ConteudoDoPonto, 'reve'>> }
  | { tipo: 'remover'; numero: number }
);
export type SituacaoDoPonto = 'rascunho' | 'na-fila' | 'enviado' | 'impossivel';
export interface PontoParaAgente extends ConteudoDoPonto { numero: number; situacao: SituacaoDoPonto }
export interface PontosDoPedido { lista: PontoParaAgente[]; proximo: number }
// EventoPassageiro ganha { tipo: 'pontos' }; o evento 'pedido' ganha `autor?: string`
```
E mais: `Publicador.publicar(resumo, { aoVoltar?, antesDeTrocar? })`, com `{ situacao: 'publicada'; commit: string }`; `Publicador.commitPublicado(): Promise<string>`; `GET /pontos?desde=<n>`; `GET /imagens?mudanca=<numero>&tela=<posição>&momento=antes|depois` (PNG, ou 404); `POST /pedidos` com `pontos?: PontosDoPedido` e `autor?: string`; `LIMITES_DOS_PONTOS`.

- [ ] **Step 1: Testes de `pontos.ts` que falham:** os números continuam depois de reabrir o arquivo; uma linha cortada é descartada; frase que não está em nenhum pedido da sala é recusada com "A frase precisa ser um trecho do que o cliente escreveu."; a que só difere em espaços e maiúsculas passa e é guardada como o cliente a escreveu; a frase de um pedido com `autor` leva `fraseDe`; ligar mudança inexistente ou desfeita, alterar ponto enviado ou na fila e passar de 50 pontos são recusados com motivo; `reve` só aceita ponto enviado ou na fila; texto com segredo de teste é recusado; o que veio em `PontosDoPedido` substitui a lista que o agente conhecia.
- [ ] **Step 2: Implementar `pontos.ts`** no molde de `anotacoes.ts`, e ver passar.
- [ ] **Step 3: Testes da publicação e das imagens que falham:** `antesDeTrocar` roda depois de compilar e antes de o código do projeto mudar; se lançar ou passar de 45 s, a publicação segue; não roda se não compilar; `publicar` com quatro telas é recusado; o evento `publicada` sai antes da captura do "depois"; falha de captura grava `antes: false` ou `depois: false`; imagem acima de 5 MB conta como falha; depois de 200 mudanças, não há novas imagens; `desfazer` grava `desfeita` com o commit que saiu, e a resposta dele cita os pontos afetados e se sobrou mudança em cada um.
- [ ] **Step 4: Implementar.** `publicar` ganha `telas: { caminho, largura }[]` (de 0 a 3) e responde "Publicado como mudança 3. A mudança já está na tela do cliente."
- [ ] **Step 5: Servidor e conversa.** Testes: `/pontos` e `/imagens` exigem o token e conferem os parâmetros; o corpo de `/pedidos` aceita até 512 KB; `autor` chega ao evento `pedido`; cada operação nova emite `{ tipo: 'pontos' }`; pedido sem `pontos` funciona. Implementar. O preparo não ganha nada disso.
- [ ] **Step 6: Instruções**, com a seção "# Pontos definidos": as regras da seção 5.1 do desenho, uma por linha; perguntar em poucas palavras se ficou como o cliente queria; dizer numa frase que registrou; nunca enviar, e indicar "Revisar e enviar"; passar em `telas` as páginas que mudam; registrar antes da resposta final. O teste de `instrucoes.test.ts` confere cada regra.
- [ ] **Step 7: Suíte, tipos e commit** `feat(agente): registra os pontos definidos, com as mudanças e as imagens de cada um`.

### Task 3: A lista na plataforma

**Files:** Create `src/banco/migracoes/012-pontos.sql`, `src/salas/busca-na-sala.ts`, `src/pontos/{pontos,imagens}.ts`, `tests/pontos/*.test.ts`. Modify `src/conhecimento/busca.ts` (passa a usar `BuscaNaSala`, com os testes atuais sem mudança), `src/chat/{chat,cliente-do-agente,rotas}.ts`, `src/salas/salas.ts`, `src/principal.ts`.

**Interfaces:**
- Consumes: Task 2.
- Produces:
```ts
export interface PontoNaTela {
  numero: number; titulo: string; descricao: string; frase: string; fraseDe?: string; tela?: string; simulado?: string;
  situacao: SituacaoDoPonto; desfeito?: 'parte' | 'tudo'; enviadoEm?: string;
  antes?: ImagemDaTela; depois?: ImagemDaTela;
}
export interface ImagemDaTela { mudanca: number; tela: number }
export interface ListaDePontos { revisao: number; pontos: PontoNaTela[]; foraDaLista: { mudanca: number; resumo: string }[] }
export class ErroDePonto extends Error { constructor(mensagem: string, readonly status: 400 | 404 | 409) }
export class Pontos {
  receber(salaId: string, operacoes: OperacaoDePonto[]): Promise<{ recusadas: { n: number; motivo: string }[] }>;
  daSala(salaId: string): Promise<ListaDePontos>;
  paraAgente(salaId: string): Promise<PontosDoPedido>;
  incluir(salaId: string, mudanca: number, revisao: number): Promise<void>;
  editar(salaId: string, numero: number, dados: { titulo?: string; descricao?: string }, revisao: number): Promise<void>;
  remover(salaId: string, numero: number, revisao: number): Promise<void>;
  enviar(salaId: string, numeros: number[], revisao: number): Promise<void>; // para a fila
  cancelar(salaId: string, numero: number): Promise<void>;
  pendentes(salaIds: string[]): Promise<Map<string, number>>; // rascunhos e mudanças fora da lista
}
```
Tabelas: `mudancas` (chave `sala_id, numero`; commit, resumo, pedido, pedido_de, telas jsonb, desfeita) e `pontos` (chave `sala_id, numero`; `id uuid` único, para a marca; o conteúdo; `estado` em `rascunho|na-fila|criando|enviado|impossivel|removido`; `enviado_por`, `enviado_em`, `issue`, `atraso`, `tentativas`, `imagens` em `pendentes|anexadas|sem`). Em `salas`: `ultima_operacao` e `revisao_dos_pontos`.

- [ ] **Step 1: Testes de `Pontos` que falham**, com o banco de teste: as operações mudam a lista e o cursor juntos, e repeti-las não muda nada; operação malformada, com chave, segredo ou caractere invisível é recusada sem travar as seguintes, e o motivo não repete o conteúdo; "antes" é o da primeira mudança que vale com imagem daquela tela, e "depois", o da última; uma mudança desfeita de duas dá `parte`, e as duas, `tudo`; `tudo` com o ponto em `na-fila` o devolve a `rascunho`, e em `criando` não; `remover` não traz a mudança de volta a `foraDaLista`; `incluir` usa o resumo como título e descrição e o pedido, cortado em 1.000, como frase; toda ação com `revisao` antiga dá 409 com "A lista mudou. Confira de novo antes de enviar."; `enviar` recusa lista vazia e ponto que não seja rascunho; `cancelar` só vale em `na-fila`; `criando` aparece como `na-fila`.
- [ ] **Step 2: Implementar** a migração e a classe. A conferência de texto reusa `trazChaveOuSegredo` e as regras de invisíveis de `src/conhecimento/filtro.ts`, exportadas.
- [ ] **Step 3: Imagens.** Testes: só entra o que começa com a assinatura PNG e tem até 5 MB; o nome do arquivo sai de números conferidos, nunca de texto da VM; link simbólico no destino não é seguido. Implementar `guardarImagem` e `abrirImagem`.
- [ ] **Step 4: Busca.** Extrair `BuscaNaSala` e criar a dos pontos: disparada pelo evento `pontos`, em cada `fim`, ao ligar e antes de encerrar (dentro do prazo das anotações). Testes: imagem que não veio por falha de rede adia a operação; 404 conta como sem imagem; sala com o agente antigo (404 em `/pontos`) fica sem lista. Depois de aplicar, `Chat.avisarPontos(salaId)` manda `{ tipo: 'pontos' }` às telas; o evento que vem da VM não é repassado.
- [ ] **Step 5: O pedido** leva `pontos` e, se quem escreve não é quem abriu a sala, `autor` com o nome. Testes em `tests/chat`.
- [ ] **Step 6: Suíte, tipos e commit** `feat(pontos): guarda na plataforma a lista de pontos de cada sala`.

### Task 4: A revisão na sala

**Files:** Create `src/rotas/pontos.ts`, `public/pontos.js`, `public/pontos-estado.js`, `tests/rotas/pontos.test.ts`, `tests/public/pontos-estado.test.ts`. Modify `src/servidor.ts`, `src/rotas/salas.ts` (`pontosPendentes` na lista de salas), `public/{sala.html,sala.js,chat.js,inicio.js,comum.css}`, testes de página.

**Interfaces:**
- Consumes: Task 3.
- Produces, sob `/_plataforma/`: `GET api/sala/pontos?sala=` (a `ListaDePontos`, com `podeMexer: boolean`); `POST api/sala/pontos/{incluir,editar,remover,enviar,cancelar}?sala=`; `GET api/sala/pontos/imagem?sala=&mudanca=&tela=&momento=`.

- [ ] **Step 1: Testes das rotas que falham:** outra pessoa recebe 404; administrador lê e não mexe na sala de outro (403, "Só quem abriu a sala pode fazer isso."); agente trabalhando dá 409, "Espere o agente terminar."; `enviar` busca antes o que falta na VM e, se algo chegou, dá o 409 da revisão; com a sala pausada, ler, enviar e cancelar funcionam; a imagem sai com `content-type: image/png`, `x-content-type-options: nosniff` e `cache-control: private`, e a de sala encerrada só para o administrador.
- [ ] **Step 2: Implementar as rotas.**
- [ ] **Step 3: Testes de `pontos-estado.js` que falham:** a linha aparece com ponto ou mudança fora da lista e some sem nenhum dos dois; todos marcados menos os `tudo`; a marcação do cliente sobrevive a uma atualização da lista, e um ponto novo entra marcado; o botão diz "Enviar 1 ponto", "Enviar 3 pontos" ou fica desligado; os rótulos das situações são os das Global Constraints; o aviso é o texto fixo.
- [ ] **Step 4: A tela**, conforme a seção 4 do desenho: linha acima do campo de escrever, `<dialog>` da revisão, "antes" e "depois" lado a lado, ou um sob o outro no celular, imagem que abre maior ao toque, edição no lugar, confirmação do envio com o aviso. Todo texto entra por `escrever.js`/`textContent`. Teclado e leitor de tela: foco volta à linha ao fechar, e a mudança na lista é anunciada.
- [ ] **Step 5: Encerrar.** Com pendências, a confirmação da sala diz "Há 2 pontos não enviados." e oferece "Revisar e enviar"; na tela inicial e na administração, só a frase.
- [ ] **Step 6: Conferir no Chrome**, computador e 390 px, com dados de mentira: lista vazia, um ponto, vinte pontos, textos no limite, sem imagens. Olhar as capturas, e corrigir o que estiver ruim.
- [ ] **Step 7: Suíte, tipos e commit** `feat(sala): o cliente revisa e envia os pontos definidos`.

### Task 5: A issue no GitHub

**Files:** Create `src/github/issues.ts`, `src/pontos/texto-da-issue.ts`, testes. Usa os resultados da Task 1.

**Interfaces — Produces:**
```ts
export function montarIssue(ponto: PontoParaIssue): { titulo: string; corpo: string };
export function marcaDoPonto(id: string): string; // `<!-- api-ponto:<uuid> -->`
export type PermissaoDeIssues = 'cria' | 'nao-cria' | 'desconhecida';
export function conferirIssues(repositorio: string, chave: string): Promise<{ permissao: PermissaoDeIssues; publico?: boolean }>;
export function criarIssue(repositorio: string, chave: string, issue: { titulo: string; corpo: string }): Promise<number>;
export function procurarIssue(repositorio: string, chave: string, marca: string, desde: Date): Promise<number | undefined>;
export function anexarImagens(executor: Executor, repositorio: string, chave: string, issue: number, imagens: { arquivo: string; nome: string }[]): Promise<void>;
export class ErroDeIssue extends Error { constructor(mensagem: string, readonly tipo: 'passageiro' | 'depende-de-alguem' | 'incerto', readonly esperarMs?: number) }
```
`PontoParaIssue` traz o conteúdo do ponto, o nome de quem abriu a sala, a data, `codigo: { commits: string[]; branch?: string } | 'so-le' | 'desfeito' | 'sem-mudanca'` e `reveIssue?: number`.

- [ ] **Step 1: Testes de `montarIssue` que falham:** o corpo do exemplo da seção 6 do desenho, letra por letra, com a frase das imagens e a marca no fim; uma variação para cada valor de `codigo`, para simulação, para `reveIssue` e para frase escrita por alguém da equipe ("Frase de <nome>, da equipe"); frase de várias linhas fica toda na citação; `@fulano`, `#12`, `GH-12`, `dono/nome#1`, `closes #1`, `https://…`, `www.…`, `![x](y)`, `<img>` e `<!-- -->` saem neutralizados com U+200B ou entidade, e legíveis; os nomes também; corpo sempre abaixo de 65.000 caracteres.
- [ ] **Step 2: Implementar.** Só a plataforma escreve Markdown: todo texto de fora passa por `neutralizar(texto)`.
- [ ] **Step 3: Testes de `issues.ts` que falham**, com servidor HTTP falso: 201 devolve o número; 401, 403 sem limite de uso, 404, 410 e 422 são `depende-de-alguem`, cada um com um motivo que diz o que fazer ("Dê à chave a permissão Issues: Read and write."); 429, 403 com `retry-after` ou `x-ratelimit-remaining: 0` são `passageiro`, com a espera pedida; 5xx, queda e prazo de 30 s **depois** de o pedido sair são `incerto`; conexão recusada é `passageiro`; `procurarIssue` percorre as páginas desde a data, inclui as fechadas e só aceita a marca exata; redirecionamento não é seguido; a chave não aparece em erro nenhum.
- [ ] **Step 4: Implementar**, só para repositórios em `github.com`.
- [ ] **Step 5: Anexos**, se a Task 1 mostrou que funcionam. Testes com executor falso: a chave vai só em `GH_TOKEN`; `GH_CONFIG_DIR` é uma pasta temporária vazia, apagada no fim; nenhum texto do cliente vai em argumento; `gh` ausente é `depende-de-alguem`. Implementar.
- [ ] **Step 6: Suíte, tipos e commit** `feat(github): cria a issue de um ponto e anexa as imagens`.

### Task 6: A fila de envio

**Files:** Create `src/pontos/fila.ts`, `tests/pontos/fila.test.ts`. Modify `src/principal.ts`, `src/encerramento.ts`, `src/salas/espelho.ts` (`esperarEnvio(salaId, prazoMs): Promise<{ commit?: string; pendente: boolean }>`), `src/projetos/projetos.ts`, `src/rotas/administracao.ts`, `public/admin-estado.js`, a migração 012 (`projetos.permissao_de_issues`, `projetos.repositorio_publico`).

**Interfaces:**
- Consumes: Tasks 3 e 5.
- Produces: `class FilaDeIssues { iniciar(): Promise<void>; chegou(): void; retomar(projetoId: string): void; parar(): Promise<void> }`; `Pontos.tirarDaFila(salaId, numero): Promise<void>`.

- [ ] **Step 1: Testes que falham**, com relógio e GitHub falsos: uma issue por vez, com 1 s entre elas, na ordem do envio; `na-fila` vira `criando` numa só instrução SQL, e o `cancelar` simultâneo ou ganha ou recebe 409; `passageiro` volta a `na-fila` e espera 1, 5, 15 e 60 minutos, ou o que o GitHub pediu, se for mais; `incerto` fica em `criando` e procura a marca antes de criar; ao subir, os `criando` são procurados primeiro; `depende-de-alguem` para e volta com `retomar`; quem revê um ponto espera a issue dele, e segue sem citação se o envio dele foi cancelado; repositório diferente do da sala vira `impossivel`; espera até 15 s a branch, e então segue como a seção 6 do desenho; a falha dos anexos é tentada 3 vezes e nunca recria a issue; sala encerrada ou pausada não impede nada; `parar` espera a chamada em andamento.
- [ ] **Step 2: Implementar e ver passar.** `enviar` chama `chegou()`; salvar um projeto e a conferência da subida chamam `retomar`.
- [ ] **Step 3: O cadastro.** `conferirIssues` roda junto da conferência da permissão atual. Na aba Projetos: "A chave pode criar issues." / "A chave não pode criar issues: os pontos enviados esperam na fila. Dê a ela a permissão Issues: Read and write." / "Não confirmada."; e, no repositório público, "Este repositório é público: a frase e o nome do cliente ficam visíveis a qualquer pessoa.". Testes nas rotas e em `tests/public`.
- [ ] **Step 4: Suíte, tipos e commit** `feat(pontos): cada ponto enviado vira uma issue, e uma só`.

### Task 7: Na administração

**Files:** Create `public/admin-pontos.js`, testes. Modify `src/rotas/administracao.ts`, `src/salas/salas.ts` (`pontos: { total, pendentes }` nas abertas e encerradas), `public/{admin.js,admin-estado.js,admin.html}`, `infra/README.md`.

**Interfaces:** Consumes: Tasks 3 e 6. Produces: `GET api/admin/salas/:sala/pontos` (`PontoNaTela` mais `issue`, o endereço dela, `atraso`, `commits`); `POST api/admin/salas/:sala/pontos/:numero/retirada`.

- [ ] **Step 1: Testes que falham:** a lista de sala aberta e encerrada, com link da issue e motivo do atraso; retirar da fila devolve a rascunho, e 409 se a issue já começou; cliente recebe o mesmo 404 de endereço inexistente; sala sem pontos não mostra a ação.
- [ ] **Step 2: Implementar.** Na aba Salas, "Pontos (3)" abre a lista num diálogo, como a conversa.
- [ ] **Step 3: `infra/README.md`:** a permissão nova, o `gh` opcional, a fila, onde ver os atrasos, `dados/salas/<id>/pontos/` na cópia de segurança.
- [ ] **Step 4: Suíte, tipos e commit** `feat(administração): mostra os pontos de cada sala e o andamento das issues`.

### Task 8: Prova real e entrega **[workstation] [GitHub] [gasta a chave]**

- [ ] **Step 1: Pedir o aval do dono** para reiniciar a plataforma e criar as issues da prova. Antes de reiniciar, conferir que nenhuma sala tem pedido em andamento e que não há preparo.
- [ ] **Step 2: A prova**, com conta de teste própria: abrir uma sala, pedir duas mudanças, desfazer um ajuste, conferir a lista, editar um ponto, enviar os dois. Conferir no GitHub o texto, os links, as imagens e que há exatamente duas issues. Repetir um envio, reiniciando a plataforma no meio, e conferir que não há repetida.
- [ ] **Step 3: Medir** e registrar em `docs/medicoes/fatia-5.md`: tempo do envio até a issue, segundos a mais por publicação com captura, gasto a mais por conversa, pontos certos e errados do agente.
- [ ] **Step 4: Revisão da branch inteira** por um revisor novo, com o Review Focus. Corrigir o que for importante.
- [ ] **Step 5: Teste do dono.** Roteiro curto, em palavras simples. Só depois do aval dele: atualizar `CLAUDE.md` e a seção 5.10 do desenho do MVP, juntar na `main` e enviar.
