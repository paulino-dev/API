# Fatia 1 — Sala sem agente: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Alguém de fora da rede abre um endereço, passa pelo login único e usa a aplicação do primeiro projeto rodando numa VM Incus da workstation.

**Architecture:** Um processo Node na workstation atende um único domínio: o que está sob `/_plataforma/` é dele, e todo o resto é repassado por um proxy próprio para a aplicação da sala ativa. As salas são VMs Incus clonadas de uma imagem base por projeto, comandadas pela CLI `incus`; o estado de cada sala fica na configuração da própria instância Incus, sem banco de dados nesta fatia.

**Tech Stack:** Node.js 24 LTS, TypeScript estrito em ESM, `tsx` para rodar, Vitest para testes, `ws` só nos testes. Nenhuma dependência de produção. Incus com VMs KVM, armazenamento ZFS em arquivo, ngrok.

**Spec:** `docs/superpowers/specs/2026-12-24-area-de-prototipacao-interativa-design.md` (seções 4.4, 5.2, 5.3, 5.4, 6, 7 e a fatia 1 da seção 8).

## Global Constraints

- Nomes de arquivos, funções, tipos e mensagens em português, como no restante dos projetos da equipe. Textos de tela em pt-BR com acentuação correta.
- Tudo da plataforma atende sob o prefixo `/_plataforma/`; qualquer outro caminho pertence à aplicação da sala.
- Cada VM de sala: 4 CPUs, 8 GiB de RAM, 20 GiB de disco.
- Nome de instância Incus da sala: `sala-<projetoId>-<id>`, com `id` de 8 caracteres hexadecimais. Imagem base: `api-base-<projetoId>`, com o snapshot `pronta`.
- A chave do GitHub nunca entra na VM: o código é clonado no host e copiado para dentro.
- A VM alcança a internet, mas não a rede local da workstation nem outra sala.
- Nenhum dado real entra numa sala.
- Não há login nem cadastro nesta fatia: um único usuário e o projeto vêm de configuração.
- Commits no padrão da equipe (`feat(area): descrição em português`), com `git push` ao fim de cada tarefa.
- **O repositório `paulino-dev/API` é público, por decisão do dono do produto.** Nunca versionar `.env`, `config/projeto.json`, tokens, senhas, nem código ou dados do projeto privado. Conferir `git status` antes de cada commit.
- O plano inteiro é executado na workstation Ubuntu. Passos marcados com **[workstation]** dependem do Incus e exigem um usuário do grupo `incus-admin`; os demais só precisam do Node.

## Review Focus

1. **A criação falha no meio** (pacote não baixa, aplicação não sobe): a sala fica `falhou`, com o motivo e o fim do log, e um novo pedido de sala a substitui. Teste na Task 6.
2. **A aplicação reinicia enquanto o cliente navega:** a pessoa vê "Aplicando alteração…" e a tela volta sozinha, em vez de um erro do navegador. Testes nas Tasks 7 e 9.
3. **Respostas que não são HTML simples:** download grande (relatório) passa sem ser carregado inteiro na memória; HTML sem `</head>` não quebra; a aplicação nunca recebe pedido de resposta comprimida. Testes na Task 7.
4. **A plataforma reinicia com salas existentes:** as salas `pronta` continuam acessíveis, e uma sala que ficou `criando` vira `falhou`. Teste na Task 6.
5. **A VM tem mais de uma interface de rede** (o Docker cria `docker0` dentro dela): o endereço escolhido é o da rede das salas. Teste na Task 3.

---

## Estrutura de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `src/config.ts` | Lê e valida a configuração (ambiente e `config/projeto.json`) |
| `src/receita.ts` | Tipo `Receita` e leitura validada do arquivo de receita |
| `src/comando.ts` | Executa um processo e devolve código, saída e erro; é o ponto de troca nos testes |
| `src/salas/incus.ts` | `ClienteIncus`: cada operação é uma chamada da CLI `incus` |
| `src/salas/codigo.ts` | Clona o projeto no host e gera o pacote que vai para a VM |
| `src/salas/imagem-base.ts` | Constrói a imagem base de um projeto a partir da receita |
| `src/salas/gerente.ts` | Interface `GerenteDeSalas` e os tipos de sala |
| `src/salas/gerente-incus.ts` | Implementação com Incus |
| `src/proxy/injecao.ts` | Insere a tag do script do preview num HTML |
| `src/proxy/proxy.ts` | Repasse de HTTP e de WebSocket para a sala |
| `src/servidor.ts` | Login único, rotas de `/_plataforma/` e entrega do resto ao proxy |
| `src/principal.ts` | Ponto de entrada |
| `src/cli/imagem-base.ts` | Comando `npm run imagem-base` |
| `public/sala.html`, `public/sala.js` | Tela da sala |
| `public/preview.js`, `public/preview-estado.js` | Script injetado na aplicação |
| `receitas/atividades-juridicas.json` | Receita do primeiro projeto |
| `infra/preparar-host.sh`, `infra/README.md` | Preparo e operação da workstation |
| `tests/**` | Espelha `src/` |

---

## Antes de começar

Conferir na workstation, e parar para avisar o dono do produto se algo faltar, porque são coisas que só ele pode fornecer ou autorizar:

- [ ] `node --version` → `v24` ou mais novo. Se faltar, instalar o Node.js 24 LTS.
- [ ] `git --version` e `tar --version` respondem.
- [ ] `ngrok version` responde e `ngrok config check` aceita a configuração (o token da conta já foi cadastrado).
- [ ] O dono do produto forneceu: um token do GitHub com leitura do repositório `paulino-dev/SIstemaControleAtividadesJuridicas`; o usuário e a senha do login único; e o domínio do ngrok. Esses valores vão para `.env`, nunca para o repositório.
- [ ] `sudo -v` funciona para o usuário (o preparo da Task 4 instala pacotes).

---

### Task 1: Projeto e configuração

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.env.exemplo`, `config/projeto.exemplo.json`, `src/config.ts`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Projeto { id: string; nome: string; repositorio: string; branch: string; receita: string }
export interface Configuracao {
  porta: number; usuario: string; senha: string;
  tokenDoGitHub: string; pastaDeDados: string; projeto: Projeto;
}
export function carregarConfiguracao(ambiente: NodeJS.ProcessEnv, caminhoDoProjeto: string): Configuracao
```

- [ ] **Step 1: Criar o esqueleto.** O repositório já existe, com `.gitignore` cobrindo `node_modules`, `.env`, `config/projeto.json` e `dados/`. `package.json` com `"type": "module"`, `engines.node >= 24` e os scripts `test` (`vitest run`), `iniciar` (`tsx --env-file=.env src/principal.ts`) e `imagem-base` (`tsx --env-file=.env src/cli/imagem-base.ts`). `tsconfig.json` com `strict`, `module` e `moduleResolution` `NodeNext`, `noEmit`.
- [ ] **Step 2: Escrever o teste que falha.**

```ts
it('lê as variáveis e o arquivo do projeto', () => {
  const c = carregarConfiguracao(
    { API_PORTA: '8080', API_USUARIO: 'equipe', API_SENHA: 'segredo', GITHUB_TOKEN: 't', API_DADOS: './dados' }, arquivo({
      id: 'atividades', nome: 'Atividades Jurídicas',
      repositorio: 'https://github.com/paulino-dev/SIstemaControleAtividadesJuridicas.git',
      branch: 'main', receita: 'receitas/atividades-juridicas.json' }));
  expect(c.porta).toBe(8080);
  expect(c.projeto.id).toBe('atividades');
});
it('usa a porta 8080 e a pasta ./dados quando não informadas');
it('recusa a falta de API_USUARIO, API_SENHA ou GITHUB_TOKEN, citando a variável na mensagem');
it('recusa id de projeto fora de /^[a-z0-9-]{1,20}$/');   // o id entra no nome da instância Incus
it('recusa arquivo de projeto inexistente, citando o caminho');
```

- [ ] **Step 3: Rodar e ver falhar.** `npm test -- tests/config.test.ts` → FAIL, `carregarConfiguracao` não existe.
- [ ] **Step 4: Implementar `carregarConfiguracao` em `src/config.ts`**, mais `.env.exemplo` (as cinco variáveis) e `config/projeto.exemplo.json` com os valores do teste.
- [ ] **Step 5: Rodar e ver passar.** `npm test -- tests/config.test.ts` → PASS.
- [ ] **Step 6: Commit.** `feat(config): projeto e leitura da configuração`

---

### Task 2: Receita de execução

**Files:**
- Create: `src/receita.ts`, `receitas/atividades-juridicas.json`
- Test: `tests/receita.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Receita {
  imagemBase: string;                 // imagem Incus de partida
  preparo: string[];                  // comandos como root, na construção da imagem base
  variaveis: Record<string, string>;  // ambiente da aplicação
  servicos: string[];                 // comandos do usuário sala, na pasta do projeto, antes da aplicação
  comando: string;                    // sobe a aplicação em modo desenvolvimento
  porta: number;
  prontidao: { caminho: string; status: number; limiteSegundos: number };
}
export function lerReceita(caminho: string): Receita
```

- [ ] **Step 1: Escrever o teste que falha.**

```ts
it('lê a receita do primeiro projeto', () => {
  const r = lerReceita('receitas/atividades-juridicas.json');
  expect(r.porta).toBe(5133);
  expect(r.prontidao).toEqual({ caminho: '/conta/entrar', status: 200, limiteSegundos: 600 });
  expect(r.variaveis.ASPNETCORE_URLS).toBe('http://0.0.0.0:5133');
});
it('recusa receita sem comando, sem porta ou com preparo que não é lista, citando o campo');
```

- [ ] **Step 2: Rodar e ver falhar.** `npm test -- tests/receita.test.ts` → FAIL.
- [ ] **Step 3: Implementar `lerReceita` e escrever `receitas/atividades-juridicas.json` com exatamente isto:**

```json
{
  "imagemBase": "images:ubuntu/24.04",
  "preparo": [
    "apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y git curl ca-certificates libicu74 docker.io docker-compose-v2",
    "curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh && bash /tmp/dotnet-install.sh --channel 10.0 --install-dir /usr/local/dotnet && ln -sf /usr/local/dotnet/dotnet /usr/local/bin/dotnet",
    "systemctl enable --now docker && usermod -aG docker sala && docker pull postgres:17-alpine"
  ],
  "variaveis": {
    "ASPNETCORE_ENVIRONMENT": "Development",
    "ASPNETCORE_URLS": "http://0.0.0.0:5133",
    "ProxyReverso__ConfiarNosCabecalhos": "true",
    "DOTNET_WATCH_RESTART_ON_RUDE_EDIT": "1",
    "DOTNET_WATCH_SUPPRESS_LAUNCH_BROWSER": "1",
    "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
    "DOTNET_NOLOGO": "1"
  },
  "servicos": [
    "docker compose up -d",
    "until docker compose exec -T banco pg_isready -U atividades; do sleep 1; done"
  ],
  "comando": "dotnet watch --non-interactive run --project src/AtividadesJuridicas.Web --no-launch-profile",
  "porta": 5133,
  "prontidao": { "caminho": "/conta/entrar", "status": 200, "limiteSegundos": 600 }
}
```

O projeto já traz o `docker-compose.yml` do banco de desenvolvimento e o `appsettings.Development.json` que aponta para ele; por isso a receita não define conexão nem usuário inicial.

- [ ] **Step 4: Rodar e ver passar.** `npm test -- tests/receita.test.ts` → PASS.
- [ ] **Step 5: Commit.** `feat(receita): formato da receita e a do primeiro projeto`

---

### Task 3: Cliente do Incus

**Files:**
- Create: `src/comando.ts`, `src/salas/incus.ts`
- Test: `tests/salas/incus.test.ts`

**Interfaces:**
- Produces:

```ts
// src/comando.ts
export interface Resultado { codigo: number; saida: string; erro: string }
export type Executor = (programa: string, argumentos: string[]) => Promise<Resultado>;
export const executarProcesso: Executor;   // child_process.execFile, sem shell, sem lançar em código != 0

// src/salas/incus.ts
export const USUARIO_DA_SALA = { nome: 'sala', uid: 1500 } as const;
export const REDE_DAS_SALAS = { nome: 'apibr0', prefixo: '10.77.0.' } as const;
export const PERFIL_DA_SALA = 'api-sala';
export interface InstanciaIncus { nome: string; status: string; config: Record<string, string> }
export interface OpcoesDeExecucao { comoSala?: boolean; pasta?: string; ambiente?: Record<string, string> }
export class ErroDoIncus extends Error { constructor(mensagem: string, readonly resultado: Resultado) }
export class ClienteIncus {
  constructor(executor: Executor);
  lancarVm(imagem: string, nome: string): Promise<void>;
  copiar(origem: string, destino: string): Promise<void>;
  criarSnapshot(nome: string, snapshot: string): Promise<void>;
  iniciar(nome: string): Promise<void>;
  parar(nome: string): Promise<void>;
  pausar(nome: string): Promise<void>;
  retomar(nome: string): Promise<void>;
  remover(nome: string): Promise<void>;
  definirConfig(nome: string, chave: string, valor: string): Promise<void>;
  listar(): Promise<InstanciaIncus[]>;
  ipv4(nome: string): Promise<string | undefined>;
  aguardarAgente(nome: string, limiteMs: number): Promise<void>;
  executar(nome: string, comando: string, opcoes?: OpcoesDeExecucao): Promise<Resultado>;
  enviarArquivo(nome: string, origem: string, destinoNaVm: string): Promise<void>;
}
```

- [ ] **Step 1: Escrever os testes que falham**, com um `Executor` falso que grava as chamadas e devolve respostas programadas.

```ts
it('lancarVm', ...)       // ['launch','images:ubuntu/24.04','api-base-x','--vm','--profile','api-sala']
it('copiar', ...)         // ['copy','api-base-x/pronta','sala-x-1a2b3c4d']
it('criarSnapshot', ...)  // ['snapshot','create','api-base-x','pronta']
it('parar', ...)          // ['stop','n']      it('iniciar') ['start','n']
it('pausar', ...)         // ['pause','n']     it('retomar') ['resume','n']
it('remover', ...)        // ['delete','n','--force']
it('definirConfig', ...)  // ['config','set','n','user.api.estado=pronta']
it('enviarArquivo', ...)  // ['file','push','/tmp/a.tar.gz','n/tmp/projeto.tar.gz']
it('executar como root', ...)  // ['exec','n','--','bash','-lc','apt-get update']
it('executar como sala, com pasta e ambiente', ...)
  // ['exec','n','--user','1500','--group','1500','--cwd','/srv/projeto',
  //  '--env','HOME=/home/sala','--env','A=1','--','bash','-lc','docker compose up -d']
it('executar devolve o código de saída sem lançar');
it('as demais operações lançam ErroDoIncus com a saída de erro quando o código não é 0');
it('listar lê o JSON de `incus list --format json`');
it('ipv4 escolhe o endereço da rede das salas', ...)
  // JSON com state.network = { lo: 127.0.0.1, docker0: 172.17.0.1, enp5s0: 10.77.0.23 } → '10.77.0.23'
it('ipv4 devolve undefined quando a VM ainda não tem endereço');
it('aguardarAgente repete `exec n -- true` até dar 0 e lança ao passar do limite');
```

- [ ] **Step 2: Rodar e ver falhar.** `npm test -- tests/salas/incus.test.ts` → FAIL.
- [ ] **Step 3: Implementar `executarProcesso` e `ClienteIncus`.** O programa é sempre `incus`. `ipv4` devolve o primeiro endereço `inet` que começa com `REDE_DAS_SALAS.prefixo`. `aguardarAgente` espera 1 s entre tentativas.
- [ ] **Step 4: Rodar e ver passar.** `npm test -- tests/salas/incus.test.ts` → PASS.
- [ ] **Step 5: Commit.** `feat(salas): cliente da CLI do Incus`

---

### Task 4: Preparo da workstation

**Files:**
- Create: `infra/preparar-host.sh`, `infra/README.md`

**Interfaces:**
- Produces: o armazenamento `api`, a rede `apibr0` (`10.77.0.1/24`), a ACL `api-salas` e o perfil `api-sala`, que as Tasks 5 e 6 usam pelo nome.

- [ ] **Step 1: Escrever `infra/preparar-host.sh`**, que pode ser rodado mais de uma vez sem erro (cada criação é precedida de uma checagem de existência). Ele faz, nesta ordem:

```bash
sudo apt-get install -y incus qemu-system-x86 zfsutils-linux
sudo usermod -aG incus-admin "$USER"
# só se `incus storage list` estiver vazio:
sudo incus admin init --minimal

incus storage create api zfs size=150GiB
incus network create apibr0 ipv4.address=10.77.0.1/24 ipv4.nat=true ipv6.address=none

incus network acl create api-salas
incus network acl rule add api-salas egress action=reject \
  destination=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,100.64.0.0/10
incus network acl rule add api-salas egress action=allow
incus network acl rule add api-salas ingress action=allow source=10.77.0.1/32
incus network set apibr0 security.acls=api-salas

incus profile create api-sala
incus profile set api-sala limits.cpu=4 limits.memory=8GiB
incus profile device add api-sala root disk pool=api path=/ size=20GiB
incus profile device add api-sala eth0 nic network=apibr0 name=eth0 security.port_isolation=true
```

No Incus as regras de ACL não têm ordem: `reject` vence `allow`, e as regras de DHCP e DNS da própria rede vêm antes da ACL. A ACL da rede filtra o tráfego entre a VM e o host; o isolamento entre salas vem do `security.port_isolation`.

- [ ] **Step 2: Escrever `infra/README.md`** com: como rodar o preparo; que é preciso sair e entrar na sessão depois do `usermod`; como construir a imagem base (Task 5); como subir a plataforma e o túnel (Task 10); e a nota do passo 5 abaixo.
- [ ] **Step 3 [workstation]: Rodar o preparo.** `bash infra/preparar-host.sh` → termina sem erro. `incus info | grep -i driver` → a linha cita `qemu`.
- [ ] **Step 4 [workstation]: Conferir o isolamento** com duas VMs de teste.

```bash
incus launch images:ubuntu/24.04 t1 --vm --profile api-sala
incus launch images:ubuntu/24.04 t2 --vm --profile api-sala
# esperar `incus exec t1 -- true` responder
incus exec t1 -- curl -sS -m 10 -o /dev/null -w '%{http_code}\n' https://api.nuget.org/v3/index.json   # 200
incus exec t1 -- ping -c1 -W2 <IP da workstation na rede local>                                         # falha
incus exec t1 -- ping -c1 -W2 <IP de t2>                                                                # falha
ping -c1 -W2 <IP de t1>                                                                                 # responde, a partir do host
incus delete t1 t2 --force
```

- [ ] **Step 5 [workstation]: Só se o primeiro `curl` falhar e o Docker estiver instalado no host**, aplicar a correção documentada pelo Incus para a convivência com o Docker, acrescentá-la ao script e repetir o passo 4:

```bash
sudo iptables -I DOCKER-USER -i apibr0 -j ACCEPT
sudo iptables -I DOCKER-USER -o apibr0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
```

- [ ] **Step 6: Commit.** `feat(infra): preparo da workstation para as salas`

---

### Task 5: Imagem base do projeto

**Files:**
- Create: `src/salas/imagem-base.ts`, `src/cli/imagem-base.ts`
- Test: `tests/salas/imagem-base.test.ts`

**Interfaces:**
- Consumes: `ClienteIncus`, `USUARIO_DA_SALA` (Task 3); `Receita` (Task 2); `carregarConfiguracao` (Task 1).
- Produces:

```ts
export function nomeDaImagemBase(projetoId: string): string           // 'api-base-<projetoId>'
export const SNAPSHOT_PRONTO = 'pronta';
export function construirImagemBase(incus: ClienteIncus, projetoId: string, receita: Receita,
  aoAvancar?: (mensagem: string) => void): Promise<void>
```

- [ ] **Step 1: Escrever os testes que falham**, com um `ClienteIncus` sobre executor falso.

```ts
it('executa a sequência completa, nesta ordem', ...)
  // remover (só se listar() trouxer a instância) → lancarVm(receita.imagemBase, 'api-base-x')
  // → aguardarAgente(…, 180_000) → 'useradd -m -u 1500 -s /bin/bash sala' → cada comando de receita.preparo, como root
  // → 'apt-get clean && truncate -s 0 /etc/machine-id && rm -f /var/lib/dbus/machine-id'
  // → parar → criarSnapshot('api-base-x', 'pronta')
it('para no primeiro comando de preparo que falha e lança com o comando e a saída de erro');
it('não cria o snapshot quando o preparo falha');
```

Esvaziar o `machine-id` faz cada clone gerar o seu na primeira subida; sem isso os clones pedem o mesmo endereço à rede.

- [ ] **Step 2: Rodar e ver falhar.** `npm test -- tests/salas/imagem-base.test.ts` → FAIL.
- [ ] **Step 3: Implementar `construirImagemBase` e o comando `src/cli/imagem-base.ts`**, que carrega a configuração e a receita, chama a função e imprime cada mensagem de `aoAvancar` com o tempo decorrido.
- [ ] **Step 4: Rodar e ver passar.** `npm test -- tests/salas/imagem-base.test.ts` → PASS.
- [ ] **Step 5 [workstation]: Construir a imagem de verdade.** Criar `.env` e `config/projeto.json` a partir dos exemplos; `npm run imagem-base` → termina com "imagem base pronta". `incus snapshot list api-base-atividades` → lista `pronta`. Anotar o tempo total para a Task 10.
- [ ] **Step 6: Commit.** `feat(salas): construção da imagem base do projeto`

---

### Task 6: Gerente de salas

**Files:**
- Create: `src/salas/gerente.ts`, `src/salas/codigo.ts`, `src/salas/gerente-incus.ts`
- Test: `tests/salas/codigo.test.ts`, `tests/salas/gerente-incus.test.ts`

**Interfaces:**
- Consumes: `ClienteIncus`, `Executor` (Task 3); `Receita` (Task 2); `Projeto` (Task 1); `nomeDaImagemBase`, `SNAPSHOT_PRONTO` (Task 5).
- Produces:

```ts
// src/salas/gerente.ts
export type EstadoDaSala = 'criando' | 'pronta' | 'pausada' | 'falhou';
export type EtapaDaCriacao = 'vm' | 'codigo' | 'servicos' | 'aplicacao';
export interface Sala {
  id: string; projetoId: string; branch: string; commit: string;
  estado: EstadoDaSala; etapa?: EtapaDaCriacao; motivoDaFalha?: string;
  criadaEm: string;                                   // ISO 8601
  temposMs: Partial<Record<EtapaDaCriacao, number>>;
}
export interface Endereco { host: string; porta: number }
export interface GerenteDeSalas {
  criar(): Promise<Sala>;                 // devolve logo, em 'criando'; a montagem segue em segundo plano
  obter(id: string): Promise<Sala | undefined>;
  listar(): Promise<Sala[]>;
  pausar(id: string): Promise<void>;
  retomar(id: string): Promise<void>;
  destruir(id: string): Promise<void>;
  endereco(id: string): Promise<Endereco | undefined>;   // só para sala 'pronta'
  recuperar(): Promise<void>;             // na subida da plataforma
}
export class ErroDeSalaExistente extends Error {}

// src/salas/codigo.ts
export interface CodigoObtido { arquivoTar: string; commit: string }
export function obterCodigo(executor: Executor, projeto: Projeto, token: string, pastaDeDados: string): Promise<CodigoObtido>

// src/salas/gerente-incus.ts
export class GerenteIncus implements GerenteDeSalas {
  constructor(d: { incus: ClienteIncus; projeto: Projeto; receita: Receita;
    obterCodigo: () => Promise<CodigoObtido>;
    verificarProntidao: (endereco: Endereco, caminho: string) => Promise<number | undefined>;  // status HTTP
    agora?: () => number });
}
```

A sala encerrada não existe mais no Incus; o estado `encerrada` da spec entra com o banco, na fatia 3.

- [ ] **Step 1: Escrever os testes de `obterCodigo`**, usando um repositório git temporário local como `repositorio`, com as branches `main` e `outra`.

```ts
it('devolve o commit da branch pedida', ...)                 // igual a `git rev-parse outra` no repositório de origem
it('o pacote traz a pasta projeto/ com os arquivos e o .git');
it('o .git/config do pacote não tem nenhum [remote', ...)    // o endereço e o token não vão para a VM
it('uma segunda chamada reaproveita o cache em <dados>/repos/<id>.git e traz commits novos');
it('branch inexistente lança "A branch \'x\' não existe no repositório."');
```

- [ ] **Step 2: Rodar e ver falhar.** `npm test -- tests/salas/codigo.test.ts` → FAIL.
- [ ] **Step 3: Implementar `obterCodigo`.** Cache `git clone --bare` em `<dados>/repos/<id>.git`, atualizado com `git fetch origin '+refs/heads/*:refs/heads/*' --prune`. Quando há token, cada chamada de rede leva `-c http.extraHeader="Authorization: Basic <base64 de x-access-token:TOKEN>"`. Clone de trabalho a partir do cache, `git remote remove origin`, e `tar -czf <dados>/tmp/<id>-<commit>.tar.gz` com a pasta `projeto` na raiz.
- [ ] **Step 4: Rodar e ver passar.** `npm test -- tests/salas/codigo.test.ts` → PASS.
- [ ] **Step 5: Escrever os testes do gerente**, com `ClienteIncus` sobre executor falso e `obterCodigo` e `verificarProntidao` falsos.

```ts
it('criar devolve a sala em criando, com id de 8 hexadecimais', ...)
it('monta a sala nesta ordem e termina em pronta', ...)
  // copiar('api-base-x/pronta','sala-x-<id>') → definirConfig das chaves user.api.* → iniciar → aguardarAgente(…,180_000)
  // → enviarArquivo(<tar>,'/tmp/projeto.tar.gz')
  // → 'mkdir -p /srv && tar -xzf /tmp/projeto.tar.gz -C /srv && chown -R sala:sala /srv/projeto' (root)
  // → cada comando de receita.servicos (comoSala, pasta '/srv/projeto')
  // → enviarArquivo(<arquivo temporário>, '/srv/iniciar-aplicacao.sh'), com o conteúdo
  //     '#!/bin/bash\ncd /srv/projeto\nexec <receita.comando>\n'
  // → 'systemd-run --unit api-app --uid sala --setenv HOME=/home/sala
  //     --setenv K=V (um por variável da receita) /bin/bash -l /srv/iniciar-aplicacao.sh' (root)
  // → verificarProntidao a cada 2 s até devolver receita.prontidao.status
it('grava a etapa corrente em user.api.etapa e o tempo de cada etapa em user.api.tempos');
it('serviço que falha deixa a sala em falhou, com o comando e a saída de erro no motivo');
it('prontidão que estoura o limite deixa a sala em falhou, com as 40 últimas linhas de `journalctl -u api-app`');
it('criar com uma sala em criando, pronta ou pausada lança ErroDeSalaExistente');
it('criar com uma sala em falhou remove a que falhou antes de começar');
it('listar e obter reconstroem a sala a partir das chaves user.api.* da instância');
it('endereco devolve { host: ipv4, porta: receita.porta } para sala pronta e undefined para as demais');
it('pausar grava pausada e chama pausar; retomar grava pronta e chama retomar');
it('destruir remove a instância');
it('recuperar transforma em falhou toda sala em criando, com o motivo "A plataforma reiniciou durante a criação."');
```

As chaves de configuração da instância são `user.api.projeto`, `user.api.branch`, `user.api.commit`, `user.api.estado`, `user.api.etapa`, `user.api.motivo`, `user.api.criada-em` e `user.api.tempos` (JSON). As etapas medem: `vm` do `copiar` ao agente responder; `codigo` de `obterCodigo` ao `chown`; `servicos`; `aplicacao` do `systemd-run` à prontidão.

- [ ] **Step 6: Rodar e ver falhar.** `npm test -- tests/salas/gerente-incus.test.ts` → FAIL.
- [ ] **Step 7: Implementar `GerenteIncus`.** O comando da receita vai num arquivo para não depender de aspas aninhadas; os valores de `--setenv` passam por escape de shell. A montagem em segundo plano nunca deixa uma promessa rejeitada sem tratamento: toda falha termina em `falhou`.
- [ ] **Step 8: Rodar e ver passar.** `npm test -- tests/salas` → PASS.
- [ ] **Step 9: Commit.** `feat(salas): gerente de salas sobre o Incus`

---

### Task 7: Proxy do preview

**Files:**
- Create: `src/proxy/injecao.ts`, `src/proxy/proxy.ts`
- Test: `tests/proxy/injecao.test.ts`, `tests/proxy/proxy.test.ts`

**Interfaces:**
- Consumes: `Endereco` (Task 6).
- Produces:

```ts
// src/proxy/injecao.ts
export const TAG_DO_PREVIEW = '<script type="module" src="/_plataforma/preview.js"></script>';
export function injetarScript(html: string): string

// src/proxy/proxy.ts
export interface Proxy {
  tratarRequisicao(req: IncomingMessage, res: ServerResponse): Promise<void>;
  tratarUpgrade(req: IncomingMessage, socket: Duplex, cabeca: Buffer): Promise<void>;
}
export function criarProxy(resolverDestino: () => Promise<Endereco | undefined>): Proxy
export const PAGINA_DE_ESPERA: string;   // HTML com o texto "Aplicando alteração…" e a TAG_DO_PREVIEW
```

- [ ] **Step 1: Escrever os testes de `injetarScript`.**

```ts
it('insere a tag antes de </head>');
it('aceita </HEAD> em maiúsculas');
it('sem </head>, insere antes de </body>');
it('sem </head> nem </body>, devolve o HTML igual');
it('não insere duas vezes quando a tag já está presente');
```

- [ ] **Step 2: Rodar, ver falhar, implementar, ver passar.** `npm test -- tests/proxy/injecao.test.ts` → FAIL, depois PASS.
- [ ] **Step 3: Escrever os testes do proxy**, com um servidor HTTP local fazendo o papel da aplicação e o pacote `ws` para o WebSocket.

```ts
it('repassa método, caminho, consulta e corpo');
it('envia x-forwarded-proto e x-forwarded-host recebidos; sem eles, usa http e o Host da requisição');
it('acrescenta o endereço do cliente ao x-forwarded-for');
it('não repassa o cabeçalho authorization');
it('pede accept-encoding: identity à aplicação');
it('injeta a tag em resposta text/html e ajusta o content-length');
it('não altera resposta que não é HTML');
it('repassa 5 MB de application/octet-stream sem acumular', ...)   // o cliente recebe o primeiro bloco antes de a origem terminar de enviar
it('repassa set-cookie e o status de um redirecionamento sem seguir');
it('WebSocket: mensagens vão e voltam, e fechar de um lado fecha o outro');
it('aplicação fora do ar, pedido que aceita text/html: 503 com PAGINA_DE_ESPERA');
it('aplicação fora do ar, outro tipo de pedido: 502 sem corpo');
it('sem sala ativa, pedido que aceita text/html: 302 para /_plataforma/');
it('sem sala ativa, outro tipo de pedido: 404');
it('WebSocket com a aplicação fora do ar: o socket é encerrado sem derrubar o processo');
```

- [ ] **Step 4: Rodar e ver falhar.** `npm test -- tests/proxy/proxy.test.ts` → FAIL.
- [ ] **Step 5: Implementar `criarProxy` só com `node:http` e `node:net`.** HTML é acumulado para a injeção; o resto é encadeado com `pipe`. No upgrade, abrir um socket para a aplicação, reescrever a linha de requisição e os cabeçalhos com as mesmas regras e ligar os dois sockets.
- [ ] **Step 6: Rodar e ver passar.** `npm test -- tests/proxy` → PASS.
- [ ] **Step 7: Commit.** `feat(proxy): repasse de HTTP e WebSocket para a sala`

---

### Task 8: Servidor da plataforma

**Files:**
- Create: `src/servidor.ts`, `src/principal.ts`
- Test: `tests/servidor.test.ts`

**Interfaces:**
- Consumes: `Configuracao` (Task 1); `GerenteDeSalas`, `Sala`, `ErroDeSalaExistente` (Task 6); `Proxy`, `criarProxy` (Task 7).
- Produces:

```ts
export function criarServidor(d: { configuracao: Configuracao; gerente: GerenteDeSalas;
  verificarProntidao: (e: Endereco, caminho: string) => Promise<number | undefined>;
  caminhoDeProntidao: string; statusDeProntidao: number; pastaPublica: string }): http.Server
```

Rotas da plataforma:

| Método e caminho | Resposta |
|---|---|
| `GET /_plataforma/` | `public/sala.html` |
| `GET /_plataforma/<arquivo>` | arquivo de `public/`; 404 se não existir ou se o caminho sair da pasta |
| `GET /_plataforma/api/sala` | `200` com a sala ativa em JSON, ou `null` |
| `POST /_plataforma/api/sala` | `202` com a sala criada; `409` em `ErroDeSalaExistente` |
| `DELETE /_plataforma/api/sala` | `204`; destrói a sala ativa |
| `GET /_plataforma/api/sala/saude` | `200` com `{ "pronta": boolean }` |

A sala ativa, nesta fatia, é a única sala existente. A função que a escolhe recebe a requisição, para a fatia 3 trocá-la pela sala da sessão.

- [ ] **Step 1: Escrever os testes que falham**, com um `GerenteDeSalas` falso em memória e um servidor local como aplicação.

```ts
it('sem credenciais: 401 com WWW-Authenticate: Basic realm="API"');
it('com usuário ou senha errados: 401');
it('upgrade de WebSocket sem credenciais: resposta 401 e socket fechado');
it('GET /_plataforma/ devolve sala.html');
it('GET /_plataforma/../src/config.ts devolve 404');
it('GET /_plataforma/api/sala devolve null sem sala e a sala quando existe');
it('POST cria e devolve 202; com sala existente devolve 409');
it('DELETE destrói e devolve 204');
it('saude devolve pronta: true só com sala pronta e a prontidão respondendo o status esperado');
it('saude devolve pronta: false quando a prontidão não responde em 1 s');
it('qualquer caminho fora de /_plataforma/ vai para o proxy', ...)   // GET /conta/entrar chega à aplicação
it('caminho /_plataformaX não é da plataforma e vai para o proxy');
```

- [ ] **Step 2: Rodar e ver falhar.** `npm test -- tests/servidor.test.ts` → FAIL.
- [ ] **Step 3: Implementar `criarServidor`.** A comparação de usuário e senha usa `crypto.timingSafeEqual`. `src/principal.ts` carrega a configuração e a receita, monta `ClienteIncus`, `GerenteIncus` e o servidor, chama `gerente.recuperar()` e escuta na porta configurada.
- [ ] **Step 4: Rodar e ver passar.** `npm test` → PASS em tudo.
- [ ] **Step 5: Commit.** `feat(servidor): login único, rotas da plataforma e entrega ao proxy`

---

### Task 9: Tela da sala e script do preview

**Files:**
- Create: `public/sala.html`, `public/sala.js`, `public/preview.js`, `public/preview-estado.js`
- Test: `tests/public/preview-estado.test.ts`

**Interfaces:**
- Consumes: as rotas da Task 8.
- Produces:

```js
// public/preview-estado.js — módulo ES, usado pelo navegador e pelo teste
export function proximoPasso(estavaPronta, estaPronta)   // 'nada' | 'mostrar' | 'recarregar'
```

- [ ] **Step 1: Escrever o teste que falha.**

```ts
it('pronta → pronta: nada');
it('pronta → fora: mostrar');       // mostra "Aplicando alteração…"
it('fora → fora: nada');
it('fora → pronta: recarregar');
```

- [ ] **Step 2: Rodar, ver falhar, implementar `proximoPasso`, ver passar.** `npm test -- tests/public` → FAIL, depois PASS.
- [ ] **Step 3: Escrever `public/preview.js`.** A cada 2 s consulta `/_plataforma/api/sala/saude` e aplica `proximoPasso`: em `mostrar`, cobre a página com uma faixa "Aplicando alteração…"; em `recarregar`, chama `location.reload()`. Falha na consulta conta como "fora".
- [ ] **Step 4: Escrever `public/sala.html` e `public/sala.js`.** Duas colunas: à esquerda um painel de 360 px com o título "Sala", o estado e os botões; à direita o preview.

```
┌─ Sala ────────────┬───────────────────────────────────────────┐
│ Atividades Jurídicas                                           │
│ branch main · a1b2c3d                                          │
│                   │                                           │
│ ● Pronta          │   (iframe src="/")                        │
│                   │                                           │
│ [Encerrar sala]   │                                           │
│                   │                                           │
│ O chat entra na   │                                           │
│ próxima etapa.    │                                           │
└───────────────────┴───────────────────────────────────────────┘
```

  - Sem sala: o botão "Abrir sala" e, no lugar do preview, o texto "Nenhuma sala aberta."
  - `criando`: as quatro etapas em lista ("Preparando a máquina", "Copiando o projeto", "Iniciando os serviços", "Subindo a aplicação"), com a corrente destacada e o tempo das concluídas; consulta a API a cada 2 s.
  - `pronta`: o iframe aponta para `/`.
  - `falhou`: o texto "Não foi possível abrir a sala.", o motivo num bloco de texto e o botão "Tentar de novo".
  - "Encerrar sala" pede confirmação antes de chamar o `DELETE`.

  A conferência visual dos quatro estados acontece na Task 10, com uma sala de verdade.

- [ ] **Step 5: Commit.** `feat(sala): tela da sala e aviso de aplicação reiniciando`

---

### Task 10: Ponta a ponta na workstation e medições

**Files:**
- Create: `docs/medicoes/fatia-1.md`
- Modify: `infra/README.md`

- [ ] **Step 1 [workstation]: Subir a plataforma.** `npm run iniciar` → "plataforma ouvindo na porta 8080".
- [ ] **Step 2 [workstation]: Abrir uma sala pela tela** em `http://localhost:8080/_plataforma/`. As quatro etapas avançam e a sala chega a `pronta`; o iframe mostra a tela de login da aplicação.
- [ ] **Step 3 [workstation]: Usar a aplicação pelo preview.** Entrar com o diretor de desenvolvimento definido no `appsettings.Development.json` do projeto, abrir duas telas e confirmar que os botões respondem (é o WebSocket do Blazor passando pelo proxy).
- [ ] **Step 4 [workstation]: Conferir o aviso de reinício.** `incus exec sala-atividades-<id> -- systemctl restart api-app` → o preview mostra "Aplicando alteração…" e volta sozinho.
- [ ] **Step 5 [workstation]: Conferir a recuperação.** Parar e subir a plataforma com a sala aberta → a sala continua `pronta` e o preview funciona.
- [ ] **Step 6 [workstation]: Abrir o túnel.** `ngrok http --url=https://<domínio do ngrok> 8080`. De um aparelho fora da rede (celular em 4G), abrir `https://<NGROK_DOMINIO>/_plataforma/`, passar pelo login único e repetir o passo 3. **Este é o critério de pronto da fatia.**
- [ ] **Step 7: Registrar em `docs/medicoes/fatia-1.md`:** o tempo de construção da imagem base; o tempo de cada etapa de três aberturas de sala; o espaço que uma sala ocupa (`incus storage info api`); e o uso de CPU e memória da VM com a aplicação parada e durante a compilação. São os números que o ponto de validação da spec pede.
- [ ] **Step 8: Completar `infra/README.md`** com a operação do dia a dia: subir, abrir o túnel, onde ver o log da aplicação de uma sala (`incus exec <sala> -- journalctl -u api-app -f`) e como apagar tudo.
- [ ] **Step 9: Commit.** `docs(fatia-1): medições e operação`
