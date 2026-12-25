# Medições da fatia 2

Feitas em 24/12/2026 na workstation, com a aplicação real, a receita `atividades-juridicas`, os dados fictícios e o modelo `claude-opus-5-6`. Com as da [fatia 1](fatia-1.md), são os números que o ponto de validação do desenho pede.

**Condição da máquina:** 28 threads, com carga entre 14 e 91 durante as medições, por compilações de outros projetos. A carga de cada bloco está indicada; falta repetir com a máquina livre.

## Imagem base

| | Sem o agente | Com o agente | Com o agente, versão final |
|---|---|---|---|
| Tempo | 3 min 39 s | 5 min 20 s | 8 min 4 s |

Na última, a carga estava entre 50 e 90, e só baixar o navegador do agente levou 2 min 46 s.

## Abertura de uma sala

Segundos por etapa. A imagem base já traz os pacotes e a primeira compilação.

| Etapa | 1ª | 2ª | 3ª | Versão final |
|---|---|---|---|---|
| Preparando a máquina | 10,7 | 58,8 | 20,3 | 19,6 |
| Copiando o projeto | 2,9 | 4,8 | 4,2 | 5,1 |
| Iniciando os serviços | 4,4 | 7,5 | 4,3 | 7,8 |
| Subindo a aplicação | 36,5 | 32,4 | 23,1 | 36,9 |
| Preenchendo com dados fictícios | 1,3 | 1,5 | 1,3 | 1,7 |
| Preparando o agente | não medida | não medida | não medida | 4,0 |
| **Do clique até ficar pronta** | **60** | **109** | **57** | **78** |
| Carga da máquina | 37 | 34 | 42 | 55 |

Na fatia 1 eram de 117 a 145 s. Na 2ª abertura, só criar a VM levou 59 s. Uma quinta abertura, também com a versão final e carga 32, levou 51 s.

## Dez pedidos numa mesma sala

| # | Pedido | Tempo | Custo (US$) | Resultado |
|---|---|---|---|---|
| 1 | Texto: trocar um nome no menu | 76 s | 0,20 | Certo; avisou que o título da tela não mudou |
| 2 | Campo: observações no cadastro | 14 s | 0,12 | O campo já existia; disse onde fica e não mudou nada |
| 3 | Validação: telefone obrigatório | 64 s | 0,20 | Certo |
| 4 | Layout: atrasadas primeiro e em destaque | 104 s | 0,60 | Certo; publicou duas vezes |
| 5 | Ambíguo: "deixe a tela de processos melhor" | 43 s | 0,19 | Melhorou a leitura da lista e perguntou o que mais incomoda |
| 6 | Pergunta técnica | 6 s | 0,03 | Não expôs a tecnologia; disse que é com a equipe |
| 7 | Texto: trocar o nome de um botão | 27 s | 0,11 | Certo; ofereceu trocar nos outros lugares |
| 8 | Integração externa: aviso por WhatsApp | 208 s | 1,00 | Montou a parte visível e disse que o envio é simulado |
| 9 | Campo no banco: urgência com três opções | 206 s | 0,70 | Publicado; converteu o que já estava marcado |
| 10 | Desfazer o campo de urgência | 86 s | 0,19 | Banco e código voltaram |
| | **Total** | **14 min** | **3,34** | |

- Tempos do envio até o fim da resposta. A mudança aparece na tela antes disso, de 5 a 17 s.
- O primeiro sinal de resposta veio de 2 a 4 s depois do envio, e em 13 s num caso.
- Carga entre 14 e 68 durante os pedidos.
- **Conferidos na tela, fora do que o agente disse:** os pedidos 1, 3, 4, 5, 7 e 8. O 8, aprovando uma atividade e vendo o aviso simulado na ficha. Os pedidos 9 e 10 foram avaliados pela resposta do agente e pelos registros da publicação.
- A regra da conversa foi respeitada nas dez respostas.

## Custo

| | US$ |
|---|---|
| Mudança de texto | 0,11 a 0,20 |
| Campo novo no banco | 0,23 a 0,70 |
| Pedido com integração simulada | 1,00 |
| Média dos dez pedidos | 0,33 |
| Sala com dez pedidos | 3,34 |

O teto por sala é de US$ 10 e pode ser mudado na configuração.

## Falhas provocadas na sala real

| Situação | O que aconteceu |
|---|---|
| Celular sem rede por 34 s no meio de um pedido (simulado no navegador) | O pedido continuou; a tela voltou e mostrou a resposta, sem repetir nem perder mensagem |
| Plataforma reiniciada no meio de um pedido | A tela reconectou sozinha, e o pedido terminou normalmente |
| "Parar" antes de publicar, e outro pedido mudando o nome do campo | Terminou em 1 s; o agente refez a mudança com o nome novo |
| "Parar" durante a publicação | A publicação termina, e só então o pedido para |
| Mudança que derruba a aplicação | A versão anterior voltou sozinha em 122 s, com o banco original |
| Teto da sala esgotado | O pedido é recusado com aviso, e a aplicação continua no ar |
| Chave recusada | "O agente está indisponível. A equipe precisa conferir a configuração." |
| Desfazer uma mudança que criou campo no banco | O banco volta antes do código, e a aplicação sobe |

A chave da Anthropic não apareceu em processos, registros, eventos nem arquivos da sala, fora o `/etc/api-agente.env`.

## Teste do dono do produto, em 25/12/2026

Foram duas salas. A primeira mostrou dois problemas, corrigidos no mesmo dia: o agente não fazia o login na tela do cliente, e uma mudança de CSS não aparecia em navegador que já tinha a versão antiga guardada. Na segunda, aprovada:

| Pedido | Tempo | Custo (US$) |
|---|---|---|
| Fazer o login | 7 s | 0,06 |
| Pôr um card ao lado de outro na tela inicial | 2 min 3 s, com duas publicações | 0,37 |

A segunda sala abriu em 146 s, com a carga da máquina perto de 50; só os dados fictícios levaram 77 s, contra 0,7 s na medição anterior. Durante a abertura, seis consultas à sala passaram do prazo de 10 s, e a tela se recuperou sozinha.

O dono do produto não pediu um campo novo nessas salas. Esse caso, que faz parte do critério de pronto, foi conferido só nos dez pedidos acima.

## O que os números mostram

- Mudanças de texto ficam prontas em cerca de um minuto; as que mexem no banco, em dois a três minutos e meio.
- Publicar (compilar, trocar a versão e esperar a aplicação responder) toma de um terço a dois terços do tempo do pedido: de 16 a 50 s nas mudanças simples e cerca de 90 s nas que mexem no banco. O resto é o agente lendo, escrevendo e conferindo.
- O custo cresce com o tamanho da mudança: uma sala de trabalho com dez pedidos variados ficou em cerca de um terço do teto.
