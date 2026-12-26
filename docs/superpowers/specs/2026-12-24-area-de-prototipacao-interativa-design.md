# Área de Prototipação Interativa (API) — desenho do MVP

Data: 24/12/2026. Estado: aprovado pelo dono do produto em 24/12/2026.

Cada item deste documento está marcado como **[decisão]**, quando foi dito pelo dono do produto, ou **[proposta]**, quando é uma escolha de quem escreveu o desenho e ainda pode ser corrigida.

## 1. Intenção

Hoje os clientes pedem mudanças nos sistemas por mensagem, com um print da tela, e só veem o resultado depois que a equipe implementa. A Área de Prototipação Interativa dá ao cliente uma **sala**: uma cópia viva da aplicação dele, ao lado de um chat com um agente. O cliente pede a mudança em linguagem comum, o agente altera a aplicação e o cliente vê o resultado na hora. O que ficar definido na sala vira issue no repositório do projeto, para a equipe analisar antes de implementar de verdade.

O ganho esperado é o cliente decidir olhando para a tela, e a equipe receber pedidos já vistos e aceitos por ele.

**O MVP existe para validar que a solução é viável. [decisão]** Ele é montado como se só a equipe fosse usar. **[decisão]** A workstation e o ngrok são só dessa fase; em produção haverá uma máquina dedicada e um domínio próprio. **[decisão]** Por isso nada do desenho duradouro depende deles, e a ordem de entrega (seção 8) tem um ponto de validação logo depois que a sala e a alteração pelo chat funcionam.

## 2. Objetivos, não-objetivos e anti-objetivos

### Objetivos do MVP

- O administrador cadastra projetos e, em cada projeto, usuários clientes. **[decisão]**
- O cliente pede uma sala e recebe a aplicação do projeto rodando, na branch definida pelo administrador. **[decisão]**
- Na mesma tela da aplicação há um chat. O cliente pede mudanças e o agente as aplica e mostra. **[decisão]**
- O agente conversa sobre a solução, do ponto de vista de quem usa: telas, fluxos, formulários, validações. **[decisão]**
- Os pontos definidos viram issues no repositório do projeto, e o cliente é avisado de que a equipe analisa antes de implementar. **[decisão]**
- A cada sala o agente grava observações sobre o projeto, com a branch e o commit; salas novas recebem as observações anteriores. **[decisão]**
- Ao pedir a sala, o cliente escolhe entre banco vazio e um conjunto de dados fictícios. Durante a sala, pode pedir que o agente insira dados. **[decisão]**

### Não-objetivos do MVP

- **Uso por clientes reais.** Ficam de fora: consentimento e prazo de guarda das conversas (LGPD), backup do banco da plataforma, recuperação depois de reinício da workstation, redefinição de senha e proteção contra uso mal-intencionado. **[decisão]**
- ~~Outras stacks além da do primeiro projeto.~~ Em 25/12/2026 passou a ser objetivo, a partir da fatia 4: ver o [desenho dela](2026-12-25-fatia-4-conhecimento-e-preparo-design.md). **[decisão]**
- Abertura rápida de sala por snapshot ou cache (issue #1 do repositório `paulino-dev/API`), exceto os pacotes e a primeira compilação, que passam a vir na imagem base. **[decisão]** A exceção entrou em 24/12/2026, na fatia 2: as medições da fatia 1 mostraram que cerca de 75% da espera estava aí.
- Memória com busca semântica e banco vetorial (issue #2). **[decisão]**
- Outras LLMs além da Anthropic. **[decisão]**
- Mais de uma pessoa na mesma sala ao mesmo tempo. **[proposta]**
- Aplicações que não sejam web. **[proposta]**
- O agente publicar pull request no repositório do projeto. **[decisão]** Em 25/12/2026, a branch com as alterações da sala passou a ser objetivo: quem a envia é a plataforma, quando a chave do GitHub permite gravar ([fatia 4](2026-12-25-fatia-4-conhecimento-e-preparo-design.md)). **[decisão]**

### Anti-objetivos

O produto falhou, mesmo funcionando, se qualquer destes acontecer:

- A conversa com o cliente vira discussão técnica: linguagem, padrões de projeto, arquitetura, qualidade do código.
- O cliente fica olhando para uma aplicação quebrada sem saber o que está acontecendo.
- Uma sala alcança a rede local da workstation ou outra sala.
- Uma alteração feita na sala chega ao repositório do projeto sem passar pela equipe.
- O repositório do projeto recebe issues repetidas ou de pedidos que o cliente desfez.
- Dado real de cliente entra numa sala.

## 3. Restrições

- **Onde roda.** No MVP, numa workstation do dono do produto. Serviço pago de sandboxes fica como possibilidade futura. **[decisão]** Conferido na máquina em 24/12/2026: Ubuntu 26.04.1 LTS, Xeon E5-2680 v4 (28 threads), 247 GB de RAM com cerca de 128 GB disponíveis, `/dev/kvm` presente, um SSD de 894 GB em ext4 com 364 GB livres, RTX 3090. A máquina também é usada para outros trabalhos.
- **Uma VM por sala**, com Incus. **[decisão]**
- **Acesso pela internet**, por ngrok, só na fase de MVP. **[decisão]**
- **Duas chaves por projeto**: uma do GitHub (ler o repositório e criar issues) e uma de API da Anthropic. A chave de LLM é por projeto para separar os custos. **[decisão]**
- **Primeiro projeto de teste**: o sistema de atividades jurídicas (`paulino-dev/SIstemaControleAtividadesJuridicas`, repositório privado). **[decisão]**
- A RAM não é o limite da workstation; CPU (14 núcleos de uma geração antiga) e disco são.
- O disco é uma partição ext4 só. O armazenamento do Incus fica num arquivo dentro dela, com ZFS, que é o que dá clone rápido de VM. **[proposta]**

## 4. Abordagens consideradas

### 4.1 Onde a sala roda

| Abordagem | A favor | Contra |
|---|---|---|
| **VM Incus (KVM) por sala** — escolhida | VM de verdade; API, rede, imagens e clones vêm prontos; Docker Compose funciona dentro dela | Sobe em segundos, não em milissegundos |
| Firecracker direto | Sobe em milissegundos; altíssima densidade | Orquestração, rede e imagens ficam por nossa conta; semanas até a primeira sala |
| Contêiner Docker por sala | Mais simples | Não é VM; um agente com shell fica mais perto do host |
| Serviço pago (E2B e similares) | VM, pausa e preview prontos | Custo por hora; o dono do produto prefere a própria máquina no MVP |

O Incus foi escolhido pelo dono do produto. A vantagem do Firecracker não pesa aqui: as salas são poucas e vivem horas, e o que o cliente espera é o build do projeto, não a subida da VM. Não foi encontrada comparação independente entre os dois; a escolha se apoia no que cada um traz pronto.

A sala fica atrás de uma interface (seção 5.2), para que trocar o Incus por Firecracker ou por um serviço pago mexa numa peça só.

### 4.2 Motor do agente

| Abordagem | A favor | Contra |
|---|---|---|
| **Claude Agent SDK dentro da VM** — escolhida | É o motor do Claude Code como biblioteca, com ler, editar, buscar e shell prontos; só precisa de uma chave de API | Nós hospedamos e mantemos o processo do agente |
| Managed Agents com sandbox próprio | A Anthropic hospeda o laço do agente; teto de gasto por sessão e memória prontos | Beta; cobra hora de sessão além dos tokens; guarda o histórico; exige configuração manual no Console para cada conta, o que não combina com uma chave por projeto |
| Laço próprio sobre a Messages API | Controle total; facilita outras LLMs depois | Reescrever o que o Agent SDK já entrega |

A decisão de ter uma chave por projeto fecha a escolha: cada chave pode ser de uma conta diferente, e o Agent SDK é o único dos três que só precisa dela.

### 4.3 Um agente ou dois

| Abordagem | A favor | Contra |
|---|---|---|
| **Um agente, instruído a falar só da solução** — escolhida | Uma peça só; resposta mais rápida e mais barata | A regra depende da instrução; um cliente insistente pode arrancar um comentário técnico |
| Dois agentes: um conversa, sem acesso ao código, e outro constrói | A regra vira barreira: quem fala com o cliente não tem como ler código | Um salto a mais por mensagem; mais peças e mais custo |

Os dois agentes foram propostos quando a regra parecia de sigilo. O dono do produto esclareceu que o código não é segredo; o que se quer é que a conversa seja sobre a solução. **[decisão]** Para isso a instrução basta. Os dois agentes voltam à mesa se o código passar a ser segredo.

### 4.4 Endereço do preview

O desenho inicial era um subdomínio por sala. No ngrok, domínio curinga e domínio próprio só existem no plano Pay-as-you-go (US$ 20 por mês mais uso). Além disso, dois subdomínios do ngrok são sites diferentes para o navegador, e o cookie de login da aplicação não funcionaria dentro de um iframe.

| Abordagem | A favor | Contra |
|---|---|---|
| **Um único domínio; a sala ativa é escolhida pela sessão** — escolhida para o MVP | Funciona em qualquer plano do ngrok; plataforma e preview têm a mesma origem, então cookie e iframe funcionam sem ajuste | Uma sala aberta por navegador de cada vez; a aplicação da sala compartilha a origem com a plataforma |
| Subdomínio por sala — o caminho da produção | Várias salas abertas; isolamento entre aplicação e plataforma | Exige domínio próprio |
| Caminho por sala (`/salas/123/...`) | Um só domínio | A aplicação teria de rodar sob um prefixo, e muitas quebram assim |

O endereço da sala também fica atrás da interface da seção 5.2, para a produção passar ao subdomínio por sala sem mexer no resto.

## 5. O desenho

### 5.1 Visão geral

```
Navegador do cliente
        │  https (ngrok, um único domínio)
        ▼
┌──────────────────── workstation Ubuntu ────────────────────┐
│  Plataforma                                                │
│   ├─ telas e API (tudo sob /_plataforma/)                  │
│   ├─ proxy do preview (todo o resto → sala ativa)          │
│   ├─ portão da LLM (guarda a chave, conta o gasto)         │
│   ├─ gerente de salas (fala com o Incus)                   │
│   └─ banco PostgreSQL da plataforma                        │
│                                                            │
│  VM da sala (uma por sala, rede isolada)                   │
│   ├─ código do projeto no commit da sala                   │
│   ├─ aplicação em modo desenvolvimento + banco dela        │
│   ├─ agente (Claude Agent SDK)                             │
│   └─ navegador invisível (capturas e fluxos)               │
└────────────────────────────────────────────────────────────┘
```

A plataforma é escrita em TypeScript, no servidor e na tela, com PostgreSQL. **[proposta]** A escolha de framework fica com quem constrói, com uma condição: o servidor precisa fazer proxy de HTTP e de WebSocket e reescrever o HTML que passa por ele.

### 5.2 Gerente de salas

Uma interface com cinco operações: criar, pausar, retomar, destruir e dar o endereço interno da sala. A primeira implementação usa o Incus.

Estados da sala: `criando` → `pronta` → `pausada` → `encerrada`. Há também `falhou`, quando a criação não termina.

- A sala pausa depois de 30 minutos sem uso e volta quando o cliente toca em "Continuar". **[proposta]** Pausar é congelar a VM (`incus pause`), e não desligá-la: a aplicação, o banco dela e o agente continuam de onde estavam, e a volta leva cerca de um segundo, contra os 45 de uma abertura. Desligada, a VM teria de subir tudo de novo. O preço é a memória, que a sala congelada continua ocupando; por isso há também um limite para o total de salas (abaixo).
- A sala é encerrada e a VM destruída 7 dias depois do último uso. Conversa, pontos definidos e alterações ficam guardados na plataforma. **[proposta]** Na fatia 3, as alterações são um arquivo, `alteracoes.patch`, com a diferença entre o código do início da sala e o publicado nela, tirada antes de destruir a VM, tanto pelo prazo quanto pelo botão. O motivo: os commits da sala só existem na VM, e sem isso o trabalho sumiria com ela antes de a fatia 5 criar os pontos definidos. Um patch basta para a equipe (`git apply`), e não exige dar à sala nem à plataforma permissão de gravar no repositório. Se não der para guardar, o prazo não encerra a sala; o botão encerra, e avisa quem encerrou e a administração.
- Cada VM começa com 4 CPUs, 8 GB de RAM e 20 GB de disco. **[proposta]** Os números devem ser revistos depois de medir uma sala real.
- O cliente pode ter várias salas, mas só uma aberta por navegador (seção 4.4).
- A plataforma tem um limite configurável de salas ativas ao mesmo tempo, que começa em 3. Com o limite atingido, quem pede uma sala nova recebe o aviso de que não há capacidade no momento; não há fila. **[proposta]** Um segundo limite, de 8, vale para todas as que existem, inclusive as pausadas, que não gastam CPU mas mantêm a memória e o disco. **[proposta]**
- O administrador também pode abrir salas. A sala pertence a quem a abriu, cliente ou administrador. **[proposta]**

No MVP cada sala é montada do zero: clonar, restaurar pacotes, compilar e subir. Reaproveitar snapshots é a issue #1. O que já entra no MVP é a **imagem base da receita**: uma imagem de VM com o sistema, o SDK e o banco instalados, construída uma vez por projeto, para que a sala não instale isso a cada abertura. A partir da fatia 2, a imagem base traz também os pacotes do projeto e uma primeira compilação. **[decisão]** Ela passa a conter uma cópia do código, só na workstation, e precisa ser refeita de tempos em tempos para manter o ganho.

### 5.3 Receita de execução do projeto

Cada projeto tem uma receita, guardada na plataforma, que diz como a aplicação sobe. É ela que permitirá outras stacks depois: outra stack é outra receita.

A receita contém:

- a imagem base e o que instalar nela;
- os serviços de apoio (por exemplo, o banco) e como iniciá-los;
- as variáveis de ambiente;
- o comando que sobe a aplicação em modo desenvolvimento e a porta em que ela atende;
- o teste que diz que a aplicação está pronta;
- os usuários de demonstração, por perfil;
- o conjunto de dados fictícios.

No MVP a receita e o conjunto fictício do primeiro projeto são escritos à mão por quem constrói a plataforma, como parte do plano, e cadastrados direto no banco. Não há tela para montar receita, nem agente que a proponha; isso fica para quando houver uma segunda stack. **[proposta]**

Nenhuma receita aponta para serviço real de produção nem usa dado real.

### 5.4 Proxy do preview

A plataforma e o preview atendem no mesmo domínio:

- tudo sob `/_plataforma/` é da plataforma (telas, API e o WebSocket do chat);
- todo o resto vai para a aplicação da sala ativa daquela sessão.

A tela da sala é uma página da plataforma com o chat de um lado e um iframe do outro; o iframe aponta para `/`.

O proxy:

- só repassa se a sessão estiver autenticada e a sala ativa for daquele usuário;
- repassa WebSocket (o primeiro projeto depende disso);
- envia os cabeçalhos `X-Forwarded-*`, e a receita liga na aplicação a confiança neles;
- injeta um pequeno script nas páginas HTML da aplicação (seção 5.8);
- quando a aplicação está reiniciando, mostra "aplicando alteração…" sobre o preview e recarrega sozinho quando ela volta.

Sem sala ativa, `/` leva à página inicial da plataforma.

**Campo de endereço.** **[decisão]** Em 26/12/2026: a sala mostra, acima da aplicação, a página aberta, e a pessoa vai a outra por ali, sem perder o chat. O motivo foi um projeto sem telas próprias, só com a página de testes da API, que não é a inicial. A sala também passa a começar por essa página quando a inicial não é uma.

### 5.5 O agente

Há um agente por sala, rodando dentro da VM com o Claude Agent SDK. Ele lê o código e os `.md` do projeto, conversa com o cliente, altera, compila e confere. O chat passa pela plataforma, que guarda as mensagens.

**Regra da conversa. [decisão]** O código não é segredo, mas deve ser transparente para o cliente: a conversa é sobre a solução. O agente fala de telas, fluxos, formulários, validações e regras de negócio. Não fala de linguagem, padrões de projeto, arquitetura nem qualidade do código. Se o cliente puxar esses assuntos, o agente diz que são tratados pela equipe e volta à solução. A regra é uma instrução ao agente, não uma barreira técnica.

Além das ferramentas do SDK, o agente tem ferramentas próprias, que falam com a plataforma:

- capturar a tela atual;
- executar um fluxo na tela do cliente (seção 5.8);
- registrar, alterar ou remover um ponto definido (seção 5.10);
- gravar uma observação do projeto (seção 5.9);
- desfazer a última alteração.

O modelo é `claude-opus-5-6`, configurável por projeto. **[proposta]** Esse modelo exige que a conta da chave tenha retenção de dados de 30 dias; contas com retenção zero precisam de outro modelo.

A chave da Anthropic não entra na VM. O agente fala com um **portão da LLM** na plataforma, por conexões que a própria plataforma abre até a sala, porque a VM não alcança a workstation; o portão acrescenta a chave do projeto, repassa o pedido e soma o gasto da sala. **[proposta]** O Agent SDK aceita um endereço de API alternativo (`ANTHROPIC_BASE_URL`), confirmado com uma sala real em 25/12/2026. A ideia inicial era o agente chamar o portão pela rede; o caminho foi invertido porque abrir a workstation para as VMs, mesmo numa porta só, enfraqueceria o isolamento que a rede das salas garante (seção 6). A sala é reconhecida pela conexão, aberta com o token dela, e não por um token em cada chamada. Até a fatia 2 a chave ia para a VM; o portão entrou na fatia 3, junto com o teto de gasto.

O teto de gasto é **por sala**: o projeto define um valor, e ele vale para cada sala do projeto. Quando a sala chega ao teto, para de aceitar pedidos e avisa o cliente; o administrador pode aumentar o teto daquela sala para liberá-la. **[proposta]**

### 5.6 Como uma alteração acontece

1. O cliente escreve o pedido. Se ele apontou um elemento na tela (seção 5.8), o pedido leva essa referência.
2. O agente confirma o que entendeu, quando houver dúvida.
3. O agente altera o código-fonte. A aplicação roda em modo desenvolvimento, que recarrega sozinho.
4. O agente confere que compilou, abre a tela no navegador invisível e tira uma captura.
5. Se não compilar, ele corrige; se não conseguir, desfaz a alteração e avisa o cliente.
6. Cada pedido atendido vira um commit numa branch local da sala. É o que permite desfazer e o que gera o diff para a equipe.
7. O agente conta ao cliente o que mudou, em termos de tela.

O agente sempre altera o código. Mexer só no DOM, como o conceito original admitia, ficou de fora: a mudança some ao recarregar e não gera diff. **[proposta]** O script do preview age no DOM apenas para apontar elementos e executar fluxos.

Desfazer vale só para a alteração mais recente e pode ser repetido, sempre de trás para frente. Ele volta o código ao commit anterior; dados já gravados no banco da sala não voltam. Desfazer uma alteração do meio da pilha não existe no MVP. **[proposta]**

Quando o cliente pede algo que a sala não consegue mostrar de verdade (integração externa, envio de e-mail), o agente monta só a parte visível, sem o efeito real, e diz ao cliente que aquilo é uma simulação. **[proposta]**

### 5.7 Dados da sala

- **Na criação**, o cliente escolhe banco vazio ou conjunto fictício. **[decisão]** O conjunto fictício é um script guardado na receita, aplicado depois que a aplicação cria o banco.
- **Durante a sala**, o cliente pode pedir dados. O agente pergunta antes se ele quer ver o fluxo na tela ou se pode inserir direto, que é mais rápido. **[decisão]**

Há três formas de inserir, e o desenho usa as três:

| Forma | Quando | Quem escolhe |
|---|---|---|
| Na tela do cliente | O cliente quer assistir | O cliente |
| SQL direto no banco da sala | Cadastro simples, sem regra | O agente |
| Fluxo pela interface, no navegador invisível | Há regra envolvida (situações, auditoria, senha) | O agente |

Quando o cliente escolhe "inserir direto", o agente decide entre as duas últimas. **[proposta]** O fluxo invisível é mais lento que o SQL, mas não deixa dado incoerente que o cliente confundiria com defeito.

Dados inseridos valem só naquela sala e não viram issue. **[proposta]**

### 5.8 Script do preview

O script que o proxy injeta na aplicação fala com a plataforma por um canal próprio e faz três coisas:

- **Apontar e pedir**: o cliente liga o modo de apontar, clica num elemento, e o chat recebe a referência dele. **[proposta]**
- **Executar um fluxo na tela**: preencher campos, clicar e navegar na sessão do cliente, destacando cada passo. **[proposta]**
- **Avisar e recarregar** quando a aplicação reinicia.

O login foi antecipado para a fatia 2, porque o teste do dono do produto parou na tela de entrada: a pedido, o agente faz a tela da sala entrar com um usuário de demonstração, sem receber a senha. O restante do fluxo na tela continua na fatia 6.

A alternativa para o fluxo na tela seria transmitir a imagem de um navegador que roda na VM. A automação seria mais robusta, mas o cliente assistiria a um vídeo em vez de ver a aplicação dele. Ficou de fora.

### 5.9 Observações do projeto (memória)

Cada observação guarda: projeto, sala de origem, branch, commit, data, assunto (a tela, o fluxo ou a parte do projeto a que se refere) e o texto. **[decisão]** quanto a guardar branch e commit; os demais campos são **[proposta]** e já preparam a migração da issue #2.

Na primeira sala de um projeto o agente investiga o projeto inteiro, incluindo os `.md`, e grava as observações. Essa primeira sala é aberta pelo administrador, para conferir a receita antes de liberar o projeto aos clientes; assim nenhum cliente espera pela investigação nem a paga no teto da sala dele. **[proposta]**

Nas salas seguintes o agente recebe todas as observações do projeto, compara o commit atual com o da última observação e atualiza só o que mudou. Ele também grava observações novas quando aprende algo durante a sala.

### 5.10 Dos pontos definidos às issues

Criar uma issue a cada mensagem geraria ruído: o cliente pede, desfaz e repete. O fluxo proposto é este. **[proposta]**

1. Quando uma alteração fica do jeito que o cliente quer, o agente a registra como **ponto definido**: título, descrição em linguagem de usuário, tela, a frase original do cliente e as capturas de antes e depois.
2. A lista de pontos fica visível na sala. O cliente pode pedir para alterar ou remover um ponto.
3. O cliente revisa e envia. Só então cada ponto vira uma issue no repositório do projeto.
4. No envio, o agente avisa que as solicitações passam por análise da equipe antes de serem implementadas, para validar a melhor solução, e que a equipe entra em contato se tiver uma alternativa. **[decisão]**

A issue leva o texto e um link para o ponto na plataforma, onde a equipe vê as capturas e o diff depois de fazer login. Pelo que se sabe, o GitHub não tem API para anexar imagem a uma issue, e a chave não pode gravar no repositório; por isso as capturas e o diff ficam na plataforma. Vale confirmar na construção.

O formato do texto segue o que a equipe já usa para pedidos de cliente: frase original, tela e conclusão.

Pontos não enviados quando a sala é encerrada ficam visíveis ao administrador e não viram issue sozinhos.

Regras complementares. **[proposta]**

- **Ponto sem alteração.** Um pedido que a sala não consegue mostrar pode virar ponto só com texto, ou com a simulação da seção 5.6, marcada como simulação na issue.
- **Remover um ponto** tira o ponto da lista e não mexe no código. Para tirar a mudança da tela, o cliente usa o desfazer.
- **Depois do envio o ponto não muda.** Se o cliente mudar de ideia, registra um ponto novo, que vira outra issue citando a anterior. A plataforma não edita nem fecha issues.
- **Repetição.** A plataforma só evita repetição dentro da sala. Não compara com outras salas nem com issues já abertas; essa triagem é da equipe.
- **O diff de cada ponto** são os commits das alterações ligadas a ele. A página do ponto também dá acesso ao diff acumulado da sala, porque os commits de um ponto podem depender de alterações anteriores.

### 5.11 Administração

- O primeiro administrador é criado na primeira subida, por configuração.
- O administrador cadastra projetos: nome, repositório, branch das salas, chave do GitHub, chave da Anthropic, receita, teto de gasto por sala. **[decisão]** quanto a repositório, branch e chaves.
- O administrador cadastra usuários clientes em cada projeto. Não há cadastro aberto. **[decisão]**
- O administrador vê as salas, as conversas, os pontos definidos e o gasto de cada projeto. **[proposta]**

### 5.12 Modelo de dados da plataforma

Entidades e o essencial de cada uma; os campos finais ficam com quem constrói.

- **Usuário**: nome, e-mail, senha, papel (administrador ou cliente).
- **Projeto**: nome, repositório, branch, chaves cifradas, receita, limites.
- **Vínculo de cliente**: qual cliente pertence a qual projeto.
- **Sala**: projeto, usuário que a abriu (cliente ou administrador), branch, commit, tipo de banco escolhido, estado, datas, gasto acumulado, teto de gasto.
- **Mensagem**: sala, autor, texto, data. Na fatia 3 a conversa continua num arquivo por sala (`dados/salas/<id>/eventos.jsonl`), como na fatia 2, e não numa tabela. **[proposta]** Ela só é acrescentada no fim e lida por sala, o que o arquivo já faz, e ele continua sendo gravado com o banco fora do ar. A tabela entra quando alguma tela precisar cruzar ou buscar mensagens.
- **Alteração**: sala, pedido de origem, commit local, diff, capturas.
- **Ponto definido**: sala, alterações relacionadas (pode não haver nenhuma), se é simulação, título, descrição, frase original, estado (rascunho, enviado), número da issue.
- **Observação**: ver a seção 5.9.

## 6. Segurança

O MVP é montado como se só a equipe fosse usar, então a segurança cobre o básico de expor uma máquina à internet. **[decisão]**

- Plataforma e preview exigem login. O proxy confere a sessão antes de repassar.
- As chaves do GitHub e da Anthropic ficam cifradas no banco da plataforma. O código é clonado pela plataforma e copiado para dentro da VM, então a chave do GitHub nunca entra nela.
- A rede da VM alcança a internet, para baixar pacotes. Não alcança a rede local da workstation, nem a própria workstation, nem as outras salas: o portão da LLM chega à sala por conexões que a plataforma abre.
- O ngrok é um túnel de saída: nenhuma porta é aberta no roteador.

Antes de clientes reais usarem, precisam ser tratados os itens do primeiro não-objetivo da seção 2.

## 7. O primeiro projeto

O que a leitura do repositório mostrou e o desenho precisa respeitar:

- É .NET 10, com Blazor de renderização interativa no servidor, e PostgreSQL 17.
- Em modo desenvolvimento sobe sem segredo externo: anexos em pasta local, link de redefinição de senha no log, migrations aplicadas na subida e primeiro diretor criado por configuração.
- A receita é: PostgreSQL 17, .NET SDK 10 e `dotnet watch` no projeto Web, com a confiança nos cabeçalhos do proxy ligada.
- **"Tempo real" tem duas velocidades.** Mudança de layout ou texto aparece em segundos. Mudança de regra ou campo novo reinicia a aplicação e derruba a conexão da tela; estima-se dezenas de segundos na workstation, sem medição.
- Campo novo exige migration, que o agente precisa gerar.
- O projeto trata avisos de compilação como erro; a alteração do agente precisa compilar limpa.
- Há três perfis (Diretoria, Produção e Cliente), que veem sistemas diferentes. O conjunto fictício traz um usuário por perfil, e a sala oferece "entrar como". **[proposta]**
- O banco nasce só com o diretor; sem o conjunto fictício as telas ficam vazias.
- O projeto tem `docs/principios-da-aplicacao.md` e specs de tela. O agente deve segui-los ao prototipar.

## 8. Ordem de entrega

Seis fatias, cada uma utilizável e verificável sozinha. **[proposta]**

1. **Sala sem agente.** Gerente de salas com Incus, receita do primeiro projeto, proxy do preview e ngrok. Pronto quando alguém de fora da rede abre o endereço e entra na aplicação.
2. **Chat e alteração.** O agente, o chat, o aviso de "aplicando alteração" e o conjunto fictício do primeiro projeto, aplicado sempre (a escolha entre vazio e fictício vem na fatia 6). Pronto quando um pedido de mudança de texto e um de campo novo aparecem na tela.

**Ponto de validação.** Aqui o dono do produto decide se a solução é viável, com base no que viu: o tempo para a sala abrir, o tempo de cada alteração, a qualidade do que o agente faz e o custo por sala. As fatias seguintes só começam depois dessa decisão. Nas fatias 1 e 2 não há login nem cadastro: o projeto, as chaves e um único usuário vêm de configuração.

3. **Plataforma.** Login, administrador, projetos, clientes, chaves cifradas, portão da LLM, ciclo de vida da sala e teto de gasto.
4. **Conhecimento, preparo e branch da sala.** O conhecimento do produto e o técnico, o projeto que a plataforma aprende a rodar no cadastro e a branch com as alterações da sala. O [desenho da fatia 4](2026-12-25-fatia-4-conhecimento-e-preparo-design.md) substitui, no que divergir, as seções 5.3 e 5.9. **[decisão]** Serviços sem tela e programas Windows vêm depois, nesta ordem.
5. **Pontos definidos e issues.**
6. **Dados.** Escolha entre vazio e fictício, inserção pelos três caminhos, apontar e pedir, fluxo na tela.

## 9. O que fica para quem constrói

- Framework do servidor e da tela, dentro das condições da seção 5.1.
- Campos finais do modelo de dados.
- Formato exato da receita.
- Protocolo entre a plataforma e o agente.
- Como o script do preview localiza os elementos.
- Estratégia de testes.

## 10. Futuro, já registrado

- Abertura rápida de sala: issue #1.
- Memória com RAG e banco vetorial: issue #2. A RTX 3090 da workstation pode gerar os embeddings localmente.
- Produção em máquina dedicada, com domínio próprio e um subdomínio por sala.
- Uso por clientes reais, com o que o primeiro não-objetivo da seção 2 lista.
- Outras stacks, outras LLMs e serviço pago de sandboxes.

## 11. Pendências com o dono do produto

- **Plano do ngrok.** O plano gratuito põe uma página de aviso na frente do endereço e limita a 20 mil requisições e 1 GB por mês; serve para os primeiros testes. O plano Hobbyist (US$ 10 por mês) tira o aviso.
- **Confirmar as propostas**, em especial o fluxo de pontos definidos (seção 5.10) e os prazos da sala (seção 5.2).
