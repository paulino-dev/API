# Fatia 2 — Chat e agente: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pelo celular, o cliente pede no chat uma mudança de texto e um campo novo, e os vê na tela da aplicação.

**Architecture:** Um serviço Node (`agente/`) roda em cada VM com o Claude Agent SDK. O agente mexe só num rascunho do código; uma ferramenta dele compila, publica na aplicação e confere que ela responde. A plataforma conversa com o serviço por HTTP na rede das salas, guarda a conversa em `dados/` e a entrega à tela por uma única conexão de eventos (SSE).

**Tech Stack:** O da fatia 1. Só na VM: `@anthropic-ai/claude-agent-sdk` 0.3.358, `zod` 4, `playwright-core` com o Chromium sem janela. A plataforma continua sem dependência de produção.

**Spec:** `docs/superpowers/specs/2026-12-24-area-de-prototipacao-interativa-design.md` (seções 5.3, 5.5, 5.6, 5.7, 7 e a fatia 2 da seção 8).

## O que a prova técnica mostrou (24/12/2026)

Pedidos equivalentes, na VM real, com `claude-opus-5-6` e a máquina carregada. Uma execução de cada; o campo novo da segunda coluna foi outro, também de texto opcional, e o rascunho já estava compilado:

| Pedido | Direto no código, rodando os testes do projeto | Rascunho e publicação, sem testes |
|---|---|---|
| Trocar um título | 284 s, US$ 0,19 | 39 s, US$ 0,09 |
| Campo novo, com migration | 601 s, US$ 1,01 | 119 s, US$ 0,31 |
| Renomear o campo | — | 30 s, US$ 0,04 |

- A interrupção (`q.interrupt()`) responde na hora, mas o iterador de `query()` **lança** depois do resultado `error_during_execution`. Retomar a conversa com `resume` depois disso **ainda não foi provado**: é o Step 4 da Task 4.
- O hot reload aplica o código de um campo novo **sem** aplicar a migration: a publicação precisa reiniciar a aplicação quando há migration.
- Erro de compilação não derruba a aplicação nem aparece no log do `dotnet watch`: quem compila e lê o erro é a publicação.
- A primeira compilação do rascunho leva 83 s; as seguintes, de 9 a 25 s. Ela precisa vir na imagem base.

## Global Constraints

- Valem todas as da fatia 1, em especial: tudo em português, com acentuação correta; plataforma só sob `/_plataforma/`; a chave do GitHub nunca entra na VM; nenhum dado real numa sala; **repositório público**: nunca versionar `.env`, `config/projeto.json`, segredos, nem código ou dados do projeto privado, inclusive nomes de tabelas e colunas.
- A chave da Anthropic vem de `ANTHROPIC_API_KEY`, no `.env`. Entra na VM só em `/etc/api-agente.env`, do root, com permissão 600. Nunca em argumento de processo, log, evento ou resposta.
- Modelo `claude-opus-5-6` e teto de US$ 10 por sala; os dois configuráveis em `config/projeto.json` (`modelo`, `tetoPorSalaUsd`).
- A conversa é sobre a solução: telas, campos, fluxos e regras. Nem o agente nem a tela mostram ao cliente nomes de arquivos, comandos, código ou erros técnicos.
- O agente não roda nem escreve testes do projeto do cliente e não faz commit; quem faz é a publicação.
- Testes automáticos nunca chamam a API da Anthropic. Passos **[workstation]** usam o Incus, e os marcados **[gasta a chave]** têm teto de US$ 2 cada.
- `git push` da branch `feat/fatia-2-chat-e-agente` ao fim de cada tarefa. A `main` só muda com aprovação do dono do produto.

## Review Focus

1. **A conexão do celular cai no meio de um pedido:** o trabalho continua, e a tela, ao voltar, mostra o que perdeu, sem repetir nem pular mensagem. Testes nas Tasks 5 e 6.
2. **A mudança publicada derruba a aplicação:** ela volta sozinha à versão anterior e o agente é avisado. Teste na Task 3.
3. **O cliente manda outra mensagem, ou aperta "Parar", durante um pedido:** a segunda mensagem é recusada com aviso, sem perder o texto digitado; "Parar" descarta o que não foi publicado. Testes nas Tasks 4 e 6.
4. **O teto da sala acaba, ou a chave é recusada:** o chat diz isso em linguagem simples, e a aplicação continua utilizável. Teste na Task 4.
5. **Desfazer uma mudança que criou um campo no banco:** o banco volta antes do código, e a aplicação sobe. Teste na Task 3 e na VM na Task 8.

---

## Estrutura de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `agente/package.json` | Dependências do serviço, com versões fixas e `package-lock.json` |
| `agente/src/protocolo.ts` | Tipos dos eventos e pedidos; a plataforma importa só os tipos |
| `agente/src/publicacao.ts` | Compilar, publicar, reiniciar, desfazer e descartar o rascunho |
| `agente/src/conversa.ts` | Um pedido por vez no SDK, custo, teto, interrupção e retomada |
| `agente/src/instrucoes.ts` | Texto de instruções do agente |
| `agente/src/ferramentas.ts`, `agente/src/captura.ts` | Ferramentas do agente e navegador sem janela |
| `agente/src/servidor.ts`, `agente/src/principal.ts` | HTTP do serviço e ponto de entrada |
| `src/chat/cliente-do-agente.ts` | Fala com o serviço da VM |
| `src/chat/historico.ts` | Conversa de cada sala em `dados/salas/<id>/eventos.jsonl` |
| `src/chat/chat.ts` | Une os dois e distribui os eventos às telas |
| `src/limite-de-tentativas.ts` | Limite de tentativas no login |
| `public/chat.js`, `public/chat-estado.js` | Tela do chat e sua lógica pura |
| `src/salas/*`, `src/receita.ts`, `src/config.ts`, `src/servidor.ts`, `src/principal.ts`, `public/sala.*` | Mudanças descritas nas tarefas |

O serviço roda com o Node 24 da VM, que executa TypeScript apagável direto: nada de `enum`, `namespace` nem parâmetros-propriedade em `agente/src`, e imports com extensão `.ts`. O `tsconfig.json` ganha `agente` no `include`, `allowImportingTsExtensions` e `erasableSyntaxOnly` só para essa pasta (um `agente/tsconfig.json`); `npm run tipos` confere os dois. Os testes ficam em `tests/agente/` e rodam no mesmo `npm test`.

---

### Task 1: Receita, configuração e imagem base aquecida

**Files:** Modify `src/receita.ts`, `src/config.ts`, `src/salas/imagem-base.ts`, `src/cli/imagem-base.ts`, `src/salas/gerente-incus.ts`, `receitas/atividades-juridicas.json`, `config/projeto.exemplo.json`, `.env.exemplo`, `infra/README.md`; os testes correspondentes.

**Interfaces — Produces:**
```ts
// src/receita.ts, acrescentado a Receita
aquecimento: string[];            // comandos do usuário sala, em /srv/projeto, na imagem base, depois do código
agente: {
  compilar: string;               // roda em /srv/rascunho; código diferente de 0 = não compila
  reiniciarQuando: string;        // expressão regular sobre os caminhos alterados
  desfazerBanco: string;          // roda em /srv/rascunho antes de desfazer; recebe COMMIT_ANTERIOR no ambiente
  instrucoes: string;             // o que só vale para este projeto
};
// src/config.ts
interface Configuracao { /* ... */ chaveDaAnthropic: string }          // ANTHROPIC_API_KEY, obrigatória
interface Projeto { /* ... */ modelo: string; tetoPorSalaUsd: number } // padrões 'claude-opus-5-6' e 10
// src/salas/imagem-base.ts
construirImagemBase(incus, projetoId, receita, obterCodigo: () => Promise<CodigoObtido>, aoAvancar?)
export const COMANDO_DE_ATUALIZACAO: string; // usado pela imagem base e pelo gerente
```

- [ ] **Step 1: Testes de receita e configuração.** Receita sem `aquecimento` ou sem qualquer campo de `agente` é recusada citando o campo (`agente.compilar`); `reiniciarQuando` que não é expressão regular válida é recusada; `tetoPorSalaUsd` 0, negativo ou texto é recusado; sem `modelo` e teto, valem os padrões; sem `ANTHROPIC_API_KEY`, o erro cita só o nome da variável. Ver falhar, implementar, ver passar.
- [ ] **Step 2: Testes da imagem base** (executor falso). A ordem é: preparo → pasta `/srv` → envio do pacote → extração em `/srv/projeto` → `git worktree add -b rascunho /srv/rascunho` → cada comando de `aquecimento` como `sala` → limpeza → parada → snapshot. O pacote local é apagado mesmo quando um passo falha.
- [ ] **Step 3: Testes da atualização do código no gerente.** Na sala, o pacote é extraído em `/srv/chegada`, e `/srv/projeto` e `/srv/rascunho` recebem `git reset --hard` para o commit que chegou, com `git clean -fd` (sem `-x`, para manter `bin` e `obj`), e `/srv/chegada` é removida. Assim só os arquivos que mudaram ganham data nova, e a compilação aproveita a da imagem. Um commit da imagem que não existe mais no repositório não atrapalha. Cobrir com um teste que usa `git` de verdade em pastas temporárias: arquivo igual mantém a data, arquivo mudado muda, arquivo removido some, `obj/` fica.
- [ ] **Step 4: Receita real.** Ao preparo, acrescentar: Node 24 do nodejs.org em `/usr/local/node`, conferido pelo `SHASUMS256.txt`; `sala` no grupo `systemd-journal`; `/etc/sudoers.d/api-app`, 440, com a única permissão `sala ALL=(root) NOPASSWD: /usr/bin/systemctl restart api-app`, validado com `visudo -cf`. `aquecimento`: compilar em `/srv/projeto` e em `/srv/rascunho` e `dotnet tool restore`. `agente.compilar`: `dotnet build src/AtividadesJuridicas.Web -v q`. `agente.reiniciarQuando`: `/Migrations/`. `agente.desfazerBanco`: `dotnet ef database update <última migration de COMMIT_ANTERIOR>`, com a conexão lida do `appsettings.Development.json` em tempo de execução, nunca escrita na receita.
- [ ] **Step 5 [workstation]:** `npm run imagem-base` e uma abertura de sala. Anotar os dois tempos; a etapa `aplicacao` deve cair bem abaixo dos 90 s da fatia 1. Se não cair, investigar antes de seguir.
- [ ] **Step 6: Commit.** `feat(salas): imagem base com pacotes e primeira compilação`

### Task 2: Protocolo e servidor do serviço

**Files:** Create `agente/package.json`, `agente/tsconfig.json`, `agente/src/protocolo.ts`, `agente/src/servidor.ts`, `tests/agente/servidor.test.ts`. Modify `package.json` (script `tipos`), `vitest.config.ts` se preciso.

**Interfaces — Produces:**
```ts
// agente/src/protocolo.ts
export type Situacao = 'concluido' | 'interrompido' | 'falhou' | 'teto';
export type Atividade = 'pensando' | 'alterando' | 'publicando' | 'conferindo' | 'desfazendo';
export type EventoGuardado = { n: number; quando: string } & (
  | { tipo: 'pedido'; texto: string }
  | { tipo: 'resposta'; texto: string }
  | { tipo: 'publicada' } | { tipo: 'desfeita' }
  | { tipo: 'fim'; situacao: Situacao; aviso?: string; custoUsd: number; custoDaSalaUsd: number; duracaoMs: number });
export type EventoPassageiro = { tipo: 'parcial'; texto: string } | { tipo: 'atividade'; atividade: Atividade };
export type Evento = EventoGuardado | EventoPassageiro;
// agente/src/servidor.ts
export interface ConversaDoServico {
  pedir(texto: string): 'aceito' | 'ocupado' | 'teto';
  interromper(): void;
  assinar(desde: number, receber: (evento: Evento) => void): () => void; // entrega antes os guardados com n > desde
}
export function criarServidorDoAgente(conversa: ConversaDoServico, token: string): Server;
export const PORTA_DO_AGENTE = 5190;
```

- [ ] **Step 1: Testes, com servidor de verdade em porta efêmera e conversa falsa.** `Authorization: Bearer <token>` obrigatório em tudo, comparado em tempo constante (401). `POST /pedidos {texto}`: 202, 409 quando `ocupado`, 402 quando `teto`, 400 para texto vazio ou acima de 8.000 caracteres, 413 para corpo acima de 64 KB. `POST /interromper`: 204. `GET /eventos?desde=N`: `application/x-ndjson`, um evento por linha, linha vazia a cada 15 s para manter a conexão, e a assinatura é cancelada quando o cliente sai. `GET /saude`: 200.
- [ ] **Step 2: Implementar e ver passar.** Só `node:http`.
- [ ] **Step 3: Commit.** `feat(agente): protocolo e servidor do serviço`

### Task 3: Publicação

**Files:** Create `agente/src/publicacao.ts`, `tests/agente/publicacao.test.ts`.

**Interfaces — Produces:**
```ts
export interface AmbienteDaPublicacao {
  projeto: string; rascunho: string;              // /srv/projeto e /srv/rascunho
  receita: { compilar: string; reiniciarQuando: string; desfazerBanco: string };
  executar(comando: string, opcoes: { pasta: string; ambiente?: Record<string, string>; limiteMs: number }):
    Promise<{ codigo: number; saida: string }>;
  responde(): Promise<boolean>;                   // a aplicação deu o status de prontidão
}
export type ResultadoDaPublicacao =
  | { situacao: 'publicada' } | { situacao: 'sem-mudanca' }
  | { situacao: 'nao-compila'; erros: string } | { situacao: 'nao-subiu'; registro: string; voltou: boolean };
export class Publicador {
  constructor(ambiente: AmbienteDaPublicacao);
  publicar(resumo: string): Promise<ResultadoDaPublicacao>;
  desfazer(): Promise<'desfeita' | 'nada-a-desfazer' | 'falhou' | 'fora-do-ar'>;
  descartarRascunho(): Promise<void>;
  haMudancaNaoPublicada(): Promise<boolean>;
}
```

Regras: `publicar` compila no rascunho (limite de 180 s), faz commit como `sala` com `resumo` na mensagem e leva `/srv/projeto` ao commit com `git merge --ff-only`. Se algum caminho alterado casa com `reiniciarQuando`, roda `sudo systemctl restart api-app` e espera responder por até 120 s; senão, espera 15 s e, se não responder, reinicia. Se ainda assim não subir, guarda as 40 últimas linhas do registro, desfaz e devolve `nao-subiu`. `erros` traz até 20 linhas distintas com `error`. `desfazer` só vai até o commit com que a sala abriu, gravado na referência `refs/sala/inicio`; quando a alteração casa com `reiniciarQuando`, roda `desfazerBanco` **antes** de mexer no código e, se ele falhar, não muda nada. O histórico desfeito sai da branch, para o diff da equipe ficar limpo.

- [ ] **Step 1: Testes com `git` de verdade em pasta temporária** e `executar` que simula só a compilação, o `systemctl` e `desfazerBanco`: publica mudança simples sem reiniciar; publica migration com reinício; não compila → `/srv/projeto` intacto e rascunho preservado; não sobe → os dois voltam ao commit anterior e o banco é desfeito antes; sem mudança; desfazer duas vezes, de trás para frente; desfazer no início → `nada-a-desfazer`; `desfazerBanco` falha → nada muda; descartar remove arquivo novo e alterado, mas mantém `obj/` ignorado.
- [ ] **Step 2: Implementar e ver passar.**
- [ ] **Step 3: Commit.** `feat(agente): publicação com volta automática`

### Task 4: Conversa e ferramentas

**Files:** Create `agente/src/conversa.ts`, `agente/src/instrucoes.ts`, `agente/src/ferramentas.ts`, `agente/src/captura.ts`, `agente/src/principal.ts`, `tests/agente/conversa.test.ts`, `tests/agente/ferramentas.test.ts`.

**Interfaces — Consumes:** `ConversaDoServico`, `Publicador`. **Produces:**
```ts
export interface OpcoesDaConversa {
  consultar: typeof query;                        // do SDK; falso nos testes
  publicador: Publicador; ferramentas: McpSdkServerConfigWithInstance;
  modelo: string; tetoUsd: number; pastaDeEstado: string; // estado.json: sessão, custo e último n; eventos.jsonl
  instrucoes: string; ambiente: Record<string, string>;
}
export class Conversa implements ConversaDoServico { static abrir(opcoes: OpcoesDaConversa): Promise<Conversa> }
export function montarInstrucoes(especificas: string): string;
export function criarFerramentas(publicador: Publicador, captura: Captura, avisar: (a: Atividade) => void);
export interface Captura { tela(caminho: string, largura: 'computador' | 'celular'): Promise<Buffer> }
```

Decisões:
- Um `query()` por pedido, com `resume` da sessão guardada; `permissionMode: 'bypassPermissions'`, `cwd: '/srv/rascunho'`, `settingSources: []`, `includePartialMessages: true`, preset `claude_code` com `append`, `maxBudgetUsd` com o que resta do teto. O custo do pedido é a diferença para o total anterior quando o SDK devolve o total da sessão; o Step 4 confirma qual dos dois ele devolve.
- `principal.ts` tira a chave do próprio ambiente e a passa só na opção `env` do SDK, para que os comandos da publicação e o navegador não a recebam.
- Ferramentas: `publicar({ resumo })`, `desfazer()`, `capturar_tela({ caminho, largura })`, `ver_registro()` (últimas 60 linhas da aplicação).
- `atividade` sai do uso das ferramentas: ler ou buscar → `pensando`; editar ou shell → `alterando`; as próprias, conforme o nome.
- Ao terminar com mudança não publicada, o serviço pede uma única vez ao agente que publique ou descarte; se ainda sobrar, descarta e põe o `aviso` "Parte da mudança não ficou pronta e foi descartada.". Interromper também descarta.
- Falhas viram avisos fixos em português: teto ("Esta sala chegou ao limite de gasto. Fale com a equipe para continuar."), chave recusada ou sem crédito ("O agente está indisponível. A equipe precisa conferir a configuração."), demais ("Não consegui terminar este pedido. Tente de novo."). O detalhe técnico vai só para o log do serviço, sem a chave.
- As instruções cobrem: a regra da conversa (seção 5.5 do desenho, incluindo a resposta a perguntas técnicas); trabalhar só no rascunho; `publicar` como único caminho até a tela; não rodar nem escrever testes; perguntar antes só quando houver dúvida real; simular integração externa e dizer que é simulação; conferir com `capturar_tela` mudanças visuais ou de formulário; resposta final curta, dizendo o que mudou e onde ver.
- `captura.ts` usa o Chromium sem janela, com login pelo usuário de demonstração (`/srv/agente-dados/demonstracao.json`, quando existir), e reaproveita a sessão.

- [ ] **Step 1: Testes da conversa com `consultar` falso.** Eventos na ordem `pedido` → … → `resposta` → `fim`, com `n` crescente e sem buracos; `parcial` e `atividade` não são guardados; segundo pedido durante o primeiro → `ocupado`; interromper → `fim` `interrompido` e rascunho descartado, mesmo com o iterador lançando; o pedido seguinte usa `resume`; o custo soma e o teto bloqueia o próximo pedido; chave recusada → `falhou` com o aviso fixo, e nenhum evento contém a chave nem o texto do erro; reabrir a conversa do disco mantém `n`, custo e sessão; mudança sem publicar gera um único pedido extra.
- [ ] **Step 2: Testes das ferramentas.** `publicar` devolve ao agente os erros de compilação; `nao-subiu` devolve o registro e diz que a versão anterior voltou; `publicada` e `desfeita` geram evento.
- [ ] **Step 3: Implementar e ver passar.**
- [ ] **Step 4 [workstation] [gasta a chave]:** numa sala, rodar o serviço à mão com dois pedidos, uma interrupção e uma retomada. Conferir custo na retomada, `maxBudgetUsd`, captura de tela e que `ps`, log e eventos não mostram a chave.
- [ ] **Step 5: Commit.** `feat(agente): conversa, instruções e ferramentas`

### Task 5: Serviço na sala e chat na plataforma

**Files:** Create `src/chat/cliente-do-agente.ts`, `src/chat/historico.ts`, `src/chat/chat.ts`, `src/limite-de-tentativas.ts` e testes. Modify `src/salas/gerente.ts`, `src/salas/gerente-incus.ts`, `src/salas/imagem-base.ts`, `src/servidor.ts`, `src/principal.ts`.

**Interfaces — Produces:**
```ts
export function tokenDoAgente(senha: string, salaId: string): string; // HMAC-SHA256 em hexadecimal de `agente:<salaId>`
export class Chat {
  constructor(d: { pastaDeDados: string; conectar: (sala: Sala, endereco: Endereco) => ClienteDoAgente });
  pedir(sala: Sala, endereco: Endereco, texto: string): Promise<'aceito' | 'ocupado' | 'teto' | 'indisponivel'>;
  interromper(sala: Sala, endereco: Endereco): Promise<void>;
  assinar(sala: Sala, endereco: Endereco, desde: number, receber: (e: Evento) => void): () => void;
  encerrar(salaId: string): void;
}
export class LimiteDeTentativas { constructor(maximo = 10, janelaMs = 300_000, agora?: () => number);
  bloqueado(origem: string): boolean; falhou(origem: string): void; acertou(origem: string): void }
```

Decisões:
- Imagem base: `agente/` vai para `/srv/agente` (do root, só leitura para `sala`), com `npm ci --omit=dev` (mantendo as dependências opcionais, que trazem o executável do SDK) e o Chromium do Playwright com as bibliotecas dele. A plataforma envia a versão atual de `agente/src` a cada sala, para mudanças no serviço não exigirem refazer a imagem.
- Depois da etapa `aplicacao`, o gerente envia `/etc/api-agente.env` (chave, token, modelo, teto e receita do agente) a partir de um arquivo temporário 600, apagado em seguida, e inicia a unidade `api-agente` como `sala`, com `Restart=on-failure`. Falha do agente não derruba a sala: o chat mostra "indisponível".
- A plataforma é quem guarda: mantém uma assinatura por sala enquanto ela está pronta, retoma do último `n` e grava cada evento guardado uma única vez. Ao encerrar a sala, a conversa fica em `dados/`.
- Rotas, sob `/_plataforma/`: `GET api/sala/chat/eventos` em SSE, com `id: n` nos guardados, `Last-Event-ID` ou `?desde=` para retomar, e comentário a cada 20 s; `POST api/sala/chat {texto}` → 202, 409, 402, 503; `POST api/sala/chat/interromper` → 204. Mesma proteção de origem das outras rotas de mudança.
- Limite de tentativas: 10 falhas em 5 minutos por origem → 429 com `Retry-After`, também no upgrade de WebSocket. A origem é o último endereço de `X-Forwarded-For`, que o ngrok acrescenta, ou o da conexão. A primeira visita do navegador, sem `Authorization`, não conta como falha.

- [ ] **Step 1: Testes do histórico e do chat** com um serviço falso de verdade em porta efêmera: queda da conexão com o serviço → retoma do último `n`, sem repetir; duas telas recebem o mesmo; tela que reconecta com `desde` recebe só o que faltou; linha cortada no fim do arquivo é ignorada; plataforma reiniciada continua do ponto certo.
- [ ] **Step 2: Testes das rotas**, do limite de tentativas (inclusive login certo depois de 9 falhas zera a conta) e de que o SSE termina quando o navegador sai.
- [ ] **Step 3: Testes do gerente:** ordem dos passos; a chave e o token não aparecem em nenhum argumento registrado pelo executor falso; falha ao iniciar o agente deixa a sala `pronta`; o arquivo temporário é apagado mesmo na falha.
- [ ] **Step 4: Implementar e ver passar.**
- [ ] **Step 5: Commit.** `feat(chat): conversa entre a tela e o agente da sala`

### Task 6: Tela do chat

**Files:** Create `public/chat.js`, `public/chat-estado.js`, `tests/public/chat-estado.test.ts`. Modify `public/sala.html`, `public/sala.js`.

**Interfaces — Produces:** `reduzir(estado, evento)` e `estadoInicial()` em `chat-estado.js`, puras: lista de mensagens, texto parcial, atividade, ocupado, aviso, gasto da sala e último `n`.

Decisões: no computador, o chat ocupa a coluna da esquerda, abaixo da identificação; abaixo de 760 px, dois botões alternam "Conversa" e "Aplicação", e o botão da aplicação ganha um sinal quando uma mudança é publicada. O iframe nunca é recriado ao alternar. `Enter` envia no computador, `Shift+Enter` quebra linha; no celular, só o botão envia. Durante um pedido, "Enviar" vira "Parar", e a pessoa pode continuar digitando. A lista acompanha o fim só se já estava no fim. O texto do agente entra como texto, nunca como HTML; só parágrafos, listas e negrito são formatados, criando elementos. Rótulos: "Pensando…", "Preparando a mudança…", "Colocando na tela…", "Conferindo…", "Desfazendo…". Depois de `publicada`, o preview recarrega se a aplicação não tiver reiniciado, avisando antes quando há formulário preenchido na tela. Sala sem mensagens mostra uma frase e dois exemplos de pedido. A frase "O chat entra na próxima etapa." sai.

- [ ] **Step 1: Testes de `reduzir`:** parcial some quando chega a resposta; evento repetido (`n` menor ou igual ao último) é ignorado; `fim` libera o envio em todas as situações; recusa por ocupado devolve o texto ao campo; reconexão não duplica.
- [ ] **Step 2: Implementar e ver passar.**
- [ ] **Step 3:** conferir com navegador sem janela e serviço falso, a 1366×820 e 390×844, com capturas: vazio, em andamento, longo, erro e teto. Conferir teclado, foco e leitor de tela (`aria-live` só no que é novo).
- [ ] **Step 4: Commit.** `feat(sala): conversa com o agente`

### Task 7: Dados fictícios

**Files:** Modify `src/receita.ts`, `src/config.ts`, `src/salas/gerente.ts` (etapa `dados`), `src/salas/gerente-incus.ts`, `public/sala.js`, `receitas/atividades-juridicas.json`, `.gitignore`, `config/projeto.exemplo.json`. Create `config/dados-ficticios.sql` e `config/demonstracao.json` (**os dois ignorados pelo git**) e `config/demonstracao.exemplo.json`.

**Interfaces — Produces:** `receita.aplicarDados?: string` (roda como `sala` em `/srv/projeto`, com o script em `/srv/dados-ficticios.sql`); `projeto.dadosFicticios?` e `projeto.demonstracao?` (caminhos); `demonstracao.json`: `{ entrar: { caminho, campoUsuario, campoSenha, botao }, usuarios: [{ perfil, usuario, senha }] }`.

- [ ] **Step 1: Ignorar antes de criar.** Os dois arquivos entram no `.gitignore` e `git check-ignore` confirma, num commit próprio, antes de existirem.
- [ ] **Step 2: Testes:** a etapa `dados` vem depois de `aplicacao` e antes de o agente iniciar; sem script, é pulada; script que falha deixa a sala `falhou`, com motivo; arquivo configurado que não existe é recusado na subida.
- [ ] **Step 3: Script fictício.** Um usuário por perfil, com a mesma senha do administrador de desenvolvimento (o script copia o resumo já gravado, sem trazer senha nem resumo no arquivo); cerca de 10 clientes, 15 processos, 30 atividades em situações variadas e 10 eventos, com datas relativas ao dia. Nomes e documentos claramente inventados, com dígitos verificadores válidos. Tudo numa transação.
- [ ] **Step 4: Tela.** Na sala pronta, "Entrar como" lista os perfis com usuário e senha para copiar.
- [ ] **Step 5 [workstation]:** abrir uma sala, entrar com cada perfil e percorrer as telas principais sem erro.
- [ ] **Step 6: Commit.** `feat(salas): dados fictícios e usuários de demonstração`

### Task 8: Ponta a ponta, medições e operação

**Files:** Create `docs/medicoes/fatia-2.md`. Modify `infra/README.md`, `CLAUDE.md`.

- [ ] **Step 1 [workstation]:** refazer a imagem base; três aberturas medidas por etapa.
- [ ] **Step 2 [workstation] [gasta a chave]:** dez pedidos pela tela, numa mesma sala: dois de texto, dois de campo novo, um de validação, um de layout, um ambíguo, uma pergunta técnica, um de integração externa e um "desfaça" de campo novo. Anotar tempo, custo, se ficou certo e se a resposta respeitou a regra da conversa. Teto deste passo: US$ 5.
- [ ] **Step 3 [workstation]:** provocar cada item do Review Focus na sala real, inclusive derrubar a conexão no meio de um pedido e reiniciar a plataforma.
- [ ] **Step 4:** registrar as medições, com o custo por pedido e por sala, e completar o README: chave, teto, log do agente (`journalctl -u api-agente`), onde fica a conversa e quando refazer a imagem.
- [ ] **Step 5: Commit** `docs(fatia-2): medições e operação`, e revisão final da branch.
- [ ] **Step 6: Teste do dono do produto pelo celular**, em 4G: uma mudança de texto e um campo novo. **É o critério de pronto da fatia** e a base da decisão de viabilidade.
