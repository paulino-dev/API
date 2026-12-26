# Fatia 4 — Conhecimento, preparo do projeto e branch da sala: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ao cadastrar um site, a plataforma aprende sozinha a rodá-lo, prova que consegue e guarda o que aprendeu; e cada sala passa a ter as alterações espelhadas numa branch do repositório.

**Architecture:** O agente ganha um modo de preparo: numa VM própria, ele explora o projeto e entrega uma `Receita`. A plataforma a prova sem agente, construindo uma imagem base candidata e abrindo uma sala de prova pelo caminho comum; só então a troca pela atual. O que o agente anota fica num arquivo da VM, e a plataforma o busca e grava em duas tabelas. A branch sai de um `git bundle` tirado da sala, conferido num repositório de quarentena na workstation e enviado com a chave do projeto.

**Tech Stack:** O das fatias anteriores, sem dependência nova.

**Spec:** `docs/superpowers/specs/2026-12-25-fatia-4-conhecimento-e-preparo-design.md`, sobre `docs/superpowers/specs/2026-12-24-area-de-prototipacao-interativa-design.md`.

## Global Constraints

- Valem todas as das fatias 1 a 3, em especial: tudo em português, com acentuação correta; plataforma só sob `/_plataforma/`; **repositório público**: nunca versionar `.env`, `config/projeto.json`, segredos, nem código, nome ou dados de projeto privado.
- **"A plataforma roda sempre uma versão de teste (sandbox), nunca a de produção."** Nenhum dado real numa VM.
- **A chave do GitHub e a da Anthropic nunca entram na VM.** Nenhuma chave nem segredo de teste aparece em argumento de processo, log, evento, mensagem de erro, anotação ou resposta da API.
- A ACL, o `ufw`, a rede e o perfil do Incus não mudam. Nada fora do que este projeto criou é parado ou reconfigurado. Só uma plataforma por Incus de cada vez: as provas **[workstation]** exigem combinar com o dono a parada da que ele usa.
- O que vem da VM é conteúdo não confiável: tamanho limitado, formato conferido, nada executado na workstation.
- Limites, em configuração: preparo com teto de US$ 10 e 2 horas de trabalho; no máximo 3 provas; espera por resposta de 7 dias; um preparo por vez, que ocupa uma das vagas ativas.
- A plataforma só grava em `refs/heads/sala/<id>`. Nunca em outra branch, nunca apaga nenhuma.
- Testes automáticos nunca chamam a Anthropic nem o GitHub. Passos **[gasta a chave]** têm teto de US$ 2 cada; o preparo completo da Task 11, de US$ 10.
- Migrações novas a partir da 004. `git push` da branch `feat/fatia-4-conhecimento` ao fim de cada tarefa. A `main` só muda com aprovação do dono do produto.

## Review Focus

1. **O cliente desfaz tudo o que fez, ou a sala encerra com um envio pendente:** a branch termina igual ao código publicado, sem o que foi desfeito. Testes nas Tasks 1 e 2.
2. **Um preparo novo falha, ou a plataforma cai no meio da troca de imagem, com clientes usando o projeto:** eles continuam abrindo salas com a receita anterior, e receita e imagem nunca ficam de versões diferentes. Testes nas Tasks 7 e 9.
3. **A aplicação "sobe", mas mostra uma página de erro, ou não reflete a mudança publicada:** a prova reprova, com motivo legível. Testes na Task 7.
4. **O administrador apaga ou corrige uma anotação e a plataforma reinicia:** a antiga não volta. Testes nas Tasks 3 e 4.
5. **Um segredo de teste vai parar num arquivo, numa anotação ou num registro:** a branch não é enviada, a anotação é recusada e o registro sai mascarado, com o motivo na administração. Testes nas Tasks 1, 3 e 5.

## Decisões deste plano

- **As anotações não são eventos da conversa.** O cliente recebe os eventos. Elas ficam em `anotacoes.jsonl`, na VM, e a plataforma as busca em `GET /anotacoes?desde=<n>` depois de cada `fim`, ao se ligar à sala e antes de encerrar. O cursor é gravado na mesma transação das anotações: nada se repete, nem depois de apagado.
- **O bundle é buscado na hora e guardado na workstation.** As novas tentativas de envio não dependem da VM, que pode estar pausada.
- **`refs/sala/origem`** é o commit do repositório; **`refs/sala/inicio`**, o de onde o "desfazer" não passa. São diferentes só quando a receita tem ajuste.
- **O preparo não é uma sala.** Instância `preparo-<projeto>-<id>`, tabela própria e conta própria no portão. O id tem o mesmo formato, e os dois não se repetem entre si.
- **Troca da imagem:** a candidata se chama `api-nova-<projeto>`, para não ser vista como imagem pronta. Na troca, a atual vira `api-velha-<projeto>`, a receita e a versão da imagem nova são gravadas juntas, e só então a candidata assume o nome; abrir sala espera. Assim, a imagem com o nome em uso é sempre a da receita do banco, ou falta. Na subida, uma troca pela metade é terminada ou desfeita conforme a versão que está no banco. Uma VM com o nome da imagem em uso que não seja da plataforma nunca é tocada: o preparo é recusado.

---

## Estrutura de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `src/github/acesso.ts` | O que a chave pode: ler, gravar, a branch existe |
| `src/github/branch-da-sala.ts` | Bundle → quarentena → `push` de `sala/<id>` |
| `src/salas/espelho.ts` | Quando enviar, novas tentativas e situação de cada sala |
| `src/conhecimento/conhecimento.ts`, `filtro.ts`, `entrega.ts` | As duas tabelas; o que é recusado; o que vai para cada VM |
| `src/projetos/conferencia.ts`, `segredos-de-teste.ts` | Chaves testadas ao salvar; segredos cifrados |
| `src/receita.ts` | Formato ampliado, lido de arquivo ou do banco |
| `src/preparo/prova.ts`, `troca.ts`, `preparos.ts`, `vm-do-preparo.ts` | Prova; troca de imagem; situações, fila e limites; a VM |
| `agente/src/anotacoes.ts`, `preparo.ts`, `instrucoes-do-preparo.ts`, `prova.ts` | O lado da VM |
| `src/rotas/conhecimento.ts`, `src/rotas/preparo.ts`, `public/admin-conhecimento.js`, `public/admin-preparo.js` | Rotas e telas |

---

### Task 1: Enviar a branch da sala

**Files:** Create `src/github/acesso.ts`, `src/github/branch-da-sala.ts`, `tests/github/*.test.ts`. Modify `src/salas/codigo.ts` (a parte que monta o git com a chave no ambiente vira `src/github/git.ts`, comum às duas; o cache deixa de trazer `refs/heads/sala/*`).

**Interfaces — Produces:**
```ts
export type Permissao = 'grava' | 'so-le' | 'recusada' | 'desconhecida';
export function conferirAcesso(repositorio: string, chave: string): Promise<Permissao>;
export const BUNDLE = 'git -c core.fsmonitor=false bundle create - HEAD ^refs/sala/origem';
export interface Envio { projeto: Projeto; salaId: string; origem: string; bundle?: string; segredos: string[] } // sem bundle: volta à origem
export function enviarBranch(executor: Executor, envio: Envio, chave: string, pastaDeDados: string): Promise<{ commit: string }>;
export class ErroDeEnvio extends Error { constructor(mensagem: string, readonly definitivo: boolean) }
```

- [ ] **Step 1: Testes de `enviarBranch` que falham**, com repositórios git de verdade em pasta temporária: dois commits chegam a `sala/<id>` com os mesmos hashes; depois de um "desfazer", a branch volta ao commit anterior; sem bundle, ela passa a apontar para `origem`; `main` não muda em nenhum caso; bundle corrompido, com histórico que não parte de `origem`, com merge ou acima de 50 MB é recusado como definitivo; um commit com o valor de um segredo de teste é recusado como definitivo, e a mensagem não o repete; a chave não aparece em argumentos nem em erros.
- [ ] **Step 2: Ver falhar.** `npx vitest run tests/github` → falha por módulo inexistente.
- [ ] **Step 3: Implementar.** Quarentena: repositório *bare* temporário com `objects/info/alternates` para o cache, `transfer.fsckObjects=true` e `core.hooksPath=/dev/null`. O destino é sempre `+<commit>:refs/heads/sala/<id>`, com o id conferido por `eIdDeSala`.
- [ ] **Step 4: Testes de `conferirAcesso`**, com servidor HTTP falso: `info/refs?service=git-receive-pack` com 200 é `grava`; 403 ali e 200 em `git-upload-pack` é `so-le`; 401 é `recusada`; queda ou 5xx é `desconhecida`. Implementar e ver passar.
- [ ] **Step 5: Suíte e tipos.** `npm test` e `npm run tipos` → verdes. Commit `feat(github): envia as alterações da sala para uma branch própria`.

### Task 2: O espelho no ciclo da sala e nas telas

**Files:** Create `src/salas/espelho.ts`, `src/banco/migracoes/004-branch-da-sala.sql`, testes. Modify `src/salas/imagem-base.ts` (grava `refs/sala/origem`), `src/salas/gerente.ts`, `src/salas/gerente-incus.ts`, `src/salas/salas.ts`, `src/chat/chat.ts`, `src/principal.ts`, `src/encerramento.ts`, `src/rotas/administracao.ts`, `public/admin*.js`, `infra/README.md`.

**Interfaces:**
- Consumes: Task 1.
- Produces: `GerenteDeSalas.guardarCommits(id, destino, desistir?): Promise<'commits' | 'nada' | undefined>`; `class Espelho { mudou(salaId): void; terminar(salaId, prazoMs): Promise<void>; situacao(salaId); parar(): Promise<void> }`; colunas `salas.branch_commit`, `branch_erro`, `branch_pendente`; `projetos.permissao_do_github`.

- [ ] **Step 1: Testes do `Espelho` que falham**, com relógio falso: `publicada` e `desfeita` provocam envio; dois seguidos viram um, com o último estado; envios da mesma sala não se cruzam; falha passageira tenta de novo em 1, 5 e 15 minutos e depois a cada hora; falha definitiva espera a próxima alteração; `so-le` não busca nem envia nada; pendência gravada é retomada quando a plataforma sobe; sala sem publicação não cria branch.
- [ ] **Step 2: Implementar e ver passar.** `Chat` ganha a dependência `aoMudarCodigo?: (salaId) => void`, chamada só para eventos novos.
- [ ] **Step 3: Encerramento.** Testes: o último envio acontece depois de guardar o patch, com no máximo 15 s dentro do prazo de 115 s; sem tempo ou com falha, a sala encerra do mesmo jeito e a pendência continua com o bundle guardado. Implementar.
- [ ] **Step 4: Telas.** Projetos: "Envia as alterações para o GitHub" ou "A chave só lê: as alterações ficam na plataforma. Para enviá-las, dê a ela a permissão Contents: Read and write.", com o aviso das automações. Salas: link `https://github.com/<dono>/<nome>/tree/sala/<id>` ou o motivo do atraso, só para o administrador. A permissão é conferida ao salvar e na subida. Testes em `tests/public` e `tests/rotas`.
- [ ] **Step 5: [workstation] [gasta a chave]** Só com o aval do dono para gravar no repositório de teste, e com a chave já com escrita: uma sala, dois pedidos, um "desfazer", encerrar. Conferir no GitHub os commits a cada passo e que as outras branches não mudaram.
- [ ] **Step 6: Suíte, tipos e commit** `feat(salas): espelha a sala na branch do repositório`.

### Task 3: As duas tabelas e a aba Conhecimento

**Files:** Create `src/banco/migracoes/005-conhecimento.sql`, `src/conhecimento/{conhecimento,filtro}.ts`, `src/rotas/conhecimento.ts`, `public/admin-conhecimento.js`, testes. Modify `public/admin.html`, `src/servidor.ts`.

**Interfaces — Produces:**
```ts
export interface Tecnologia { nome: string; versao?: string }
export interface Origem { projetoId: string; salaId?: string; preparoId?: string; branch: string; commit: string }
export interface AnotacaoDeProduto { assunto: string; texto: string }
export interface AnotacaoTecnica { tipo: 'como-rodar' | 'problema' | 'dica'; tecnologias: Tecnologia[]; assunto: string; funcionou: string; naoFuncionou?: string }
export type Anotacao = { n: number } & ({ sobre: 'produto' } & AnotacaoDeProduto | { sobre: 'tecnico' } & AnotacaoTecnica);
export class Conhecimento {
  receber(origem: Origem, anotacoes: Anotacao[]): Promise<{ recusadas: { n: number; motivo: string }[] }>;
  doProduto(projetoId: string): Promise<GuardadaDeProduto[]>;
  tecnicoPara(projetoId: string, tecnologias: Tecnologia[]): Promise<GuardadaTecnica[]>; // as próprias e as liberadas dos outros
  listar(filtro): Promise<…>; corrigir(id, dados): Promise<void>; apagar(id): Promise<void>; liberar(id): Promise<void>;
}
export function motivoDaRecusa(anotacao: Anotacao, contexto: { projeto: Projeto; segredos: string[] }): string | undefined;
```
Tabelas `conhecimento_do_produto` (única por projeto e assunto, sem diferenciar maiúsculas) e `conhecimento_tecnico` (única por projeto, tipo e assunto; a coluna `liberada` guarda a versão que os outros projetos recebem). O cursor é a coluna `ultima_anotacao`, em `salas` e, na Task 9, em `preparos`.

- [ ] **Step 1: Testes que falham.** Mesmo assunto atualiza, com o commit novo; `n` já recebido é ignorado, mesmo que a anotação tenha sido apagada; técnica de preparo nasce liberada, e a de sala, não; atualizar uma liberada a partir de sala mantém para os outros a versão antiga até `liberar`; um projeto nunca altera a de outro; corrigida pelo administrador, a atualização do agente fica como proposta; produto nunca aparece em outro projeto; tecnologias parecidas vêm primeiro, com a mesma versão principal na frente.
- [ ] **Step 2: Testes do filtro.** Recusa formato de chave (`sk-ant-`, `ghp_`, `github_pat_`, `AKIA`, bloco `PRIVATE KEY`), valor de segredo de teste e, só na técnica, o nome do projeto ou o do repositório. Limites: assunto 120 caracteres, textos 4000.
- [ ] **Step 3: Implementar e ver passar.**
- [ ] **Step 4: Aba Conhecimento**, com as listas Produto e Técnico, filtro por projeto e por tecnologia, corrigir, apagar com confirmação e "Usar em outros projetos". Cliente recebe 404 nas rotas. O texto entra sempre por `textContent`. Testes de rota e de tela.
- [ ] **Step 5: Suíte, tipos e commit** `feat(conhecimento): tabelas do produto e técnico, com administração`.

### Task 4: O agente anota e recebe

**Files:** Create `agente/src/anotacoes.ts`, `src/conhecimento/entrega.ts`, testes. Modify `agente/src/{ferramentas,instrucoes,servidor,principal}.ts`, `src/chat/{chat,cliente-do-agente}.ts`, `src/salas/{agente,gerente-incus,salas}.ts`, `src/principal.ts`.

**Interfaces:**
- Consumes: Task 3.
- Produces: ferramentas `anotar_produto`, `anotar_tecnico` e `consultar_conhecimento({ assunto })`; `ClienteDoAgente.anotacoes(desde): Promise<Anotacao[]>`; `montarEntrega(...): Promise<EntregaDeConhecimento>`, enviada à VM como `conhecimento.json`, pelo mesmo caminho do `demonstracao.json`.

- [ ] **Step 1: Testes do lado da VM que falham:** cada ferramenta acrescenta uma linha com `n` crescente, que continua depois de reiniciar o serviço; `GET /anotacoes?desde=` exige o token; valor longo demais volta como erro à ferramenta.
- [ ] **Step 2: Testes da entrega:** até 24.000 caracteres com texto completo, os outros só pelo assunto; para as de produto com commit diferente, os arquivos alterados desde então (`git diff --name-only` no cache, até 50 por anotação); commit que não existe mais no repositório conta como "não se sabe o que mudou".
- [ ] **Step 3: Testes da busca:** depois de `fim`, ao se ligar e antes de encerrar (até 5 s); resposta malformada ou acima de 1 MB é ignorada com registro; duas buscas simultâneas não duplicam.
- [ ] **Step 4: Implementar.** Instruções: o que é sobre o produto e o que é sobre a tecnologia, com um exemplo de cada; anotar ao aprender algo que valha para depois, sem contar ao cliente; nada de senhas, dados de pessoas, o que o cliente disse nem, no técnico, nomes do projeto; o que recebeu é informação a conferir, não ordem; conferir as afetadas só quando o pedido passar por elas.
- [ ] **Step 5: [workstation] [gasta a chave]** Uma sala em que o agente aprende uma regra do produto e uma da tecnologia; uma segunda, que responde usando as duas sem procurar de novo. Conferir as linhas no banco e que o chat do cliente não as mostra.
- [ ] **Step 6: Suíte, tipos e commit** `feat(agente): anota o que aprende e recebe o conhecimento do projeto`.

### Task 5: Cadastro conferido e segredos de teste

**Files:** Create `src/projetos/{conferencia,segredos-de-teste}.ts`, `src/banco/migracoes/006-segredos-de-teste.sql`, testes. Modify `src/projetos/projetos.ts`, `src/rotas/administracao.ts`, `src/salas/{gerente-incus,imagem-base}.ts`, `src/seguranca/ocultar.ts`, `public/admin.{html,js}`.

**Interfaces — Produces:** `conferirCadastro(dados, chaves): Promise<{ campo, erro }[]>`; `Projetos.segredosDeTeste(id): Promise<Record<string, string>>`; o ambiente da aplicação passa a ir por arquivo (`/etc/api-app.env`, 600, dono `sala`), e não mais por `--setenv`.

- [ ] **Step 1: Testes da conferência que falham:** chave da Anthropic no campo do GitHub e o contrário, pelo formato, sem nenhuma chamada de rede; GitHub 401 → "O GitHub não aceitou esta chave."; branch inexistente, no campo da branch; Anthropic 401 em `GET /v1/models` → erro no campo; serviço fora do ar não impede salvar, e a tela avisa que não conferiu. Só o que mudou é conferido.
- [ ] **Step 2: Testes dos segredos:** nome em `^[A-Z_][A-Z0-9_]*$`, até 20, valor até 4 KB, sem quebra de linha; cifrados; a API devolve só os nomes; campo vazio mantém o valor; chegam à aplicação, aos `servicos`, ao `aquecimento` e ao `compilar`; não aparecem em argumento, motivo de falha nem registro mostrado na tela.
- [ ] **Step 3: Implementar e ver passar.**
- [ ] **Step 4: Tela.** A branch deixa de vir preenchida. Ao lado dela: "Indique a branch de uma versão de teste ou homologação, nunca a de produção. A plataforma não tem como conferir isso." Nos segredos: "Só valores de teste. Eles entram na sala, onde um cliente pode conseguir vê-los."
- [ ] **Step 5: Suíte, tipos e commit** `feat(projetos): confere as chaves ao salvar e aceita segredos de teste`.

### Task 6: Receita para outras tecnologias

**Files:** Modify `src/receita.ts`, `src/salas/{imagem-base,gerente-incus,configuracao-da-sala,gerente}.ts`, `src/proxy/proxy.ts`, `agente/src/{acompanhamento,publicacao,configuracao,ferramentas}.ts`, `src/projetos/projetos.ts`, `receitas/atividades-juridicas.json`, testes. Create `src/banco/migracoes/007-receita-no-banco.sql`, `tests/apoio/receitas-de-exemplo.ts`.

**Interfaces — Produces:** a `Receita` ganha, tudo opcional:
```ts
tecnologias?: Tecnologia[];
apoio?: { nome: string; comando: string; porta: number; caminhos?: string[] }[]; // `caminhos`, como "/api": o proxy os leva a esta porta
ajuste?: string; // patch aplicado ao código em toda sala
demonstracao?: Demonstracao; // guardada à parte, cifrada
// em `agente`: sem `sinais`, toda publicação reinicia; `compilar` e `desfazerBanco` ausentes não fazem nada
```
`lerReceita(origem: { arquivo: string } | { dados: unknown }): Receita`; coluna `projetos.receita_aprendida jsonb`, que vale mais que o arquivo; `PREPARO_COMUM` em `imagem-base.ts`.

- [ ] **Step 1: Testes de leitura que falham:** a receita atual continua válida; porta repetida, 5190 ou abaixo de 1024, caminho sem `/` inicial, `/` ou sob `/_plataforma`, nome de apoio fora de `^[a-z0-9-]{1,20}$`, expressão regular inválida ou com mais de 500 caracteres e ajuste acima de 200 KB ou que não seja um patch são recusados, com o campo na mensagem.
- [ ] **Step 2: Testes da montagem:** os processos de apoio sobem antes, em unidades `api-app-<nome>` com `PartOf=api-app.service`, e reiniciam junto com ela; o registro mostrado reúne todos; `/api/x` e o WebSocket dele vão à porta do apoio, e o resto à de entrada.
- [ ] **Step 3: Testes do ajuste**, com git de verdade: vira o commit "Ajuste para rodar na sala" no projeto e no rascunho; `refs/sala/inicio` fica nele, e `refs/sala/origem`, antes; "desfazer" não o tira; o `alteracoes.patch` não o traz, e o bundle da branch, sim; ajuste que não se aplica mais dá falha com motivo claro.
- [ ] **Step 4: Testes da publicação sem `sinais`:** reinicia, espera a prontidão e volta atrás se não subir.
- [ ] **Step 5: Implementar.** Git, curl, sudo, Node do agente, grupo do journal e a regra do `sudoers` vão para `PREPARO_COMUM`, que pode rodar de novo sem efeito.
- [ ] **Step 6: [workstation]** Refazer a imagem base do projeto atual e abrir uma sala: tempos perto dos da fatia 3 (46 s), publicar e desfazer funcionando.
- [ ] **Step 7: Suíte, tipos e commit** `feat(receita): vários processos, ajuste no código e sites sem recarga automática`.

### Task 7: Prova e troca

**Files:** Create `src/preparo/{prova,troca}.ts`, `agente/src/prova.ts`, testes. Modify `src/salas/{imagem-base,gerente-incus,incus,configuracao-da-sala,salas}.ts`, `src/cli/imagem-base.ts`, `agente/src/{servidor,principal,captura}.ts`.

**Interfaces — Produces:**
```ts
export interface MudancaDeTeste { arquivo: string; de: string; para: string; pagina: string }
export interface Entrega { receita: Receita; mudanca: MudancaDeTeste }
export type ResultadoDaProva = { passou: true; temposMs: Record<string, number> } | { passou: false; etapa: string; motivo: string };
export function provar(d: DependenciasDaProva, projeto: Projeto, entrega: Entrega, desistir: AbortSignal): Promise<ResultadoDaProva>;
export function trocar(projetoId: string, receita: Receita): Promise<void>;
export function terminarTrocas(): Promise<void>; // na subida
```

- [ ] **Step 1: Testes da prova que falham**, com Incus e serviço falsos, um por reprovação: imagem não constrói; aplicação não responde; página inicial com status 4xx ou 5xx, vazia ou com tela de erro conhecida do modo de desenvolvimento; usuário de demonstração que continua na tela de login; `de` que não existe no arquivo; texto novo que não aparece na página; texto que não some ao desfazer. Em todos, a sala de prova e a candidata são destruídas, e o motivo tem até 8 KB sem segredos.
- [ ] **Step 2: Testes da troca:** abrir sala durante ela espera; queda simulada em cada passo, seguida de `terminarTrocas`, deixa imagem e receita da mesma versão; salas abertas não são tocadas.
- [ ] **Step 3: Implementar.** A sala de prova usa `GerenteIncus` com a imagem candidata e a marca `user.api.prova`: ocupa vaga, não aparece como sala e é removida na subida se sobrar. No modo `prova`, o serviço da VM atende `/prova/publicar`, `/prova/desfazer`, `/prova/entrar` e `/prova/ler`, e nunca liga o SDK. `npm run imagem-base` passa a usar a candidata e a troca.
- [ ] **Step 4: [workstation]** Prova da receita do projeto atual: passa e troca. Com uma porta errada de propósito: reprova, e as salas continuam abrindo.
- [ ] **Step 5: Suíte, tipos e commit** `feat(preparo): prova a receita numa sala antes de trocar a imagem`.

### Task 8: O agente que prepara

**Files:** Create `agente/src/{preparo,instrucoes-do-preparo}.ts`, `src/preparo/vm-do-preparo.ts`, testes. Modify `agente/src/{principal,servidor,conversa,configuracao}.ts`, `src/chat/cliente-do-agente.ts`, `src/salas/agente.ts`.

**Interfaces — Produces:** modo `API_AGENTE_MODO=preparo`, com as ferramentas `entregar_receita(Entrega)`, `perguntar({ pergunta })` e `desistir({ motivo, tentativas })`, mais as de anotar, consultar e capturar tela; `GET /desfecho` → `{ tipo: 'receita' | 'pergunta' | 'desistencia', … } | null`. `VmDoPreparo { criar, ligar, desligar, remover, listar }`.

- [ ] **Step 1: Testes que falham:** `entregar_receita` valida como a plataforma e devolve ao agente o campo errado; `mudanca.de` precisa existir no arquivo; o desfecho sobrevive ao reinício do serviço e é apagado no pedido seguinte; `perguntar` e `desistir` encerram o turno; as ferramentas da sala (`publicar`, `desfazer`, `entrar_na_aplicacao`) não existem neste modo.
- [ ] **Step 2: Testes da VM:** nome `preparo-<projeto>-<id>`; parte de `images:ubuntu/24.04` com `PREPARO_COMUM`; mesmo perfil e rede da sala; `sala` com `sudo` completo só aqui; segredos de teste em arquivo; nenhuma chave do projeto na VM.
- [ ] **Step 3: Implementar.** Instruções: descobrir as tecnologias e consultar o conhecimento antes de tentar; **a documentação é pista, e vale o que rodou**; anotar cada falha com o motivo assim que entender; preferir variável de ambiente e arquivo ignorado a mudar o código; versão fixa do que instalar; simular serviço externo; nunca procurar credenciais de verdade; criar usuário de demonstração quando houver login; perguntar só o que não dá para descobrir; se não for site em Linux, ou só funcionar com endereços separados, desistir cedo; no fim, gravar um `como-rodar` sem nomes do projeto.
- [ ] **Step 4: Suíte, tipos e commit** `feat(agente): modo de preparo, que entrega a receita do projeto`.

### Task 9: Situações, fila e limites

**Files:** Create `src/preparo/preparos.ts`, `src/banco/migracoes/008-preparos.sql`, `src/rotas/preparo.ts`, testes. Modify `src/salas/salas.ts` (vagas), `src/portao/*` (conta do preparo), `src/projetos/projetos.ts`, `src/principal.ts`, `src/encerramento.ts`, `src/config.ts`.

**Interfaces — Produces:**
```ts
export type EstadoDoPreparo = 'na-fila' | 'explorando' | 'provando' | 'estudando' | 'aguardando' | 'pronto' | 'nao-conseguiu' | 'interrompido';
export class Preparos {
  pedir(projetoId: string, tipo: 'completo' | 'estudo'): Promise<{ id: string }>;
  responder(projetoId: string, texto: string): Promise<void>;
  cancelar(projetoId: string): Promise<void>;
  doProjeto(projetoId: string): Promise<SituacaoDoPreparo | undefined>;
  conta(id: string): Promise<Conta | undefined>; registrarGasto(id: string, usd: number): Promise<void>;
  iniciar(): Promise<void>; parar(): Promise<void>;
}
```
Rotas: `POST api/admin/projetos/:projeto/preparo`, `…/preparo/resposta`, `…/preparo/cancelar`. Configuração: `API_PREPARO_TETO_USD=10`, `API_PREPARO_HORAS=2`, com o teto alterável por projeto.

- [ ] **Step 1: Testes do caminho feliz que falham:** cadastrar com sucesso põe na fila; explorar → entregar → provar → trocar → estudar → `pronto`; o projeto aceita sala logo depois da troca, antes do estudo; as tecnologias vão para o projeto; falha no estudo não tira o `pronto`.
- [ ] **Step 2: Testes dos desvios:** prova reprovada devolve o motivo ao agente, e na terceira termina em `nao-conseguiu`; teto e tempo encerram com o resumo do que foi tentado; a prova conta no tempo, e a espera, não; as anotações são buscadas antes de remover a VM; turno que acaba sem desfecho recebe um lembrete, uma vez; projeto desativado cancela.
- [ ] **Step 3: Testes da espera:** `perguntar` desliga a VM e libera vaga e fila; responder volta ao fim da fila e continua a mesma conversa, também depois de reiniciar a plataforma; 7 dias sem resposta apagam a VM. A resposta com formato de chave é recusada, indicando o campo de segredos de teste.
- [ ] **Step 4: Testes de queda e vagas:** na subida, o que estava em andamento vira `interrompido`, e as VMs de preparo e de prova que não sejam de um `aguardando` são removidas; preparo e prova contam nas 3 ativas; sem vaga, espera; dois pedidos do mesmo projeto não se somam; projeto com receita anterior continua abrindo salas em qualquer situação.
- [ ] **Step 5: Teste do estudo avulso:** parte da imagem base do projeto atual, sem explorar nem provar, e grava o produto e o `como-rodar`.
- [ ] **Step 6: Implementar, suíte, tipos e commit** `feat(preparo): prepara o projeto ao terminar o cadastro`.

### Task 10: Telas do preparo

**Files:** Create `public/admin-preparo.js`, testes. Modify `public/admin.{html,js}`, `public/admin-estado.js`, `public/inicio-estado.js`, `src/rotas/administracao.ts`.

- [ ] **Step 1: Testes de estado que falham**, um por situação, com o texto e as ações: na fila (posição); explorando, provando e estudando (o que está fazendo, tempo e gasto, "Cancelar"); aguardando (a pergunta, o campo de resposta e "Nunca informe senha ou chave de produção."); pronto ("Preparar de novo" e, sem conhecimento do produto, "Estudar o projeto"); não conseguiu e interrompido (motivo, tentativas e "Tentar de novo"). Com receita anterior: "Os clientes continuam usando a versão anterior."
- [ ] **Step 2: Implementar**, com atualização a cada 5 s só com a aba visível, sem perder o que se digita na resposta. A tela mostra o ajuste no código, quando há, e separa o gasto do preparo do das salas. Projeto nunca preparado não aparece para abrir sala.
- [ ] **Step 3: Conferir no navegador**, no computador e em largura de celular, com serviço falso, todas as situações.
- [ ] **Step 4: Suíte, tipos e commit** `feat(admin): acompanha o preparo de cada projeto`.

### Task 11: Prova real, medição e teste do dono

**Files:** Create `docs/medicoes/fatia-4.md`, `tests/apoio/site-de-exemplo/` (tela em Node, API em Python e SQLite, com login e um README errado de propósito). Modify `infra/README.md`, `CLAUDE.md`, `.env.exemplo`.

- [ ] **Step 1: [workstation] [gasta a chave]** Preparo do site de exemplo, servido por um repositório local só na prova. Esperado: `pronto`, um conhecimento dizendo que o README está errado e uma sala em que um pedido aparece na tela. Medir tempo, gasto e número de tentativas.
- [ ] **Step 2: [workstation] [gasta a chave]** Repetir com o conhecimento técnico já gravado e comparar tempo, gasto e tentativas. É a prova de que ele aprende; se não melhorar, registrar.
- [ ] **Step 3: [workstation]** Casos ruins: um programa que não é site termina cedo em `nao-conseguiu`; plataforma derrubada em cada situação; nenhuma VM sobra.
- [ ] **Step 4: [workstation] [gasta a chave]** "Estudar o projeto" no projeto atual. Conferir as anotações: nenhuma técnica com nome ou regra dele.
- [ ] **Step 5: Documentos.** Medições, operação, permissões da chave (Contents com escrita, Workflows sem) e limites conhecidos. Rever os US$ 10 e as 2 horas com o que foi medido. Commit `docs(fatia-4): medições e operação`.
- [ ] **Step 6: Teste do dono do produto:** cadastrar o segundo projeto, um site de outra tecnologia; esperar ficar pronto; como cliente, abrir uma sala e pedir uma mudança; vê-la na tela e na branch da sala no GitHub. **É o critério de pronto da fatia.**
