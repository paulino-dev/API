# Fatia 5: pontos definidos e issues — desenho

Data: 26/12/2026. Estado: aprovado pelo dono do produto em 26/12/2026.

Complementa o [desenho do MVP](2026-12-24-area-de-prototipacao-interativa-design.md) e detalha a seção 5.10 dele. Onde os dois divergirem, vale este. **[decisão]** é o que o dono do produto disse; **[proposta]** é escolha de quem escreveu, que ele ainda pode corrigir.

## 1. Intenção

O cliente experimenta mudanças na sala até a tela ficar como ele quer. Hoje isso termina numa branch e numa conversa: ninguém da equipe recebe um pedido claro. Nesta fatia, o que ficou combinado vira uma lista de **pontos definidos**, o cliente a revisa e envia, e cada ponto vira uma issue no repositório do projeto, para a equipe analisar. **[decisão]**

**Pronto quando:** numa sala de um projeto real, o cliente pede duas mudanças, vê os dois pontos na lista, corrige um, envia, e as duas issues aparecem no GitHub com a frase dele, a tela, a conclusão e o caminho até o código. A equipe entende o pedido sem abrir a conversa.

## 2. Objetivos, não-objetivos e anti-objetivos

### Objetivos

- O agente registrar os pontos durante a conversa, ligados às mudanças publicadas.
- O cliente ver, corrigir, remover e enviar, sem conhecer GitHub nem issue.
- Cada ponto enviado virar uma issue, e uma só, mesmo com queda no meio.
- A issue levar as imagens de antes e depois, se o GitHub aceitar a chave do projeto para isso.

### Não-objetivos

- Aprovação da equipe antes do envio: **o próprio cliente envia**. **[decisão]**
- Editar, comentar ou fechar issues depois de enviadas, e trazer de volta à sala a resposta da equipe. **[proposta]**
- Comparar com outras salas ou com issues já abertas: essa triagem é da equipe. **[proposta]**
- Pull request.
- Apontar um elemento na tela para fazer o pedido (fatia 6).

### Anti-objetivos

- Issue repetida, ou de pedido que o cliente desfez.
- Uma mudança parecer aprovada ou prometida pela equipe.
- A conversa virar discussão técnica ou burocrática por causa dos pontos.
- Uma chave, uma senha ou um segredo de teste sair numa issue.
- Texto vindo da sala notificar pessoas, ligar ou fechar outras issues no GitHub.

## 3. Abordagens consideradas

### 3.1 Como nasce a lista

| Abordagem | A favor | Contra |
|---|---|---|
| **O agente registra durante a conversa** — escolhida pelo dono do produto **[decisão]** | O cliente acompanha e corrige na hora; o ponto já nasce ligado às mudanças e às imagens | O agente pode registrar cedo demais ou esquecer; a revisão antes do envio compensa |
| O agente monta tudo no final | Nada distrai durante a conversa | Espera e gasto no fim; erra mais em conversa longa; sala encerrada antes não deixa nada |
| O cliente marca cada mudança | Simples, e nada entra sem ele querer | Depende de ele lembrar; cinco ajustes viram cinco pontos; o texto chega cru |

### 3.2 Onde a lista fica guardada **[proposta]**

Na plataforma, no banco. O agente só manda operações (registrar, alterar, remover), e a plataforma as confere e aplica. Guardar só na VM perderia a lista com a sala; guardar nos dois lados exigiria resolver divergências.

### 3.3 Como criar a issue **[proposta]**

Em dois passos. Primeiro, a plataforma cria a issue pela API do GitHub, que responde com clareza o que deu errado. Depois, tenta anexar as imagens com a ferramenta oficial `gh`. Criar tudo de uma vez pelo `gh` seria mais curto, mas uma falha nas imagens se confundiria com uma falha da issue.

## 4. O que o cliente vê

### 4.1 Na sala

Acima do campo de escrever, uma linha que só aparece quando há pontos ou mudanças ainda sem ponto:

```
Pontos definidos (2)                      [Revisar e enviar]
```

Tocar nela abre a revisão. No celular, é igual, dentro da vista "Conversa". **[proposta]**

### 4.2 A revisão

```
┌ Revisar e enviar ────────────────────────────────────────┐
│ [x] 1. Segundo telefone no cadastro de clientes          │
│     Tela: /clientes                        [antes|depois]│
│     Você disse: "preciso de mais um telefone aqui"       │
│     O cadastro passa a ter um segundo telefone, opcional.│
│     [Editar] [Remover]                                   │
│                                                          │
│ [ ] 2. Botão Salvar maior           a mudança foi desfeita│
│     …                                                    │
│                                                          │
│ Ainda fora da lista: "Menu na cor azul"        [Incluir] │
│                                                          │
│ Enviados: 3. Filtro por cidade — enviado em 26/12        │
│                                                          │
│ A equipe analisa cada solicitação antes de implementar,  │
│ para validar a melhor solução. Se tiver uma alternativa, │
│ ela entra em contato com você.                           │
│                         [Voltar]  [Enviar 1 ponto]       │
└──────────────────────────────────────────────────────────┘
```

- Todos os pontos começam marcados, menos os que tiveram todas as mudanças desfeitas. O cliente desmarca o que quer deixar para depois. **[proposta]**
- **Mudanças fora da lista.** O agente só trabalha quando o cliente escreve, então a última mudança pode ficar sem ponto. A revisão mostra as que estão na tela e em nenhum ponto. "Incluir" cria o ponto na hora, sem chamar o agente: o título é o resumo da publicação, e a frase é o pedido que a originou. Funciona também com o teto de gasto atingido. **[proposta]**
- Ele edita o título e a descrição ali mesmo, ou pede ao agente pela conversa. A própria frase não se edita. **[proposta]**
- Remover tira o ponto da lista e não mexe na aplicação. **[proposta]**
- O aviso sobre a análise da equipe **[decisão]** aparece antes do botão e de novo na confirmação do envio. Ele é um texto fixo da tela, e não uma fala do agente, para nunca faltar nem mudar. **[proposta]**
- Enquanto o agente trabalha, dá para ler a revisão, mas não editar nem enviar. **[proposta]**
- Depois do envio, o ponto aparece como **"enviado"** ou, enquanto a issue não foi criada, **"na fila para a equipe"**. Na fila, ele pode cancelar o envio, e o ponto volta à lista. O cliente não vê número nem link de issue, porque em geral não tem acesso ao repositório. **[proposta]**

### 4.3 Ao encerrar

Se há pontos não enviados ou mudanças fora da lista, a confirmação de encerrar diz quantos são e oferece "Revisar e enviar". Encerrar assim mesmo é permitido. Os que sobrarem, inclusive no encerramento por prazo, ficam visíveis à administração e não viram issue sozinhos. **[proposta]**

## 5. O que o agente faz

### 5.1 Quando registrar **[proposta]**

- Quando o cliente aprova uma mudança, ou segue para outro assunto sem reclamar dela.
- Quando o cliente pede para registrar, mesmo sem mudança publicada: algo que a sala não consegue mostrar vira ponto só com texto.
- Nunca só porque publicou. Na resposta da publicação, ele pergunta em poucas palavras se ficou como o cliente queria.
- Vários ajustes do mesmo pedido são um ponto só. Se o cliente voltar ao assunto antes do envio, o agente altera o ponto em vez de criar outro.
- Ele conta ao cliente numa frase curta que registrou, sem pedir licença.
- Ele nunca envia: se o cliente pedir, indica o botão "Revisar e enviar".

### 5.2 Ferramentas

- `registrar_ponto`: título, descrição, frase original, mudanças ligadas (nenhuma, uma ou várias), tela (opcional), o que foi simulado (se algo foi) e o número do ponto enviado que ele revê (opcional).
- `alterar_ponto` e `remover_ponto`, pelo número do ponto. Só para os que não foram enviados.
- `ver_pontos`: a lista, com a situação de cada um.

A plataforma manda a lista atual junto com cada pedido do cliente. Assim, o agente conhece o que foi editado, removido ou enviado na tela. O número de um ponto é único na sala e não se repete depois de removido.

A **frase original** tem de ser um trecho do que o cliente escreveu nesta sala, sem contar diferenças de espaço e de maiúsculas. Se não for, a ferramenta recusa e diz por quê: o agente não inventa a fala do cliente.

Um administrador pode conversar numa sala de cliente para ajudar. Cada pedido passa a dizer quando quem escreveu não foi quem abriu a sala, e a issue atribui a frase a quem a escreveu. O agente registra pontos nesse caso também, mas enviar continua sendo só de quem abriu a sala.

A **descrição** é escrita para quem usa a tela: o que muda, para quem e com que regra. Sem arquivo nem termo técnico.

### 5.3 Mudanças e desfazer

- Cada publicação recebe um número na sala, e `publicar` o devolve ao agente. A plataforma guarda o número com o commit.
- **Parte das mudanças de um ponto foi desfeita** (o caso comum: voltar só o último ajuste): o ponto continua valendo com as que restam. `desfazer` avisa o agente, que corrige a descrição. Até lá, a revisão mostra "parte da mudança foi desfeita: confira o texto".
- **Todas foram desfeitas:** o agente pergunta ao cliente se o ponto sai ou fica só como texto. Sem resposta, ele aparece desmarcado, com "a mudança foi desfeita". Se o cliente o marcar, a issue diz que não há código para ele.
- **O ponto já estava na fila** e todas as mudanças dele foram desfeitas: ele sai da fila e volta à lista, desmarcado. Um ponto cuja issue já foi criada não muda.

### 5.4 Imagens **[proposta]**

- `publicar` passa a receber as telas que vão mudar, até três, com a largura (computador ou celular). Cada uma é capturada antes e depois de trocar a versão, e as imagens ficam ligadas àquela mudança.
- Um ponto usa o "antes" da primeira mudança ligada a ele que ainda vale, e o "depois" da última. Assim, a imagem existe mesmo que o ponto só seja criado mais tarde.
- A captura é da página recém-aberta, com o primeiro usuário de demonstração. O que só aparece depois de um clique, como uma janela aberta, não sai na imagem.
- Tela nova não tem "antes". Se uma captura falhar, o ponto fica sem ela, e a publicação nunca deixa de acontecer por isso.

## 6. A issue

Título: o do ponto. Corpo: **[proposta]**

```
> preciso de mais um telefone aqui

**Tela:** /clientes

**Conclusão:** O cadastro passa a ter um segundo telefone, opcional.

**Antes** / **Depois**: (imagens)

**No código:** commit abc1234, na branch sala/7ccc9bfa.

Solicitação de Maria Silva, combinada num protótipo em 26/12/2026.
O código da branch é um protótipo, para referência. A solicitação ainda não foi analisada.
```

- O formato segue o que a equipe já usa para pedidos de cliente: frase original, tela e conclusão.
- **Quem pediu:** só o nome cadastrado na plataforma, nunca o e-mail. A equipe precisa dele para entrar em contato.
- **Simulação:** quando for o caso, uma linha diz qual parte foi simulada na sala, sem efeito real.
- **Ponto que revê outro já enviado:** "Revê a solicitação #12". Ele espera a issue do anterior. Se o envio do anterior for cancelado, segue sem a citação.
- **Código:** os links dos commits só entram se eles já estão na branch da sala no GitHub. O envio espera a branch se atualizar por até 15 segundos e então segue sem eles, com o link da branch, se ela existir. Sem branch, a linha diz que o código do protótipo não está no GitHub, porque a chave do projeto só lê.
- **Imagens:** dentro da issue, se o `gh` as aceitar com a chave do projeto. Se não, a linha diz que elas estão na administração da plataforma, com a sala e o número do ponto. A issue não leva endereço da plataforma, que hoje é provisório.
- Sem label, responsável nem projeto: a triagem é da equipe.

## 7. O envio **[proposta]**

1. A plataforma busca na sala o que faltar e confere se a lista ainda é a que o cliente revisou. Se mudou, pede que ele confira de novo.
2. Os pontos marcados são congelados e entram numa fila gravada no banco. A tela já responde ao cliente.
3. A plataforma cria uma issue por vez e guarda o número de cada uma. A falha de um ponto só segura os que o citam.
4. As imagens vêm depois. Se falharem de vez, a issue continua valendo.

**Uma issue só.** O corpo leva uma marca invisível com o identificador do ponto. Se a plataforma cair, ou a resposta do GitHub se perder, ela procura essa marca nas issues recentes do repositório antes de tentar de novo.

**Falhas.** As passageiras são tentadas de novo em 1, 5, 15 e 60 minutos, como na branch da sala, respeitando o tempo que o GitHub mandar esperar. As que dependem de alguém (chave sem permissão, issues desligadas no repositório, chave vencida) param, aparecem com o motivo na administração e voltam a andar quando o projeto é salvo com uma chave que serve. O cliente só vê "na fila para a equipe".

**Sala encerrada ou pausada.** A fila não depende da VM: textos e imagens já estão na plataforma.

**Projeto que mudou de repositório.** Os pontos vão só para o repositório de onde a sala veio. Se o do projeto agora é outro, não são enviados: a administração vê o motivo, e o cliente vê "não foi possível enviar; fale com a equipe".

**Sair da fila.** Quem enviou pode cancelar enquanto a criação da issue não começou. A fila não desiste sozinha: o envio foi um pedido claro do cliente. O administrador também pode tirar um ponto da fila, por exemplo quando a sala já foi encerrada.

## 8. A chave do GitHub

- Passa a precisar também de **Issues: Read and write**. Sem essa permissão, tudo o mais funciona, e os pontos esperam na fila.
- Anexar imagens exige, segundo o GitHub, permissão de escrita no repositório, que a branch da sala já pede.
- O cadastro do projeto mostra se a chave pode criar issues. A conferência não pode criar nenhuma.
- O cadastro avisa quando o repositório é público: ali, a frase e o nome do cliente ficariam visíveis a qualquer pessoa.

## 9. Na administração **[proposta]**

Na aba Salas, cada sala, aberta ou encerrada, mostra quantos pontos tem. Abrir a lista mostra texto, imagens, mudanças ligadas, situação, link da issue e motivo de atraso. O administrador vê e pode tirar da fila, mas não edita na tela nem envia os pontos de outra pessoa. Na sala que ele mesmo abriu, faz tudo o que um cliente faz.

## 10. Dados

- **Ponto:** sala, número, título, descrição, frase original, tela, o que foi simulado, mudanças ligadas, ponto que revê, situação (rascunho, na fila, enviado, não foi possível enviar, removido), número da issue, motivo do atraso, datas e uma revisão, que muda a cada alteração.
- **Mudança:** sala, número, commit, resumo, pedido que a originou, telas com as imagens, se foi desfeita.
- **Imagens:** arquivos em `dados/salas/<id>/pontos/`, fora do git.
- **Limites:** 50 pontos por sala; título de 120 caracteres, descrição de 4.000 e frase de 1.000; imagem PNG de até 5 MB.

## 11. Segurança

- As restrições do MVP continuam: a chave do GitHub não entra na VM e nunca aparece em argumento de processo, log, erro ou resposta. O `gh` a recebe pelo ambiente, com uma configuração vazia própria: nunca usa a conta do GitHub de quem é dono da máquina.
- O que vem da VM é conteúdo não confiável: formato, tamanho e número são conferidos, e uma imagem só é aceita se for mesmo um PNG. O que não serve é descartado, com o motivo no log e sem o conteúdo.
- Título, descrição e frase com formato de chave, ou com um segredo do projeto, são recusados, com a mesma conferência das anotações. Isso vale também para o que o cliente edita. Uma imagem não dá para conferir assim; a proteção é que a sala só tem dados fictícios.
- No texto da issue, menções (`@alguém`), referências (`#12`), palavras que fecham issues, HTML e links de imagem são neutralizados.
- As imagens são servidas só a quem pode ver a sala e à administração.
- Só quem abriu a sala edita na tela e envia os pontos dela. O serviço da VM não tem como pedir um envio.
- Testes automáticos nunca chamam o GitHub.

## 12. O que muda em decisões e propostas anteriores

- O MVP dizia que a issue leva um link para o ponto na plataforma, onde ficam as imagens e o diff. Agora o diff está na branch da sala, e as imagens devem ir na própria issue. O motivo: a branch passou a existir na fatia 4, e o `gh` ganhou a opção de anexar imagens.
- O MVP dizia que o agente avisa, no envio, sobre a análise da equipe. O aviso continua, dado pela tela (seção 4.2).
- Continua valendo que um ponto não muda depois do envio: mudar de ideia gera outro ponto, que cita o anterior. A exceção é cancelar enquanto ele está na fila, antes de existir a issue.

## 13. Ordem de construção **[proposta]**

1. **Teste com o GitHub de verdade**, antes de construir: criar uma issue com a chave do projeto, anexar uma imagem pelo `gh` e descobrir como conferir a permissão sem criar nada. Cria uma ou duas issues de teste num repositório que o dono do produto indicar, com o aval dele.
2. Pontos na sala: ferramentas do agente, numeração das mudanças, imagens, guarda na plataforma.
3. Lista e revisão na tela.
4. Envio: fila, issue, imagens, falhas.
5. Administração, conferência da chave e aviso ao encerrar.
6. Prova com uma sala real, e medições em `docs/medicoes/fatia-5.md`.

## 14. O que fica para quem constrói

- Nomes de rotas, tabelas e tipos; aparência exata da lista e da revisão, no estilo das telas atuais.
- Como a operação do agente chega à tela logo depois de registrada.
- Como o `gh` anexa as imagens a uma issue já criada (editando ou comentando), conforme o teste do passo 1.
- As salas abertas antes desta fatia têm o agente antigo: continuam funcionando, sem pontos.

## 15. Ainda não confirmado

- Se o `gh` aceita anexar imagens com uma chave *fine-grained*: a documentação não diz. Se não aceitar, vale o caminho sem imagens da seção 6.
- Se dá para conferir a permissão de criar issues sem criar uma. Se não der, a administração mostra "não confirmada" até o primeiro envio.
