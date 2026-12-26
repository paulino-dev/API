# Preparo da workstation

As salas são VMs Incus na workstation Ubuntu. Todos os comandos abaixo partem da raiz do repositório.

## 1. Rodar o preparo

```bash
bash infra/preparar-host.sh
```

Rode com o seu usuário, não como root; o script pede a senha do `sudo`. Ele instala o Incus, o QEMU e o ZFS e cria o armazenamento `api` (150 GiB; exige mais que isso livre em `/var/lib`), a rede `apibr0`, a ACL `api-salas` e o perfil `api-sala`. Pode ser rodado de novo: o que já existe é mantido.

Na primeira vez o script inclui o seu usuário no grupo `incus-admin`. **Saia da sessão e entre de novo** antes de seguir. Depois, confira que o Incus roda VMs:

```bash
incus info | grep -i driver   # a linha cita qemu
```

## 2. Conferir o isolamento

Com duas VMs de teste (num script, acrescente `</dev/null` ao `incus launch`: ele lê a entrada padrão e ficaria esperando):

```bash
incus launch images:ubuntu/24.04 t1 --vm --profile api-sala
incus launch images:ubuntu/24.04 t2 --vm --profile api-sala
until incus exec t1 -- true 2>/dev/null; do sleep 2; done
until incus exec t2 -- true 2>/dev/null; do sleep 2; done
incus list                       # anote os endereços de t1 e t2
incus exec t1 -- sh -c 'apt-get update && apt-get install -y curl'

incus exec t1 -- curl -sS -m 10 -o /dev/null -w '%{http_code}\n' https://api.nuget.org/v3/index.json   # 200
incus exec t1 -- ping -c1 -W2 <IP da workstation na rede local>   # deve falhar
incus exec t1 -- ping -c1 -W2 <IP de t2>                          # deve falhar
ping -c1 -W2 <IP de t1>                                           # no host: deve responder

incus delete t1 t2 --force
```

## Se a VM ficar sem rede

Foi o caso nesta máquina. O `ufw` e o Docker podem bloquear o DHCP, o DNS ou a saída das VMs. Sintomas: `t1` sem endereço em `incus list`, ou o `apt-get` e o `curl` acima falhando. Nesse caso:

```bash
bash infra/preparar-host.sh --liberar-firewall
```

A opção só acrescenta regras da interface `apibr0`: no `ufw`, se estiver ativo, e na cadeia `DOCKER-USER`, se ela existir. Não altera nem remove regras, e não reinicia serviços. Depois, apague as VMs de teste e repita a verificação.

**As regras de `DOCKER-USER` não sobrevivem a um reinício da máquina** (as do `ufw`, sim). Depois de reiniciar, rode de novo o preparo com `--liberar-firewall`.

## 3. Configurar, cadastrar o projeto e construir a imagem base

```bash
npm install
cp -n .env.exemplo .env
cp -n config/projeto.exemplo.json config/projeto.json
```

Preencha os dois arquivos; nenhum deles é versionado. No `.env`, `GITHUB_TOKEN` é a chave do repositório do projeto (as permissões estão em "Branch da sala" e "Pontos e issues", na seção 5), e `ANTHROPIC_API_KEY` é a chave da API da Anthropic, usada pelo agente das salas; as duas só servem para cadastrar o projeto, logo abaixo. `API_USUARIO` (um e-mail) e `API_SENHA` (de 10 a 200 caracteres) são o login do primeiro administrador, criado na primeira subida; depois dela, são ignoradas e podem ser apagadas do arquivo. No `config/projeto.json`, `modelo` e `tetoPorSalaUsd` (gasto máximo de cada sala, em dólares) são opcionais, e o modelo precisa estar na tabela de `src/portao/precos.ts`; `repositorio` é o endereço `https://github.com/…`, e os outros caminhos partem da raiz do repositório. Nesta máquina a porta 8080 já é de outro serviço, por isso use `API_PORTA=8480` no `.env`.

**Dados fictícios.** Dois arquivos dentro de `config/`, apontados no `config/projeto.json`, fazem toda sala abrir preenchida: `dadosFicticios`, um script SQL aplicado depois que a aplicação cria as tabelas (com o `aplicarDados` da receita; use uma transação só), e `demonstracao`, os usuários que a tela mostra em "Entrar como" e com que o agente fotografa a aplicação. Eles não são versionados porque revelam o banco e os usuários do projeto: crie o `.sql` a partir das tabelas do projeto, só com dados inventados, e copie `config/demonstracao.exemplo.json` para `config/demonstracao.json`, ajustando a tela de entrada (seletores CSS) e os usuários que o script cria. Sem eles, apague as duas linhas do `config/projeto.json`, e a sala abre com o banco vazio. Uma mudança no `demonstracao.json` já vale para a tela na próxima vez que a sala for aberta no navegador; a captura do agente usa a da criação da sala.

**Banco.** É um PostgreSQL próprio da plataforma, o contêiner `api-banco`, que só escuta em `127.0.0.1:5471`. No `.env`, `API_BANCO_SENHA` é a senha com que ele é criado, e `API_BANCO` é o endereço completo, com a mesma senha. Gere uma com `openssl rand -hex 24`. Depois:

```bash
docker compose -f infra/compose.yaml up -d --wait
```

Ele volta sozinho quando a máquina reinicia. Os testes (`npm test`) também o usam, cada um num esquema temporário.

**Cadastrar o projeto.** Os projetos ficam no banco, com as chaves cifradas. Este comando leva para lá o que está em `config/projeto.json`, `GITHUB_TOKEN` e `ANTHROPIC_API_KEY`:

```bash
npm run importar-projeto
```

Se o projeto já existe, ele avisa e não altera nada. Ele também pode ser cadastrado, sem esses arquivos, na página de administração (seção 5), que é onde se muda qualquer projeto depois. A partir daí, a plataforma e a imagem base só leem o banco. **Depois de conferir que a plataforma sobe com o projeto (seção 4), apague as três fontes**: o arquivo `config/projeto.json` e as duas linhas do `.env`. Antes disso, guarde a cópia da chave mestra (seção 5). Os arquivos de `receitas/` e os de dados fictícios continuam sendo lidos do disco: não os apague.

A imagem base é de cada projeto, e o comando recebe o id dele; sem o id, mostra os cadastrados:

```bash
npm run imagem-base -- <id>
```

Além dos pacotes, a imagem base leva o código do projeto, os pacotes dele já baixados e a primeira compilação, para a sala abrir mais rápido. Ela **contém uma cópia do código privado do projeto**: trate-a como a pasta de dados. Leva também o serviço do agente, com as dependências e o navegador dele.

O comando constrói uma imagem candidata, `api-nova-<id>`, abre com ela uma VM de prova, `prova-<id>-…`, e só troca a imagem em uso se a prova passar: a página inicial abre sem erro e cada usuário de demonstração consegue entrar. Para provar também que publicar e desfazer funcionam, passe um JSON com uma mudança de teste, **guardado fora deste repositório**, que é público:

```bash
npm run imagem-base -- <id> /caminho/mudanca.json
# {"arquivo": "src/inicio.html", "de": "Bem-vindo", "para": "Bem-vindo à prova", "pagina": "/"}
```

`de` é trocado em todo o arquivo, e `para` tem de aparecer em `pagina`, vista pelo primeiro usuário de demonstração. Depois de desfeita a mudança, a página precisa voltar a mostrar o que mostrava: prefira em `de` um texto visível nela. As salas continuam abrindo com a imagem de antes, e as abertas não mudam; durante a troca, que leva segundos, a sala nova espera. O comando só começa se houver uma vaga de sala ativa e nenhum preparo em andamento; ele confere uma vez, sem reservar, e uma sala aberta naquele instante ainda pode passar do limite por uma. Enquanto constrói ou prova, ocupa essa vaga e, no disco, o espaço de mais uma imagem; a VM de prova é um clone dela e ocupa só o que mudar. A imagem que sai do uso é apagada logo depois da troca. As salas abertas ou pausadas que vieram dela continuam funcionando: o ZFS guarda o disco de que dependem, e o espaço só volta quando a última delas for encerrada. Se o Incus recusar a remoção, a imagem nova continua valendo, e a plataforma ou o comando tenta de novo na próxima vez. Com `Ctrl+C`, ele apaga o que criou; o que sobrar de uma queda a plataforma apaga sozinha, em minutos, ou o comando, na próxima vez. **A plataforma que estiver no ar precisa ser desta versão**: a de antes não espera a troca, e uma sala aberta naqueles segundos pode falhar. O comando confere antes se há 10 GiB livres no armazenamento das salas (30 GiB, se ele fizer cópias inteiras, como o `dir`). Se já houver uma `api-base-<id>` que não seja a imagem do projeto, ele se recusa a começar e não mexe nela.

Para desenvolver a plataforma, `npm run tipos` confere também o serviço do agente e depende dos pacotes dele:

```bash
npm ci --prefix agente --ignore-scripts
```

## 4. Subir a plataforma e o túnel

**Vindo da fatia 2, siga antes "Atualizar da fatia 2", no fim desta seção.**

Com o banco no ar:

```bash
npm run iniciar
```

Em outro terminal, abra o túnel para a mesma porta do `.env`:

```bash
ngrok http --url=https://<domínio> 8480
```

**Primeiro administrador.** Na primeira subida, com o banco ainda sem ninguém, ele nasce de `API_USUARIO` e `API_SENHA`; se faltar uma delas ou o formato não servir, a plataforma não sobe e diz qual. Depois disso as duas são ignoradas: mudá-las no `.env` não muda a senha de ninguém. Troque a sua na aba Pessoas.

**Só uma plataforma por Incus.** Não suba uma segunda, nem para testar em outra porta: cada uma confere todas as salas do Incus, dá como falha a que a outra está criando e não sabe das retomadas dela.

**Nada levanta a plataforma sozinha.** Ela para com `Ctrl+C`, com o fechamento do terminal, com um reinício da máquina ou com uma falha inesperada: nesta última, ela registra "A plataforma vai parar por uma falha inesperada", com o motivo, grava as contas, fecha o banco e sai com código 1, em no máximo 9 segundos. Enquanto ela está parada, ninguém entra, mas as salas continuam no Incus e um pedido em andamento ao agente espera por ela. Para voltar, `npm run iniciar` de novo; se a falha se repetir, guarde o que saiu no console.

A plataforma sobe mesmo sem projeto cadastrado; quem não está ligado a nenhum vê "Você ainda não tem acesso a nenhum projeto. Fale com a equipe.".

A plataforma fica em `https://<domínio>/_plataforma/`, que é a página de início: as salas da pessoa, com a situação de cada uma, e "Abrir sala". Cada sala tem o próprio endereço, `/_plataforma/sala.html?sala=<id>`. O resto do domínio é a aplicação da sala em que a pessoa entrou por último. Na primeira visita, o plano gratuito do ngrok mostra uma página de aviso; toque em "Visit Site".

**A página da aplicação.** Dentro da sala, acima da aplicação, um campo mostra a página aberta e leva a outra: escreva o caminho, como `/clientes`, e toque em "Ir". Um endereço com `localhost`, como os da documentação do projeto, também serve; um de fora da aplicação é recusado. A sala abre na página inicial. Se ela não for uma página, como numa API que só responde um texto, abre no caminho de `prontidao` da receita, se ele for uma.

O túnel deixa a plataforma acessível pela internet, protegida pelo login de cada usuário. Feche-o (`Ctrl+C`) quando não estiver usando. A cota gratuita do ngrok conta requisições, e as páginas de início e da sala consultam o estado enquanto estão visíveis: feche a aba quando terminar.

### Atualizar da fatia 2

As salas da fatia 2 têm a chave da Anthropic dentro delas, não têm dono e têm um agente que não fala com esta versão: a plataforma nova não as usa, e a única coisa a fazer com elas é encerrá-las. **Não as encerre pela versão antiga**, que apaga a VM sem guardar nada: a nova guarda antes as alterações do código. O projeto, as chaves e o login passam do `.env` e do `config/projeto.json` para o banco.

1. Pare a plataforma antiga, sem encerrar as salas.
2. Traga o código novo e rode `npm install`.
3. No `.env`, acrescente `API_BANCO_SENHA` e `API_BANCO` (seção 3, "Banco"). `API_USUARIO` precisa ser um e-mail, e `API_SENHA`, ter de 10 a 200 caracteres: são o primeiro administrador. As outras linhas novas do `.env.exemplo` são opcionais. Mantenha o `API_DADOS` que já usava.
4. Suba o banco, esperando ele ficar pronto, e leve o projeto para ele:
   ```bash
   docker compose -f infra/compose.yaml up -d --wait
   npm run importar-projeto
   ```
5. Suba a plataforma (`npm run iniciar`) e entre com o e-mail e a senha do `.env`.
6. Na aba Salas da administração, encerre todas as que aparecem "sem dono". Confira a aba mesmo que o console não diga nada: ele só avisa das que estavam prontas ou pausadas, e não das que falharam ou estão desligadas.
7. Para cada uma, confira que `dados/salas/<id>/alteracoes.patch` existe. Vazio, ninguém tinha mudado o código; a que falhou ao abrir não tem o arquivo. Se a administração disser que não foi possível guardar uma cópia, o motivo está no console, e essas alterações se perderam com a VM.
8. Com nenhuma `sala-…` no `incus list`, refaça a imagem base, que também mudou: `npm run imagem-base -- <id>`, com o `id` do `config/projeto.json`. Levou cerca de 5 minutos nas medições. Não abra sala antes disso: ela viria da imagem antiga.
9. Guarde a cópia da chave mestra (seção 5) e só então apague as três fontes: `config/projeto.json`, `GITHUB_TOKEN` e `ANTHROPIC_API_KEY`.
10. Troque a chave da Anthropic: a antiga esteve dentro das salas. Crie outra no painel, cadastre-a na aba Projetos e apague a antiga.
11. Cadastre os clientes na aba Pessoas, com os projetos de cada um.

O roteiro nunca foi executado do começo ao fim. O encerramento de uma sala antiga (passos 6 e 7) foi provado com um Incus simulado e com uma sala atual sem dono e sem a marca do portão, não com uma da fatia 2.

As conversas antigas continuam em `dados/salas/`, mas não aparecem na administração, que só lista as salas do banco.

## 5. Operar no dia a dia

Cada pessoa abre as próprias salas, nos projetos a que está ligada; o administrador abre em qualquer projeto e pode entrar em todas. O navegador fica em uma sala por vez: entrar em outra, numa segunda aba, troca a da primeira, que avisa e oferece voltar. A página de início mostra só as salas da própria pessoa, também para o administrador; na de outra pessoa ele entra pela página de administração.

**Administração.** O link "Administração", no topo, leva a `/_plataforma/admin.html` e só aparece para o administrador; para os outros, o endereço não existe. Nada ali é apagado, só desativado, a não ser as anotações do conhecimento. São quatro abas:

- **Projetos:** cadastro, edição, gasto somado de todas as salas e "Desativar" (ninguém abre sala nova; as abertas continuam). Das chaves, a tela só mostra se estão cadastradas e os 4 últimos caracteres. Na edição, o campo vazio mantém a atual, mas mudar para outro repositório exige informar de novo a chave do GitHub, para a guardada não ir parar nele; toque também em "Preparar de novo", porque a imagem base tem o código do anterior. Os arquivos da receita e dos dados fictícios continuam no disco: a tela só guarda o caminho deles. A receita que o agente escreve no preparo vale mais que a do arquivo, e a tela diz qual está em uso e mostra o ajuste que ela faz no código, se houver. Se faltar a imagem base e já houver receita, a tela mostra o comando a rodar aqui. O preparo de cada projeto aparece junto dele, com a situação, o tempo e o gasto, atualizado a cada 5 segundos enquanto há algum em andamento: "Cancelar", "Responder", "Tentar de novo", "Preparar de novo" e "Estudar o projeto". O projeto que nunca ficou pronto não aparece para abrir sala.
- **Pessoas:** cadastro de clientes e administradores, os projetos de cada cliente, "Definir nova senha" e "Desativar". Senha nova, papel novo ou desativação derruba na hora o que a pessoa tiver aberto. A senha não é mostrada depois: passe-a à pessoa. Ninguém desativa a si mesmo nem muda o próprio papel, e sempre sobra um administrador ativo. Para trocar a própria senha é preciso informar a atual.
- **Salas:** as abertas de todos e as encerradas, com dono, situação, gasto e teto. "Entrar", "Aumentar teto", "Conversa" (só leitura, também a da encerrada), "Pontos (n)", nas que têm algum ("Mudanças fora da lista (n)", nas que só têm mudanças que não entraram em ponto nenhum), e "Encerrar". A sem dono só pode ser encerrada: é uma da fatia 2, ou uma que continua no Incus mais de 1 minuto depois de encerrada, e que por isso ainda ocupa uma vaga (nesse caso ela aparece nas duas listas). "Situação desconhecida" é a sala que o Incus está removendo, ou todas elas quando ele não responde.
- **Conhecimento:** o que o agente anotou, em duas listas. A de produto só volta para o próprio projeto. A técnica que vem de um preparo vale logo para todos; a que vem de uma sala só vai aos outros depois de "Usar em outros projetos", e atualizá-la numa sala não muda o que eles recebem até novo toque. "Corrigir" faz o seu texto prevalecer: o que o agente trouxer depois sobre o mesmo assunto aparece como proposta, para aceitar ou descartar. Se os outros projetos já recebiam aquela versão, passam a receber a corrigida. "Apagar" vale para todos e não tem volta. A plataforma recusa anotação com formato de chave, com uma das chaves do projeto ou, na técnica, com o nome, o repositório ou o identificador do projeto. Se ele mudar de nome e uma versão liberada passar a citá-lo, ela deixa de ir aos outros projetos e aparece marcada, com o que fazer. Cada projeto guarda até 200 anotações de cada lista: no limite, só as que existem são atualizadas, é preciso apagar alguma para caber outra, e a aba avisa. O filtro não pega tudo: leia antes de liberar. As anotações chegam ao fim de cada pedido, quando a plataforma se liga à sala e antes de encerrá-la; as recusadas aparecem no log, com o motivo e sem o conteúdo. Uma sala nova já abre com o conhecimento do projeto e o técnico das tecnologias que a receita informa em `tecnologias`; nas abertas antes disso, o agente não anota.

**O que o cliente não vê.** O gasto, a branch, o endereço e o atraso dela no GitHub, o commit, a issue de um ponto, o atraso dela e o motivo técnico de uma falha só são enviados ao administrador. O motivo de uma sala que não abriu vai também para o log da plataforma, porque "Tentar de novo" a apaga.

**Limites.** No `.env`, `API_SALAS_ATIVAS` (3) é quantas salas podem estar em criação ou prontas ao mesmo tempo, e `API_SALAS_TOTAL` (8), quantas podem existir, contando as pausadas, as que falharam e as sem dono: todas ocupam a máquina. O preparo de um projeto ocupa uma das ativas enquanto trabalha, e nenhuma enquanto espera na fila ou por uma resposta; como é um por vez, as outras ficam para os clientes. Com as vagas esgotadas, a página de início avisa e só deixa abrir outra sala quando uma ficar livre. Estes e os dois prazos abaixo valem depois de reiniciar a plataforma.

**Pausa.** Depois de `API_PAUSA_APOS_MIN` minutos sem uso (30), a sala é pausada: a VM é congelada (`incus pause`), deixa de contar entre as ativas e continua ocupando memória e uma vaga no total. É uso entrar na sala, tocar, digitar ou rolar na tela dela ou dentro da aplicação, e um pedido ao agente, ao ser aceito e ao terminar; uma aba aberta e parada não é. Enquanto o agente trabalha, ou sem saber se ele trabalha (a plataforma acabou de subir, ou o agente não responde), a pausa espera, mas no máximo até 2 horas depois do último uso: o que o agente diz vem da VM, que não é confiável. Se a plataforma reiniciar no meio de um pedido, o fim dele não conta como uso. Nos 5 primeiros minutos depois de a plataforma subir, nenhuma é pausada. O botão "Continuar" a traz de volta em alguns segundos, se houver vaga entre as ativas. Não use `incus pause` nem `incus resume` numa sala: a plataforma não acerta o relógio dela nem sabe que ela mudou.

**Uso que não é percebido.** Dentro da sala, o uso da aplicação é visto pela própria tela. Numa aba só com a aplicação, quem avisa é um script que a plataforma põe na página. Se a CSP da aplicação o proibir, se a página passar de 10 MB ou se não tiver `</head>` nem `</body>`, só contam os links e formulários que levam a outra página; quem ficar mais de 30 minutos na mesma pode ver a sala pausar, e volta com "Continuar". O mesmo vale, dentro da sala, para um site de outra origem ou um iframe da aplicação em que o script não rode.

**Encerramento por prazo.** Depois de `API_ENCERRAR_APOS_DIAS` dias sem uso (7), a sala é encerrada, pausada ou não. O tempo com a plataforma desligada conta, mas nada é encerrado nos 5 primeiros minutos depois de ela subir. O que mudou no código desde a abertura da sala fica em `dados/salas/<id>/alteracoes.patch`, também quando ela é encerrada pelo botão. Se não for possível guardar (falha do git ou mais de 50 MB), o prazo não a encerra: o motivo vai para o log e aparece na aba Salas da administração, até alguém usar a sala ou a plataforma ser reiniciada, e a plataforma tenta de novo no dia seguinte. Pelo botão, ela é encerrada assim mesmo, e as alterações se perdem: quem encerrou lê "A sala foi encerrada, mas não foi possível guardar uma cópia das alterações.", o aviso fica na sala encerrada, na aba Salas, e o motivo vai para o log. A plataforma tenta guardar por no máximo 75 segundos. O encerramento inteiro cabe em 115, porque a tela espera 120: 25 ficam reservados para remover a VM, e o que se esperar por ela (se ainda estava sendo desligada, por exemplo) sai do tempo de guardar. Se sobrarem menos de 60 segundos para guardar, ela não é encerrada, para não perder as alterações numa tentativa curta demais. Nesse caso, ou se o prazo vencer, a tela mostra o erro, a sala continua na lista, e é só encerrar de novo; o motivo vai para o log. As instâncias sem dono não têm prazo. O arquivo vem de dentro da VM, que não é confiável: leia-o antes de aplicá-lo em algum lugar.

**Branch da sala.** Cada vez que o agente publica algo, ou o desfaz, a plataforma leva a sala para a branch `sala/<id>` do repositório do projeto, com um commit por publicação. No fim de cada pedido, ao encerrar e quando a conversa com a sala é retomada, ela também compara a sala com a branch, porque uma publicação que não subiu, ou foi interrompida, pode mudar o código sem aviso. Ela só grava nessas branches, e nunca apaga nenhuma. O que alguém enviar direto a uma delas é sobrescrito no próximo envio da sala: para continuar o trabalho, crie outra a partir dela. A sala que não publicou nada não cria a dela, e a que desfez tudo volta ao commit em que abriu. Se a receita do projeto tiver um `ajuste`, ele aparece na branch como o primeiro commit, "Ajuste para rodar na sala". Quem envia é a plataforma: a chave do GitHub não entra na sala.

- **Permissões da chave.** Uma *fine-grained*, só para esse repositório, com **Contents: Read and write** e, para os pontos virarem issues, **Issues: Read and write** (veja "Pontos e issues"). Não dê a permissão *Workflows*: sem ela, o GitHub recusa o envio que mexer em `.github/workflows`. Para preparar o projeto e abrir salas, só ler já basta; a escrita serve para a branch. O que a chave pode fazer é conferido ao salvar o projeto, quando a plataforma sobe e, se ela só lia, a cada alteração de uma sala; o resultado aparece na aba Projetos.
- **Automações.** As que o repositório roda a cada branch nova ou a cada push rodam também com o código feito nas salas. Confira, antes de dar a permissão, se nenhuma publica ou usa segredos nesse caso.
- **Para desligar,** use uma chave com Contents: Read-only: nada é copiado nem enviado, e as alterações continuam só no `alteracoes.patch`. Ao dar a permissão de novo, salve o projeto: o que mudou nas salas ainda abertas vai em seguida.
- **Onde ver.** Na aba Salas, "Branch no GitHub" abre a branch, também a da sala encerrada. Quando ela está atrasada, o motivo aparece ali, e o detalhe técnico vai para o log. Falha passageira (rede, GitHub fora do ar) é tentada de novo em 1, 5 e 15 minutos e depois a cada hora. A que não se resolve sozinha (uma regra do repositório, um segredo ou mais de 50 MB no que seria enviado) espera a próxima alteração da sala; a recusa da chave, também a chave nova.
- **Ao encerrar,** o último envio tem até 15 segundos, tirados dos 115, e não impede o encerramento. O que não couber continua depois, a partir da cópia em `dados/salas/<id>/commits.bundle`, por até 7 dias; então a plataforma desiste, apaga a cópia, e o motivo fica na sala. A desligada (depois de um reinício da workstation) só é ligada para isso se faltar enviar algo. O `alteracoes.patch` é guardado de qualquer jeito.
- **Se o projeto mudar de repositório,** as salas que já estavam abertas não enviam mais nada: o código delas é do anterior. Nas que já existiam quando a plataforma passou a ter esta função, vale o repositório que o projeto tinha nessa subida.

**Pontos e issues.** Cada ponto que o cliente envia vira uma issue no repositório do projeto, e uma só. Quem cria é a plataforma, uma por vez; a chave do GitHub não entra na sala.

- **Permissões da chave.** **Issues: Read and write**, para criar as issues, e **Contents: Read and write**, para anexar as imagens (é a mesma da branch). As issues precisam estar ligadas no repositório. O que a chave pode fazer é conferido ao salvar o projeto e quando a plataforma sobe; o resultado aparece na aba Projetos, que também avisa se o repositório é público.
- **Imagens.** O antes e o depois são anexados pelo programa `gh`, que é opcional. Ele precisa conhecer a opção `--attach` do `gh issue edit`; a versão testada foi a 2.103.0. Não é preciso entrar com uma conta: a plataforma usa a chave do projeto, nunca a conta do `gh` desta máquina. Sem o `gh`, ou se o anexo falhar, a issue é criada do mesmo jeito, sem as imagens, que continuam em "Pontos", na aba Salas, com o motivo. São até 3 tentativas, em cerca de 6 minutos quando o GitHub não pede para esperar mais. Instalar o `gh` depois só vale para os próximos envios.
- **Fila.** Fica no banco e continua de onde estava quando a plataforma volta. Falha passageira (rede, GitHub fora do ar) é tentada de novo em 1, 5 e 15 minutos e depois a cada hora, ou quando o GitHub pedir. Se não se sabe se a issue chegou a ser criada, a plataforma a procura no repositório antes de criar outra.
- **Projeto parado.** Quando a falha depende de alguém (chave recusada ou sem permissão, issues desligadas, repositório arquivado), os envios daquele projeto esperam, e os dos outros continuam. Resolva a causa e **salve o projeto de novo**, mesmo sem mudar nada: a fila anda na hora. Sem isso, ela confere sozinha a cada hora. Se o problema é do conteúdo de um ponto, como uma chave no texto, só ele espera: devolva-o ao cliente.
- **Onde ver.** Na aba Salas, a sala avisa quantos pontos enviados estão atrasados, e "Pontos (n)" mostra cada um, também os da encerrada: situação, quem enviou, link da issue, motivo do atraso, imagens e commits, além das mudanças que ficaram fora da lista. O motivo do atraso vai também para o log, menos o do ponto que só espera a issue de outro. A lista não se atualiza sozinha: feche e abra de novo.
- **"Devolver ao cliente"** tira um ponto da fila, e ele volta para a lista da sala, sem ser enviado. Só aparece enquanto é certo que a issue não existe. Numa sala encerrada, ninguém poderá enviá-lo de novo.
- **Se o endereço do repositório mudar,** os pontos das salas que já estavam abertas não vão para o novo: ficam em "Não foi possível enviar". Se o projeto voltar ao endereço da sala, eles voltam para a fila. Quando a issue pode ter sido criada no anterior, o motivo diz para conferir lá.

A imagem base não precisa ser refeita por causa da branch nem dos pontos, e as colunas novas do banco são criadas na primeira subida. As salas abertas antes de haver pontos continuam funcionando, sem eles.

**Depois de reiniciar a workstation.** O contêiner `api-banco` volta sozinho; a plataforma e o túnel, não. Nesta ordem:

1. Se o preparo foi feito com `--liberar-firewall`, rode-o de novo com a opção: as regras de `DOCKER-USER` se perdem no reinício.
2. `npm run iniciar`, e o túnel em outro terminal. Os logins continuam valendo.
3. As salas que estavam prontas ou pausadas não voltam, porque a aplicação só é iniciada na abertura. Elas passam a dizer que não podem mais ser retomadas, e é preciso encerrá-las para abrir outra. Ao encerrar, a plataforma liga a VM só para guardar as alterações do código, o que leva cerca de 13 segundos, em vez de 1. Isso pode falhar: numa queda de energia, o disco da VM pode ter ficado com o repositório danificado. Nesse caso a sala é encerrada sem a cópia, e a tela e a aba Salas avisam. Já a mudança publicada nos últimos segundos antes da queda pode se perder sem aviso nenhum: o repositório volta inteiro, mas no ponto anterior. Para tentar recuperar algo à mão, faça-o antes de encerrar. Se o Incus ligar sozinho a VM de uma delas, a plataforma a desliga em cerca de um minuto.

As salas abertas antes de a plataforma guardar em que partida da workstation cada uma foi ligada (a fatia 2 e o começo da 3) não têm essa marca: ligada sozinha pelo Incus, uma delas parece pronta e não responde. Encerre-a.

**Sala apagada por fora.** Com `incus delete`, ela sai da plataforma na próxima consulta ao Incus que der certo. Com o Incus fora do ar, nenhuma sala é dada como encerrada.

A sala continua no ar quando a plataforma para (`Ctrl+C`); ao subir de novo, a plataforma a reencontra.

```bash
incus list                                                    # as salas têm nome sala-<projeto>-<id>
incus exec <sala> -- journalctl -u api-app -f                 # log da aplicação
incus exec <sala> -- systemctl restart api-app                # reiniciar a aplicação, com os processos de apoio
incus exec <sala> -- journalctl -u api-app-<nome> -f          # log de um processo de apoio da receita, como a API
incus exec <sala> -- su - sala -c 'cd /srv/projeto && docker compose logs'   # log dos serviços do projeto
incus exec <sala> -- su - sala                                # terminal dentro da sala
incus storage info api                                        # espaço usado
```

O registro da sala (`journalctl`) fica só em memória, até 64 MB, e não sobrevive a um reinício da VM.

**Sala parada em "Subindo a aplicação".** Veja o log da aplicação. Se ela caiu ao iniciar, o `dotnet watch` fica esperando um arquivo mudar e a sala só falha ao fim do prazo da receita (10 minutos). Corrigida a causa antes desse prazo, `systemctl restart api-app` retoma: a plataforma reconhece a aplicação assim que ela responde. Depois que a sala falhou, reiniciar a aplicação não a recupera: use "Tentar de novo" na tela, que apaga a sala e cria outra.

**Imagem base.** Refaça com `npm run imagem-base -- <id>` (seção 3) quando a receita mudar em `preparo`, em `aquecimento` ou em `ajuste`, quando o log da plataforma avisar que as dependências do agente mudaram, ou quando o projeto tiver andado muito desde a última vez: a sala recebe o código atual, mas recompila e baixa tudo o que mudou. Uma imagem criada antes desta versão da plataforma também precisa ser refeita. As `variaveis` são as da aplicação, e também chegam a `servicos`, `aplicarDados` e `aquecimento`; as que o `aquecimento` usa pedem uma imagem nova. Mudanças em `servicos`, `variaveis` e `comando` valem para as próximas salas, sem reiniciar a plataforma. A chave do GitHub também vale para as próximas salas; a da Anthropic, na hora.

**Receita.** O que toda VM precisa (git, o Node do agente, o acesso ao registro e a permissão para reiniciar a aplicação) está em `PREPARO_COMUM`, em `src/salas/imagem-base.ts`; em `preparo` fica só o que é do projeto. O Node do agente não entra no PATH: o projeto que usa Node instala o dele. Em `apoio` ficam os outros processos da aplicação, cada um com a porta dele; se tiver `caminhos`, como `/api`, precisa ouvir em `0.0.0.0`. O `ajuste` é um patch que vira um commit em toda sala; quando o código muda e ele não se aplica mais, a sala não abre, e a falha diz isso.

**Segredos de teste.** No cadastro do projeto, em Administração, com nome e valor, até 20. Só valores de teste: um cliente insistente pode vê-los na sala. Ficam cifrados no banco, e a tela só mostra os nomes. Entram na VM do preparo, na imagem base durante a construção, na sala de prova e nas salas novas, em `/etc/api-app.env`, com as `variaveis` da receita, e a aplicação, `servicos`, `aplicarDados`, `aquecimento`, `compilar` e `desfazerBanco` os recebem como variáveis de ambiente; se uma variável da receita tiver o mesmo nome, vale o segredo. As salas já abertas ficam com os que tinham. A plataforma recusa a anotação e o envio ao GitHub que tragam um valor, e o esconde nos motivos de falha e no chat, mas só a partir de 10 caracteres: um valor como `postgres` aparece por acaso em muito texto. Depois de trocar ou remover um segredo, refaça a imagem base: o `aquecimento` pode ter gravado o valor antigo nela. O valor trocado ou removido continua guardado, cifrado, e é barrado do mesmo jeito, porque uma sala aberta ainda pode tê-lo: ficam os 50 últimos de cada projeto. Se um valor não puder ser decifrado, os envios e as anotações do projeto param, com o motivo na sala e no log, até o segredo ser cadastrado de novo ou removido; o valor antigo, então, não é mais procurado, e a tela avisa.

### O agente da sala

O serviço do agente roda dentro da VM, na unidade `api-agente`. Se ele não iniciar, a sala abre assim mesmo, e o motivo vai para o log da plataforma.

```bash
incus exec <sala> -- journalctl -u api-agente -f              # log do agente
incus exec <sala> -- systemctl restart api-agente             # reiniciar; um pedido em andamento é dado como falho
```

**Conversas.** A plataforma guarda a de cada sala em `dados/salas/<id>/eventos.jsonl` (ou na pasta de `API_DADOS`), e ela continua lá depois que a sala é encerrada. O administrador a lê na aba Salas. Para apagar uma, apague a pasta `<id>`.

**Chave da Anthropic.** Ela não entra na sala. O agente chama uma porta local da VM, e quem leva a chamada à Anthropic é a plataforma, por conexões que ela mesma abre até a sala (a porta 5190, a do serviço do agente): a VM continua sem alcançar a workstation. A chave só é posta na saída, e uma trocada no cadastro vale na chamada seguinte, também nas salas abertas. Qualquer programa da sala alcança essa porta, inclusive a aplicação; por isso a plataforma confere cada chamada: só o modelo com que a sala foi aberta e o Haiku que o SDK usa em tarefas pequenas, sem ferramentas que a Anthropic executa e sem opções que mudam o preço. Mantenha, mesmo assim, o **limite de gasto no painel da Anthropic**, com uma chave só para as salas.

**Gasto.** Quem conta é a plataforma, pelo uso que cada resposta informa e pela tabela de `src/portao/precos.ts`: se a Anthropic mudar os preços, atualize-a. Cada pedido custou de US$ 0,03 a US$ 1,00 nas medições (`docs/medicoes/fatia-2.md`).

O teto é conferido antes de cada chamada, e a que já começou vai até o fim. Uma chamada só começa ao lado de outra se o máximo que ela pode custar couber no que resta: **o teto só pode ser passado por uma chamada**. O pior caso dela, com a janela do modelo cheia e a maior saída, é de cerca de US$ 12. O resumo da conversa feito no servidor da Anthropic, que o agente não usa, é recusado, porque dobraria esse valor. Nas medições, um pedido inteiro ficou em até US$ 1,00. Com o saldo baixo, uma segunda chamada simultânea espera e tenta de novo; cada sala faz até quatro ao mesmo tempo.

Uma resposta interrompida não diz quanto gerou. Conta o que chegou e, pelo que estava sendo gerado sem aparecer, 300 tokens por segundo (`TOKENS_POR_SEGUNDO`, em `src/portao/uso.ts`; o medido foi de até 185): interromper custa um pouco mais do que o real. Se nem o custo da entrada chegou em 5 minutos, ele é estimado para mais, pelo tamanho do pedido, e o log avisa; ao parar a plataforma, que não pode esperar, a estimativa é próxima do real. Se o banco falhar, o valor fica na memória, conta no teto e é gravado depois. Ao parar com `Ctrl+C` ou `kill`, a plataforma leva alguns segundos fechando as chamadas e gravando as contas, e o pedido em andamento é retomado pelo agente quando ela volta. Numa queda, perde-se o que as respostas em andamento geraram nos últimos 5 segundos, a chamada cuja resposta ainda não tinha começado e o que ainda não tinha ido para o banco.

Quando a sala chega ao teto, o chat explica e recusa novos pedidos, e a aplicação continua no ar. Aumentar o teto da sala libera a mesma sala no pedido seguinte. O da sala muda na aba Salas da administração, e precisa ser maior que o gasto; o do projeto, na aba Projetos, só vale para as próximas salas. O máximo dos dois é de US$ 1.000 (`TETO_MAXIMO_USD`, em `src/teto.ts`).

**Preparo.** O agente que descobre como rodar um projeto está em "O preparo dos projetos", no fim desta seção.

**Login.** Cada pessoa entra com o e-mail e a senha dela, e a sessão vale por 7 dias desde o último uso; reiniciar a plataforma não a derruba. Depois de 10 senhas erradas em 5 minutos, a origem fica bloqueada até as falhas saírem dessa janela, e o e-mail também, venham de onde vierem. A senha atual, pedida a quem troca a própria, conta junto. Reiniciar a plataforma libera os dois. Com o banco fora do ar, a plataforma responde que está sem acesso a ele e volta sozinha quando ele voltar.

**Chave mestra.** `dados/chave-mestra` cifra as chaves do GitHub e da Anthropic cadastradas nos projetos. É criada na primeira subida, ou no `importar-projeto`, na pasta de `API_DADOS` (`./dados`, se você não a mudou): quem mudar essa pasta precisa levar a chave junto, senão a plataforma cria outra, que não abre as já cadastradas. Guarde uma cópia fora desta máquina e separada da cópia do banco, porque quem tiver as duas lê as chaves:

```bash
install -m 600 dados/chave-mestra <outro destino>/chave-mestra
```

**Se ela for perdida, as chaves cadastradas não podem mais ser lidas**: nenhuma sala abre e os agentes param, até elas serem cadastradas de novo, na aba Projetos. Logins, salas, gastos e conversas não dependem dela.

**Cópia do banco.** Não é feita sozinha. Ela tem os cadastros, com os resumos das senhas e as chaves cifradas, e as salas, com o dono e o gasto. Os pontos e o andamento das issues também estão nela. **As conversas, as alterações das salas e as imagens dos pontos** (`dados/salas/<id>/pontos/`) **não estão**: ficam em arquivos, em `dados/salas`, na pasta de `API_DADOS`, e precisam de uma cópia à parte. Para guardar uma do banco:

```bash
(umask 077; docker exec api-banco pg_dump -U plataforma plataforma > <destino>/plataforma.sql)
```

E uma das conversas, das alterações e das imagens:

```bash
(umask 077; tar -czf <destino>/salas.tar.gz -C dados salas)
```

Para voltar à do banco, com a plataforma parada e o banco vazio (recém-criado, antes da primeira subida), e com a mesma `dados/chave-mestra`:

```bash
docker exec -i api-banco psql -q -U plataforma -v ON_ERROR_STOP=1 plataforma < <destino>/plataforma.sql
```

**Segredo do agente.** O token de cada sala sai de `dados/segredo-do-agente`, criado na primeira subida. Se ele for apagado, a plataforma cria outro, e o agente das salas já abertas fica indisponível: encerre-as e abra de novo.

### O preparo dos projetos

No preparo, um agente descobre como rodar o projeto numa VM descartável e entrega uma receita. A plataforma então constrói uma imagem só com ela, abre dessa imagem uma VM de prova e confere que a página inicial abre, que os usuários de demonstração entram e que uma mudança de teste aparece e some ao ser desfeita. Só depois a imagem e a receita novas entram em uso. Por fim, o agente estuda o projeto e anota o que aprendeu.

**Quando começa.** Só por três caminhos: ao cadastrar um projeto ativo com as duas chaves, ao pedir na aba Projetos ("Preparar o projeto", "Preparar de novo", "Tentar de novo" ou "Estudar o projeto") e ao responder à pergunta do agente. Editar ou reativar o projeto, reiniciar a plataforma e os comandos `npm run` nunca começam um. "Estudar o projeto" só anota, numa cópia da imagem em uso, e não muda o que os clientes usam. Desativar o projeto cancela o que estiver em andamento.

**Situações,** com o nome que têm na tabela `preparos` do banco:

| Situação | O que acontece | Se a plataforma parar ou cair |
|---|---|---|
| `na-fila` | Espera a vez, uma vaga de sala ativa ou o fim de um `npm run imagem-base` | Fica `interrompido`. Se era a continuação de uma resposta, volta a `aguardando`, e é preciso responder de novo |
| `explorando` | O agente monta a aplicação. Inclui criar a VM dele | Fica `interrompido` |
| `provando` | A plataforma constrói a imagem e prova a receita, com a VM do agente desligada | Fica `interrompido`, e a imagem de antes continua em uso. Se a troca já tinha valido, fica `pronto`, com um aviso |
| `estudando` | O agente anota o que aprendeu. Num preparo completo, o projeto já aceita salas | O preparo completo fica `pronto`, com um aviso; o estudo pedido à parte, `interrompido` |
| `aguardando` | Falta algo que só uma pessoa sabe. A VM fica desligada, sem ocupar vaga nem fila | Continua esperando |
| `pronto`, `nao-conseguiu`, `interrompido` | Terminou. O motivo ou o aviso aparece na tela, e a VM é apagada | Nada muda |

Depois de uma queda, nada volta a gastar sozinho. Na subida, a plataforma apaga as VMs de que ninguém mais precisa, e antes tenta buscar as últimas anotações das que ficaram ligadas. O que já foi anotado fica guardado, e um preparo novo parte disso.

**Limites.** No `.env`, os dois são números inteiros e valem depois de reiniciar a plataforma:

| Variável | Padrão | O que limita |
|---|---|---|
| `API_PREPARO_TETO_USD` | 10 (de 1 a 1000) | O gasto de cada preparo, em dólares. O cadastro do projeto pode ter outro |
| `API_PREPARO_HORAS` | 2 (de 1 a 24) | O tempo de trabalho, com a criação das VMs e as provas, sem a fila nem a espera por resposta |

O teto do preparo tem a mesma ressalva do das salas: a última chamada pode passar dele. Outros limites estão no código: 3 provas por preparo e 7 dias de espera por uma resposta (`src/preparo/preparos.ts`), e 10 GiB livres no armazenamento das salas para começar (30 na prova, num armazenamento que faça cópias inteiras). Se o gasto ou o tempo acabar antes de a receita passar na prova, o preparo termina em `nao-conseguiu`; durante o estudo de um preparo completo, o projeto fica `pronto`, com um aviso. O estudo pedido à parte termina em `nao-conseguiu`, e o que já foi anotado fica. O gasto aparece separado do das salas.

**Fila.** É um preparo por vez, e ele ocupa uma das vagas de sala ativa enquanto trabalha. A VM que não puder ser apagada conta como uma vaga até sair, mas não segura os outros projetos. O preparo novo usa o repositório, a branch, o modelo e o teto que o projeto tiver quando sair da fila; o que continua depois de uma resposta fica com o modelo e o teto em que começou e, se o repositório ou a branch mudou na espera, termina em `nao-conseguiu`.

**Responder ao agente.** A resposta tem até 4.000 caracteres, e a que parece ter uma chave ou uma senha é recusada. Se ele precisa de uma, cadastre-a antes em "Segredos de teste" e responda só com o nome dela: ao religar a VM, a plataforma entrega os segredos atuais do projeto.

**O que cada VM é.** `<projeto>` é o id do projeto.

| Nome no `incus list` | O que é | Pode ser removida à mão? |
|---|---|---|
| `sala-<projeto>-<id>` | Uma sala | Use "Encerrar": o `incus delete` perde as alterações que ainda não foram guardadas |
| `api-base-<projeto>` | A imagem em uso, sempre parada, com o snapshot `pronta` | Não. Sem ela, nenhuma sala nova do projeto abre até ele ser preparado de novo |
| `api-nova-<projeto>` | A imagem candidata, em construção ou em prova | Não é preciso: a plataforma a apaga |
| `api-velha-<projeto>` | A imagem que acabou de sair do uso | Não é preciso: a plataforma a apaga |
| `prova-<projeto>-<id>` | A sala de prova de uma receita | Só sem nenhum preparo nem `npm run imagem-base` em andamento |
| `preparo-<projeto>-<id>` | A VM do agente do preparo | Só se o preparo já terminou. A de um `aguardando` está desligada, mas guarda a conversa e o que foi montado: sem ela, a resposta não serve mais |

**Se `api-base-<projeto>` faltar e houver uma `api-nova` ou uma `api-velha` do mesmo projeto, não apague nem renomeie nenhuma**: a troca parou no meio, e a plataforma põe no lugar a que vale, pela versão gravada no banco. Ela só apaga VMs com a marca dela (`user.api.imagem`, `user.api.trocada`, `user.api.prova` ou `user.api.preparo`, em `incus config show <nome>`). Uma VM sua com um dos nomes `api-…` não é tocada, mas pode impedir o preparo, e a mensagem pede para renomeá-la ou removê-la.

**Limites conhecidos.**

- Nem todo projeto vai ficar pronto sozinho. Só servem sites que rodem em Linux.
- Quando o agente não pode ter algum dado, como o de um arquivo cifrado sem a chave, ele pode pôr dados inventados no lugar em vez de perguntar. Ele é instruído a dizer isso ao entregar a receita, e o texto aparece junto do projeto, em "O que o agente simulou". Quem escreve é o agente, e ele pode esquecer; no projeto preparado antes desta versão, o texto falta. Leia também as anotações de produto, na aba Conhecimento, antes de liberar o projeto para clientes.
- Numa queda da plataforma, o gasto da chamada em andamento pode não ser registrado. O valor certo é o do painel da Anthropic.
- O tempo em que a plataforma ficou parada conta como tempo de trabalho do preparo interrompido por uma queda, no máximo até completar o limite de `API_PREPARO_HORAS`.
- Do erro de um comando, a plataforma guarda só a primeira linha e o fim. Uma linha única com mais de 16 mil caracteres no fim dele não aparece.
- A anotação "como rodar" é uma por projeto. Dois projetos com as mesmas tecnologias podem gravar duas quase iguais.
- Toda VM nasce com um filtro que impede uma de se passar por outra na rede das salas. As salas abertas antes de 26/12/2026 não o têm: encerre-as e abra outras. Um programa que a receita instale como root vai na imagem e roda também nas salas.
- Uma anotação técnica nascida no preparo vale para todos os projetos sem ninguém ler antes, e o repositório que o agente leu pode influenciá-la. Confira a aba Conhecimento depois de preparar um projeto de origem que você não conhece.
- O prazo para a aplicação responder é o `limiteSegundos` da receita, de até 900, tanto na abertura da sala como depois de reiniciar numa publicação. Na receita do projeto atual são 600: uma versão que trave sem dizer nada leva até 10 minutos para ser desfeita.

## 6. Apagar

Uma sala: botão "Encerrar sala" na tela ou, com a plataforma parada, `incus delete <sala> --force`.

Tudo o que o projeto criou no Incus, com a plataforma parada. **Não tem volta**: apaga todas as salas e a imagem base.

```bash
incus list                                  # confira: só devem existir sala-*, api-base-* e, de um preparo que parou no meio, api-nova-*, api-velha-*, prova-* e preparo-*
incus delete <cada instância> --force
incus profile delete api-sala
incus network delete apibr0
incus network acl delete api-salas
incus image list                            # imagens baixadas para o armazenamento api
incus image delete <impressão digital>
incus storage delete api
```

O Incus, o QEMU e o ZFS continuam instalados. Fora do Incus, sobra o seguinte:

**A pasta de dados.** `dados/`, na raiz do repositório (ou a pasta de `API_DADOS` no `.env`), guarda uma cópia do código privado do projeto, as conversas das salas, as imagens dos pontos e a `chave-mestra`. **Apagar só a pasta, mantendo o banco, inutiliza as chaves cadastradas nele**: elas só podem ser lidas com essa chave mestra. Para apagar tudo, siga também com o banco, logo abaixo:

```bash
rm -rf dados
```

**O banco da plataforma.** Também não tem volta; o `-v` apaga os dados:

```bash
docker compose -f infra/compose.yaml down -v
```

**As regras de firewall**, se o preparo foi rodado com `--liberar-firewall`. As do `ufw` são as que citam `apibr0`; apague uma por vez, pois os números mudam a cada remoção:

```bash
sudo ufw status numbered
sudo ufw delete <número>
```

As de `DOCKER-USER` somem sozinhas quando a máquina reinicia. Para tirá-las antes:

```bash
sudo iptables -D DOCKER-USER -i apibr0 -j ACCEPT
sudo iptables -D DOCKER-USER -o apibr0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
```

**O seu usuário no grupo `incus-admin`**, que dá controle total do Incus sem `sudo`. Só o retire se não usar o Incus para mais nada; vale a partir da próxima sessão:

```bash
sudo gpasswd -d "$USER" incus-admin
```

**O armazenamento `default` e a rede `incusbr0`.** O preparo só os cria (com `incus admin init --minimal`) quando encontra o Incus sem nenhum armazenamento, como logo depois de instalá-lo. As salas não os usam, mas **eles podem ser de outros usos da máquina**: se o Incus já estava configurado, ou se alguém passou a usá-lo depois, não mexa neles. Confira antes quem os usa, em `used_by`:

```bash
sudo incus storage show default
sudo incus network show incusbr0
```

Só se a lista dos dois trouxer apenas o perfil `default` (`/1.0/profiles/default`):

```bash
sudo incus profile device remove default root
sudo incus profile device remove default eth0
sudo incus network delete incusbr0
sudo incus storage delete default
```
