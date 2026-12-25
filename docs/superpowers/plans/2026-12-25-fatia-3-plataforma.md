# Fatia 3 — Plataforma: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O administrador cadastra projetos e clientes; cada cliente entra com o próprio login, abre a sala dele e conversa com o agente, sem que nenhuma chave entre na sala e sem passar do teto de gasto.

**Architecture:** Um PostgreSQL em contêiner guarda usuários, sessões, projetos (com as chaves cifradas) e salas. O Incus continua sendo a fonte do estado de cada VM. O agente fala com a Anthropic por um portão na plataforma, por conexões que **a plataforma** abre até a sala; o portão põe a chave do projeto, soma o gasto e recusa o que passar do teto.

**Tech Stack:** O das fatias anteriores, mais PostgreSQL 17 (`postgres:17-alpine`) e `pg` 8.23.1, a primeira dependência de produção da plataforma. Senhas, cifra e sessões usam só `node:crypto`. As telas continuam em HTML e JavaScript puros.

**Spec:** `docs/superpowers/specs/2026-12-24-area-de-prototipacao-interativa-design.md` (seções 2, 4.4, 5.2, 5.5, 5.11, 5.12, 6 e a fatia 3 da seção 8).

## O que a prova técnica mostrou (25/12/2026)

- A sala **não** alcança a workstation: a ACL recusa a conexão na hora. Abrir uma exceção enfraqueceria o isolamento e pediria `sudo`.
- O caminho inverso funciona sem mexer na rede. A plataforma abre conexões até o serviço do agente, com `Upgrade: portao`; o serviço usa cada uma como cliente HTTP, e a plataforma a entrega ao próprio servidor HTTP com `servidor.emit('connection', socket)`.
- O Agent SDK aceita `ANTHROPIC_BASE_URL=http://127.0.0.1:<porta>` com `ANTHROPIC_AUTH_TOKEN`. Um pedido com ferramenta e outro com `resume` terminaram bem. As únicas chamadas foram `POST /v1/messages?beta=true`, sem modelo auxiliar.
- O uso vem em `message_start` e, acumulado, em `message_delta`. Os preços da tabela abaixo reproduzem o custo que o SDK informou.

## Global Constraints

- Valem todas as das fatias 1 e 2, em especial: tudo em português, com acentuação correta; plataforma só sob `/_plataforma/`; nenhum dado real numa sala; **repositório público**: nunca versionar `.env`, `config/projeto.json`, segredos, nem código ou dados do projeto privado.
- **Nem a chave do GitHub nem a da Anthropic entram na VM.** Nenhuma aparece em argumento de processo, log, evento, mensagem de erro ou resposta da API; a tela de administração só diz se a chave está cadastrada e os 4 últimos caracteres.
- "A VM alcança a internet, mas não a rede local da workstation nem outra sala." A ACL, o `ufw` e o perfil do Incus não mudam nesta fatia.
- A máquina é usada para outros trabalhos: o banco é um contêiner próprio, `api-banco`, em `127.0.0.1:5471`, com volume próprio. Nenhum outro contêiner é tocado.
- Preços em US$ por milhão de tokens (entrada, saída, leitura de cache, escrita de 5 min, escrita de 1 h): `claude-opus-5-6` 4, 20, 0,20, 5, 8. `claude-haiku-5-5` 0,10, 0,50, 0,01, 0,125, 0,20 até 100 mil tokens de entrada, contando o cache, e cinco vezes isso acima. Projeto só aceita modelo que esteja na tabela.
- Prazos e limites, todos em configuração: pausa após 30 minutos sem uso; encerramento 7 dias após o último uso; 3 salas ativas ao mesmo tempo; 8 salas no total, contando as pausadas, porque a VM pausada continua ocupando memória; teto padrão de US$ 10 por sala.
- Testes automáticos nunca chamam a API da Anthropic. Passos **[workstation]** usam o Incus; os marcados **[gasta a chave]** têm teto de US$ 2 cada.
- `git push` da branch `feat/fatia-3-plataforma` ao fim de cada tarefa. A `main` só muda com aprovação do dono do produto.

## Review Focus

1. **Um cliente tenta ver ou usar a sala, a conversa ou os usuários de demonstração de outro**, trocando o id no endereço: recebe 404, como se não existisse. Testes na Task 4.
2. **A sala pausa enquanto a pessoa ainda está usando**, só navegando na aplicação, sem chat: não pode pausar. Testes na Task 6.
3. **O teto acaba no meio de um pedido, ou o cliente aperta "Parar":** o gasto da chamada interrompida é contado, o chat explica em linguagem simples, e aumentar o teto libera a mesma sala. Testes na Task 5.
4. **A plataforma reinicia com salas abertas, pausadas e um pedido em andamento:** ninguém perde o login, a sala nem a conta do gasto. Testes nas Tasks 4 e 5 e na VM na Task 9.
5. **O administrador desativa um cliente ou troca a senha dele durante o uso:** as sessões caem na próxima requisição, inclusive o WebSocket e a conexão de eventos já abertos. Testes na Task 2.

## Limite conhecido, aceito nesta fase

A aplicação da sala tem a mesma origem da plataforma (seção 4.4). O cookie da sessão não chega a ela, mas um JavaScript malicioso na aplicação poderia chamar a API da plataforma em nome de quem está olhando, inclusive de um administrador. O MVP é só da equipe; o subdomínio por sala, da produção, resolve. Por isso a API nunca devolve chave nem senha.

---

## Estrutura de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `infra/compose.yaml` | O contêiner `api-banco` |
| `src/banco/banco.ts`, `src/banco/migracoes/*.sql` | Conexão, transação e migrações em ordem |
| `src/seguranca/cifra.ts`, `src/seguranca/senha.ts` | AES-256-GCM das chaves; scrypt das senhas |
| `src/usuarios/usuarios.ts`, `src/usuarios/sessoes.ts` | Cadastro e sessões |
| `src/projetos/projetos.ts` | Projetos, chaves e vínculo de clientes |
| `src/salas/salas.ts` | Dono, acesso, capacidade, uso e prazos, sobre o `GerenteDeSalas` |
| `src/portao/portao.ts`, `src/portao/conexoes.ts`, `src/portao/precos.ts` | Portão da LLM, conexões até a sala, custo |
| `agente/src/portao.ts` | Lado da sala: porta local que usa as conexões da plataforma |
| `src/rotas/*.ts` | Rotas por assunto: sessão, salas, administração; `src/servidor.ts` fica com o despacho |
| `public/entrar.html`, `public/inicio.*`, `public/admin.*` | Telas novas |

---

### Task 1: Banco, migrações e segredos

**Files:** Create `infra/compose.yaml`, `src/banco/banco.ts`, `src/banco/migracoes/001-inicial.sql`, `src/seguranca/cifra.ts`, `src/seguranca/senha.ts`, `tests/apoio/banco-de-teste.ts`, testes. Modify `src/chat/segredo.ts` (vira `src/seguranca/segredo.ts`, com o nome do arquivo como parâmetro), `src/config.ts`, `.env.exemplo`, `package.json`.

**Interfaces — Produces:**
```ts
export interface Banco {
  consultar<T>(sql: string, parametros?: unknown[]): Promise<T[]>;
  transacao<T>(tarefa: (banco: Banco) => Promise<T>): Promise<T>;
  fechar(): Promise<void>;
}
export function abrirBanco(url: string): Promise<Banco>;      // conecta e aplica as migrações que faltam
export function criarCifra(chaveMestra: Buffer): { cifrar(texto: string): string; decifrar(cifrado: string): string };
export function resumirSenha(senha: string): Promise<string>; // scrypt, com sal e parâmetros no resultado
export function conferirSenha(senha: string, resumo: string): Promise<boolean>;
export function obterSegredo(pastaDeDados: string, nome: 'chave-mestra' | 'segredo-do-agente'): Buffer;
```

Tabelas: `usuarios` (id uuid, nome, email único sem diferenciar maiúsculas, resumo_da_senha, papel `administrador|cliente`, ativo, criado_em); `sessoes` (resumo_do_token chave primária, usuario_id, sala_ativa, vence_em); `projetos` (id de 1 a 20 caracteres `[a-z0-9-]`, nome, repositorio, branch, receita, dados_ficticios, demonstracao, modelo, teto_por_sala_usd numeric, chave_do_github, chave_da_anthropic, ativo); `clientes_do_projeto` (projeto_id, usuario_id); `salas` (id, projeto_id, usuario_id, branch, commit, criada_em, usada_em, encerrada_em, teto_usd numeric, gasto_usd numeric padrão 0).

Decisões: a chave mestra é `dados/chave-mestra` (600), criada na primeira subida; perdê-la inutiliza as chaves cadastradas, e o README diz isso. As migrações rodam sob `pg_advisory_lock`, cada uma na sua transação, registradas em `migracoes`. A URL vem de `API_BANCO`. Os testes usam o mesmo contêiner, com um esquema próprio por arquivo, apagado no fim; sem o contêiner, falham dizendo o comando que o sobe.

- [ ] **Step 1: Testes:** aplicar duas vezes não repete migração; duas subidas simultâneas aplicam uma só vez; migração com erro não deixa nada pela metade; decifrar com outra chave ou com um byte trocado lança sem mostrar o conteúdo; cifrar duas vezes o mesmo texto dá resultados diferentes; senha errada, vazia e com acento.
- [ ] **Step 2: Ver falhar, implementar e ver passar.**
- [ ] **Step 3 [workstation]:** `docker compose -f infra/compose.yaml up -d`; conferir que só `127.0.0.1:5471` escuta e que nenhum outro contêiner mudou.
- [ ] **Step 4: Commit.** `feat(banco): PostgreSQL da plataforma, migrações e cifra das chaves`

### Task 2: Login e sessões

**Files:** Create `src/usuarios/usuarios.ts`, `src/usuarios/sessoes.ts`, `src/rotas/sessao.ts`, `public/entrar.html`, `public/entrar-na-plataforma.js`, testes. Modify `src/servidor.ts`, `src/proxy/proxy.ts`, `src/limite-de-tentativas.ts`, `src/chat/sse.ts`, `src/config.ts`, `src/principal.ts`.

**Interfaces — Produces:**
```ts
export interface Usuario { id: string; nome: string; email: string; papel: 'administrador' | 'cliente'; ativo: boolean }
export class Usuarios {
  criar(d: { nome: string; email: string; senha: string; papel: Usuario['papel'] }): Promise<Usuario>;
  autenticar(email: string, senha: string): Promise<Usuario | undefined>;
  alterar(id: string, d: { nome?: string; senha?: string; ativo?: boolean }): Promise<void>; // senha nova ou desativar derruba as sessões
  listar(): Promise<Usuario[]>;
}
export interface Sessao { usuario: Usuario; salaAtiva?: string }
export class Sessoes {
  abrir(usuarioId: string): Promise<string>;                    // o token, que só o cookie guarda
  obter(token: string): Promise<Sessao | undefined>;
  ativarSala(token: string, salaId: string | undefined): Promise<void>;
  encerrar(token: string): Promise<void>;
  aoCair(token: string, avisar: () => void): () => void;        // para WebSocket e SSE abertos
}
```

Decisões:
- Cookie `plataforma_sessao`: 32 bytes aleatórios, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` quando o pedido chegou por HTTPS. No banco fica só o SHA-256. Vale 7 dias, renovados no uso, com no máximo uma gravação por hora.
- O login do navegador (Basic) sai por completo. Sem sessão: página → 302 para `/_plataforma/entrar.html?volta=<caminho>`; API, WebSocket e o resto → 401. `volta` só aceita caminho iniciado por uma única barra.
- O proxy tira `plataforma_sessao` do `Cookie` que vai à aplicação e descarta um `Set-Cookie` com esse nome vindo dela; os outros cookies passam sem mudança. `Authorization` passa a ser repassado, porque deixou de ser da plataforma, menos o esquema `Basic`: um navegador que entrou pelo login antigo ainda manda a senha sozinho.
- Limite: 10 falhas em 5 minutos por origem e, à parte, por e-mail. A origem IPv6 conta pelo prefixo /64. E-mail inexistente gasta o mesmo tempo de uma senha errada, e a mensagem é a mesma: "E-mail ou senha incorretos.".
- Senha de 10 a 200 caracteres. Não há redefinição por e-mail: o administrador define outra.
- Primeira subida, sem nenhum usuário: cria o administrador com `API_USUARIO` (um e-mail) e `API_SENHA`, a pedido do dono do produto. Depois, as duas são ignoradas e podem sair do `.env`.

- [ ] **Step 1: Testes** de usuários e sessões: e-mail com maiúsculas; e-mail repetido; sessão vencida; desativar e trocar a senha derrubam as sessões e chamam `aoCair`; o banco não contém o token.
- [ ] **Step 2: Testes do servidor:** sem sessão, cada tipo de pedido recebe o que está acima; `volta` com `//fora.com`, `/\fora.com` e endereço absoluto cai no início; o cookie não chega à aplicação, e os dela chegam intactos; WebSocket e SSE abertos se encerram quando a sessão cai; limites por origem, por e-mail e por /64.
- [ ] **Step 3: Implementar e ver passar.** Conferir a tela de entrada a 390×844 e 1366×820, inclusive com gerenciador de senhas (`autocomplete="username"` e `"current-password"`).
- [ ] **Step 4: Commit.** `feat(usuarios): login com sessão no lugar do login do navegador`

### Task 3: Projetos no banco

**Files:** Create `src/projetos/projetos.ts`, `src/portao/precos.ts`, `src/cli/importar-projeto.ts`, testes. Modify `src/config.ts`, `src/cli/imagem-base.ts`, `src/principal.ts`, `infra/README.md`, `package.json`.

**Interfaces — Consumes:** `Banco`, `criarCifra`. **Produces:**
```ts
// O tipo `Projeto` de src/config.ts muda para cá, com os mesmos campos, mais `ativo: boolean`.
export interface ProjetoParaAdmin extends Projeto { chaves: { github?: string; anthropic?: string } } // "…ab12"
export class Projetos {
  criar(d: DadosDoProjeto): Promise<Projeto>;
  alterar(id: string, d: Partial<DadosDoProjeto>): Promise<Projeto>;   // chave omitida continua a mesma
  obter(id: string): Promise<Projeto | undefined>;
  listar(): Promise<ProjetoParaAdmin[]>;
  chaves(id: string): Promise<{ github: string; anthropic: string }>;  // só para o código e o portão
  vincular(id: string, usuarioId: string): Promise<void>; desvincular(id: string, usuarioId: string): Promise<void>;
  doUsuario(usuario: Usuario): Promise<Projeto[]>;                     // administrador: todos os ativos
}
// src/portao/precos.ts; nasce aqui porque o cadastro confere o modelo
export interface Uso { entrada: number; saida: number; leituraDeCache: number; escrita5m: number; escrita1h: number }
export function custoUsd(modelo: string, uso: Uso): number;       // lança para modelo fora da tabela
export function modeloTemPreco(modelo: string): boolean;
```

Decisões: o id não muda depois de criado, porque entra no nome da VM e da imagem. `receita` é um dos arquivos de `receitas/*.json`; os caminhos de dados fictícios e demonstração são arquivos locais, relativos à raiz, dentro de `config/`. Não há tela para montar receita (seção 5.3). `npm run importar-projeto` lê `config/projeto.json`, `GITHUB_TOKEN` e `ANTHROPIC_API_KEY`, grava o projeto e diz que as três fontes podem ser apagadas; se o projeto já existe, não altera nada e avisa. `npm run imagem-base -- <id>` passa a receber o projeto.

- [ ] **Step 1: Testes:** as chaves estão cifradas na tabela; `listar` nunca traz a chave; alterar sem chave a mantém; modelo fora da tabela de preços, teto não positivo, receita inexistente e caminho com `..` são recusados com o nome do campo; importar duas vezes; cliente vê só os projetos dele, e nenhum inativo. De `precos.ts`, com os números da prova: 4 de entrada, 82 de saída, 2.313 lidos do cache e 2.429 escritos (5 min), em `claude-opus-5-6`, custam US$ 0,0142636; haiku com 100.000 e 100.001 tokens de entrada.
- [ ] **Step 2: Ver falhar, implementar e ver passar.**
- [ ] **Step 3: Commit.** `feat(projetos): cadastro com chaves cifradas e importação do projeto atual`

### Task 4: Várias salas, cada uma com seu dono

**Files:** Create `src/salas/salas.ts`, `src/rotas/salas.ts`, testes. Modify `src/salas/gerente.ts`, `src/salas/gerente-incus.ts`, `src/salas/configuracao-da-sala.ts`, `src/servidor.ts`, `src/chat/rotas.ts`, `src/principal.ts`, `public/sala.js`.

**Interfaces — Produces:**
```ts
// GerenteDeSalas: `criar` recebe o projeto; as demais operações acham o projeto pela configuração da instância.
criar(projeto: Projeto): Promise<Sala>;
export interface SalaDoUsuario extends Sala {
  projetoNome: string; donoNome: string; usadaEm: string; tetoUsd: number; gastoUsd: number;
}
export class Salas {
  abrir(usuario: Usuario, projetoId: string): Promise<SalaDoUsuario>;   // lança ErroDeCapacidade ou ErroDeAcesso
  obter(usuario: Usuario, id: string): Promise<SalaDoUsuario | undefined>; // undefined também se não for dela
  listar(usuario: Usuario): Promise<SalaDoUsuario[]>;                   // administrador: todas
  encerrar(usuario: Usuario, id: string): Promise<void>;
}
```
Rotas: `GET`/`POST api/salas`, `DELETE api/salas/<id>`, `POST api/salas/<id>/entrar` (torna a sala ativa na sessão). `api/sala`, `api/sala/saude`, `api/sala/demonstracao` e as do chat passam a valer para a sala ativa da sessão; continuam exigindo `?sala=` onde já exigiam.

Decisões:
- O Incus diz o estado e as etapas; o banco diz dono, projeto, teto, gasto e último uso. Instância sem linha no banco aparece só para o administrador, como "sem dono", e pode ser encerrada. Linha sem instância é marcada como encerrada na próxima listagem **bem-sucedida**; uma consulta que falhou não encerra nada.
- `GerenteIncus` troca a montagem única por um mapa de montagens. Uma falha ou cancelamento não afeta as outras. A obtenção do código continua em fila, agora uma por projeto.
- Capacidade: contam como ativas as que estão em `criando` e `pronta`. A reserva é feita numa transação, para dois pedidos simultâneos não passarem do limite. Mensagem: "Não há capacidade para outra sala agora. Tente de novo mais tarde.". Projeto sem imagem base: "Este projeto ainda não está pronto para abrir salas. Fale com a equipe.".
- A memória do destino passa a ser uma por sala. Entrar em outra sala na mesma sessão faz a tela da anterior mostrar "Você abriu outra sala neste navegador." com o botão "Voltar para esta".
- Até a Task 7, `public/sala.js` continua abrindo pela tela atual, com o primeiro projeto da pessoa, para a branch funcionar inteira ao fim de cada tarefa.
- Uma sala da fatia 2 traz a chave dentro dela e um agente que não conhece o portão: a subida avisa e não a adota. O README manda encerrar as salas antes de atualizar.

- [ ] **Step 1: Testes do gerente:** duas montagens ao mesmo tempo; falha de uma não toca na outra; projetos de id parecido (`x` e `x-y`).
- [ ] **Step 2: Testes de acesso**, para cada rota com id: dono, administrador, outro cliente do mesmo projeto e cliente de outro projeto; os dois últimos recebem o mesmo 404 de um id inexistente. Vale também para o proxy, o WebSocket e os eventos do chat.
- [ ] **Step 3: Testes de capacidade e de reinício:** dois pedidos simultâneos na última vaga; consulta ao Incus que falha não encerra nada; plataforma reiniciada mantém dono, sala ativa e gasto.
- [ ] **Step 4: Implementar e ver passar.**
- [ ] **Step 5: Commit.** `feat(salas): várias salas, com dono, acesso e limite de capacidade`

### Task 5: Portão da LLM e teto de gasto

**Files:** Create `src/portao/portao.ts`, `src/portao/conexoes.ts`, `agente/src/portao.ts`, testes. Modify `agente/src/servidor.ts`, `agente/src/configuracao.ts`, `agente/src/conversa.ts`, `agente/src/principal.ts`, `src/chat/cliente-do-agente.ts`, `src/chat/chat.ts`, `src/salas/agente.ts`, `src/principal.ts`, `infra/README.md`.

**Interfaces — Consumes:** `custoUsd`, `Projetos.chaves`, `Salas`. **Produces:**
```ts
export function criarPortao(d: {
  sala: (id: string) => Promise<{ modelo: string; tetoUsd: number; gastoUsd: number; chave: string } | undefined>;
  registrarGasto: (salaId: string, usd: number) => Promise<void>; // UPDATE … SET gasto_usd = gasto_usd + $1
  destino?: string;                                               // padrão https://api.anthropic.com
}): { receber(socket: Socket, salaId: string): void; fechar(): void };
export function manterConexoes(d: { endereco: Endereco; token: string; receber: (s: Socket) => void; quantas?: number }): () => void;
// na sala
export function criarPortaLocal(): { porta: number; aceitar(socket: Socket): void; tetoAtingido(): boolean };
```

Decisões:
- A plataforma mantém 4 conexões livres por sala `pronta`, em `GET /portao` do serviço do agente (porta 5190), com o token da sala; repõe a que for usada e tenta de novo com espera crescente, de 1 a 10 s. A identidade da sala vem da conexão, nunca de algo que o agente escreva. A porta local escuta só em `127.0.0.1`.
- O portão só aceita `POST /v1/messages` e `POST /v1/messages/count_tokens`, com corpo de até 32 MB; o resto recebe 404. Recusa com 403 modelo que não seja o do projeto nem `claude-haiku-5-5`, `speed`, `inference_geo` e ferramentas executadas pela Anthropic (`web_search_*`, `web_fetch_*`, `code_execution_*`), que têm outro preço. O corpo e os cabeçalhos `anthropic-*` passam sem mudança, e a resposta volta à medida que chega. Só sai do pedido o que é da conexão, `authorization`, `x-api-key` e `accept-encoding`.
- Gasto: o último valor de cada campo de uso, contado no fim da resposta. Se ela for interrompida, conta a entrada do `message_start` e estima a saída em 1 token por 3 caracteres recebidos; a chamada à Anthropic é cancelada junto. Resposta de erro não custa.
- Com o gasto no teto, o portão responde 402 com `x-portao: teto`, e a porta local anota, para o agente terminar com a situação `teto`. Uma chamada já em andamento pode passar um pouco do teto; o README diz isso.
- `POST /pedidos` passa a levar `{ texto, saldoUsd }`, que vira o `maxBudgetUsd`. Os valores de custo do evento `fim` são trocados pelos do portão antes de guardar. O agente deixa de receber teto e chave: `API_AGENTE_TETO_USD` e `ANTHROPIC_API_KEY` saem do `/etc/api-agente.env`.
- Ambiente do SDK: `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` com um valor fixo sem segredo e `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.

- [ ] **Step 1: Testes do portão** com uma Anthropic falsa: a chave certa vai em `x-api-key`, e o que o agente mandou como credencial não vai; duas salas ao mesmo tempo, cada uma com sua chave e sua conta; resposta em blocos chega aos poucos; `message_delta` repetido não soma duas vezes; interrupção conta e cancela; cada recusa acima; teto; erro 401 e 529 da Anthropic passam inteiros; nenhuma mensagem de log contém a chave.
- [ ] **Step 2: Testes das conexões:** queda e reposição; sala encerrada para de tentar; plataforma reiniciada no meio de um pedido → o agente termina com `falhou` e o pedido seguinte funciona.
- [ ] **Step 3: Implementar e ver passar.**
- [ ] **Step 4 [workstation] [gasta a chave]:** numa sala nova, dois pedidos, um "Parar" e um teto baixo, aumentado depois. Procurar as duas chaves em toda a VM (`/etc`, `/srv`, `/proc/*/environ`, registro): nenhuma pode aparecer. Comparar o gasto do portão com o do SDK: diferença de até 2%.
- [ ] **Step 5: Commit.** `feat(portao): a chave da Anthropic sai da sala, e o gasto é contado na plataforma`

### Task 6: Pausa, retomada e encerramento por prazo

**Files:** Create `src/salas/ciclo-de-vida.ts`, testes. Modify `src/salas/salas.ts`, `src/salas/gerente-incus.ts`, `src/rotas/salas.ts`, `public/sala.js`, `public/preview.js`.

**Interfaces — Produces:**
```ts
export class CicloDeVida { constructor(d: { salas: Salas; gerente: GerenteDeSalas; banco: Banco; prazos: Prazos; agora?: () => number });
  usou(salaId: string): void; conferir(): Promise<void>; iniciar(): () => void }  // confere a cada minuto
```
Rotas: `POST api/sala/uso` e `POST api/salas/<id>/retomar`.

Decisões:
- Conta como uso: pedido do chat, do envio ao `fim`; entrar na sala; e toque, tecla ou rolagem na tela da sala ou dentro da aplicação, que a tela avisa no máximo uma vez por minuto. As consultas automáticas e o WebSocket parado não contam.
- Pausar é congelar a VM (`incus pause`): volta em segundos, mas a memória continua ocupada, daí o limite total de 8. Ao retomar, o relógio da VM é acertado pelo da workstation, e a sala só volta a `pronta` quando a aplicação responde. Retomar exige vaga entre as ativas.
- Tela: "Sala pausada por falta de uso." com o botão "Continuar". Nada que a pessoa digitou no chat se perde.
- Antes de destruir, por prazo ou pelo botão, a plataforma guarda `git diff refs/sala/inicio HEAD` em `dados/salas/<id>/alteracoes.patch` (600). No encerramento por prazo, se não conseguir guardar, não destrói: registra e tenta no dia seguinte. Pelo botão, a falha não impede, e a confirmação já avisa que não tem volta.

- [ ] **Step 1: Testes com relógio falso:** 29 e 31 minutos; pedido do agente que dura mais que 30 minutos; uso que chega durante a pausa; retomar sem vaga; 7 dias contados do último uso, inclusive com a sala pausada e com a plataforma desligada no período; patch que falha.
- [ ] **Step 2: Implementar e ver passar.**
- [ ] **Step 3 [workstation]:** pausar por 10 minutos e retomar. Medir o tempo até a aplicação responder; conferir a hora da VM, um pedido novo ao agente e a tela da aplicação, que deve se reconectar ou recarregar sozinha.
- [ ] **Step 4: Commit.** `feat(salas): pausa por falta de uso, retomada e encerramento por prazo`

### Task 7: Início do cliente

**Files:** Create `public/inicio.html`, `public/inicio.js`, `public/inicio-estado.js`, testes. Modify `public/sala.html`, `public/sala.js`, `src/servidor.ts`.

Decisões: `/_plataforma/` passa a ser o início; a sala fica em `/_plataforma/sala.html?sala=<id>`. O início mostra "Suas salas" (projeto, situação, último uso, "Entrar" ou "Continuar") e "Abrir sala"; com um só projeto, sem escolha. Cliente com uma única sala aberta entra direto nela só depois de tocar em "Entrar", para sempre saber onde está. Cabeçalho comum com nome e "Sair". Cliente sem projeto: "Você ainda não tem acesso a nenhum projeto. Fale com a equipe.". O gasto em dólares aparece só para o administrador. "branch · commit" e o motivo técnico de uma falha também: o cliente vê "Não foi possível abrir a sala. Tente de novo ou fale com a equipe." e "Tentar de novo".

- [ ] **Step 1: Testes** de `inicio-estado.js`: cada situação de sala, capacidade esgotada, nenhuma sala, nenhum projeto; e de que a API não envia gasto, commit nem motivo técnico ao cliente.
- [ ] **Step 2: Implementar e ver passar.**
- [ ] **Step 3:** conferir no navegador sem janela, a 1366×820 e 390×844: teclado, foco, leitor de tela e voltar do navegador.
- [ ] **Step 4: Commit.** `feat(inicio): lista de salas do cliente`

### Task 8: Administração

**Files:** Create `src/rotas/administracao.ts`, `public/admin.html`, `public/admin.js`, `public/admin-estado.js`, testes. Modify `src/servidor.ts`.

Rotas, só para administrador (cliente recebe 404): `GET`/`POST api/admin/projetos`, `PATCH api/admin/projetos/<id>`, `PUT`/`DELETE api/admin/projetos/<id>/clientes/<usuarioId>`, `GET`/`POST api/admin/usuarios`, `PATCH api/admin/usuarios/<id>`, `GET api/admin/salas`, `PATCH api/admin/salas/<id>` `{ tetoUsd }`, `GET api/admin/salas/<id>/conversa`.

Decisões: três abas. **Projetos:** cadastro e edição; chaves em campos de senha, sempre vazios na edição, com "cadastrada, termina em ab12"; gasto somado das salas; aviso quando falta a imagem base, com o comando. **Pessoas:** cadastro, projetos de cada cliente, "Definir nova senha" e "Desativar". **Salas:** abertas e encerradas, dono, situação, gasto e teto, "Aumentar teto", "Entrar", "Encerrar" e a conversa, só para leitura, inclusive de sala encerrada. Projeto e pessoa são desativados, nunca apagados. O último administrador ativo não pode ser desativado. O teto novo precisa ser maior que o gasto.

- [ ] **Step 1: Testes das rotas:** cada uma recusa cliente e visitante; nenhuma resposta contém chave, senha ou resumo; regras acima; aumentar o teto libera o próximo pedido na mesma sala, sem reiniciar nada.
- [ ] **Step 2: Implementar e ver passar.**
- [ ] **Step 3:** conferir as telas a 1366×820 e 390×844, com nomes longos e com 50 salas.
- [ ] **Step 4: Commit.** `feat(admin): projetos, pessoas, salas e gasto`

### Task 9: Ponta a ponta, medições e operação

**Files:** Create `docs/medicoes/fatia-3.md`. Modify `infra/README.md`, `CLAUDE.md`, o desenho.

- [ ] **Step 1 [workstation]:** encerrar as salas da fatia 2, subir o banco, importar o projeto e refazer a imagem base.
- [ ] **Step 2 [workstation] [gasta a chave]:** duas pessoas, em navegadores diferentes, cada uma na sua sala, pedindo mudanças ao mesmo tempo. Medir abertura, tempo dos pedidos e gasto contra o que o SDK informa.
- [ ] **Step 3 [workstation]:** provocar cada item do Review Focus nas salas reais, mais o banco fora do ar por um minuto: a tela explica, e tudo volta sem reiniciar a plataforma.
- [ ] **Step 4:** registrar as medições. README: banco, cópia da chave mestra, primeiro administrador, cadastro, prazos, teto e como atualizar da fatia 2. Desenho: portão pelo caminho inverso, pausa por congelamento com limite total, conversa ainda em arquivo e o patch das alterações, com o motivo de cada um.
- [ ] **Step 5: Commit** `docs(fatia-3): medições e operação`, e revisão final da branch.
- [ ] **Step 6: Teste do dono do produto:** pelo computador, cadastrar um cliente; pelo celular, em 4G, entrar como esse cliente, abrir a sala, pedir uma mudança, sair e voltar. Depois, como administrador, ver a conversa e o gasto. **É o critério de pronto da fatia.**
