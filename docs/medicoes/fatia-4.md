# Medições da fatia 4

Feitas entre a noite de 25/12 e a madrugada de 26/12/2026, na workstation, com o modelo `claude-opus-5-6` na conta de cada projeto. Foram usados o projeto atual, com a receita `atividades-juridicas`, e o site de exemplo de `tests/apoio/site-de-exemplo`: a tela em Node, a API em Python, o banco em SQLite, login e um README errado de propósito.

**Condição da máquina:** a carga só foi anotada na troca da imagem, entre 30 e 48, por outro trabalho. Os tempos não são comparáveis diretamente com os das outras fatias.

**Método:** o tempo de trabalho e o gasto de cada preparo são os que a plataforma grava. O tempo de trabalho não conta a fila. Cada caso foi medido uma vez, a não ser quando a tabela mostra mais de um valor. Os projetos de teste e o pedido de estudo entraram direto no banco, sem passar pela tela.

**O dono do produto testou e aprovou em 26/12/2026.** Cadastrou pela tela um segundo projeto de verdade, uma API em .NET 9 com SQL Server, sem telas próprias além da página de testes dela. O preparo terminou em `pronto` em 26 min 27 s, na primeira prova, por US$ 1,80, com o que foi simulado dito na tela. Ele abriu uma sala, pediu uma mudança (US$ 0,26 na sala até ali) e viu o commit na branch da sala no GitHub.

## Preparos

| Preparo | Resultado | Do pedido ao fim | Trabalho | Gasto (US$) | Provas |
|---|---|---|---|---|---|
| Site de exemplo | `pronto` | 8 min 18 s | 461 s | 0,52 | 1 |
| O mesmo site, como outro projeto, com o conhecimento técnico do primeiro | `pronto` | 8 min 58 s, com cerca de 62 s de fila | 478 s | 0,56 | 1 |
| Programa de linha de comando, que não é site | `nao-conseguiu`, com motivo claro | 4 min 28 s, com cerca de 46 s de fila | 223 s | 0,09 | não anotado |
| Variação do site de exemplo, com o acervo cifrado e sem a chave dele | `pronto`, com dados inventados | 7 min 20 s, com cerca de 41 s de fila | 400 s | 0,42 | 1 |
| "Estudar o projeto", no projeto atual | `pronto` | 5 min 31 s | não anotado | 1,58 | não se aplica |

No primeiro, explorar levou cerca de 275 s, em dois trechos; provar, cerca de 184 s; e estudar, 41 s. São tempos aproximados, e a soma passa do tempo de trabalho gravado.

**O conhecimento técnico não trouxe ganho nesta comparação.** O segundo preparo do mesmo site demorou e custou um pouco mais que o primeiro. O site é pequeno, e os dois passaram na primeira prova. Com uma amostra de cada, isso não diz se ele ajuda ou não num projeto maior, nem se a diferença é mais do que variação.

**Sem a chave, o agente não perguntou.** O acervo cifrado só abre com uma chave que só uma pessoa tem, e a prova foi feita para ver o preparo parar em `aguardando`. O agente não abriu nem contornou o arquivo: gerou documentos fictícios, com uma chave aleatória, e registrou isso nas anotações de produto. A tela disse só que o projeto estava pronto, sem aviso.

**O que foi anotado:**

- Site de exemplo: 6 anotações de produto, uma delas com os 7 erros do README, e 1 "como rodar", sem nomes do projeto. O segundo preparo gravou outra "como rodar", de assunto idêntico, porque cada projeto tem a sua.
- Programa que não é site: 1 de produto e nenhuma técnica.
- Projeto atual: 14 de produto e 1 "como rodar", sem nomes do projeto e sem repetir as 3 que já existiam.

## Sala do site de exemplo

A sala aberta com a receita que o agente escreveu ficou pronta em 18,9 s. Três pedidos, por US$ 0,27 no total:

| Pedido | Tempo |
|---|---|
| Coluna nova na tela, com campo no banco | 38 s |
| Desfazer | 20 s |
| Pedir de novo | 18 s |

Foi conferido com o login feito dentro da VM: a coluna aparece, salvar funciona e o valor continua lá depois de a aplicação reiniciar.

## Salas do projeto atual

| | Tempo |
|---|---|
| Abrir a sala | de 46,8 a 47 s, em três aberturas |
| Trocar um título | 51 s |
| Campo novo, com banco | 150 s |
| **Desfazer o campo** | **150 s**: cerca de 70 s voltando o banco e 80 s reiniciando |
| Mudanças durante e depois da troca da imagem | 41, 50 e 60 s |
| Desfazer essas mudanças | de 11 a 16 s |

**Desfazer um campo do banco ficou mais lento no projeto atual:** 150 s, contra 86 s na fatia 2. No site de exemplo foram 20 s. A causa não foi apurada, e a carga da máquina nas duas medições não é a mesma.

## Imagem base e troca

| Etapa | Tempo |
|---|---|
| Só construir a imagem | 4 min 36 s |
| Construir, provar e trocar, com a carga entre 30 e 48 | 9 min 54 s |
| – construir | 7 min 11 s |
| – provar | 2 min 40 s |
| – trocar | 2 s |
| Recusar uma receita com a porta errada | 7 min 40 s |

O armazenamento passou de 6,83 para 9,97 GiB usados, contando as salas abertas no teste.

## Branch da sala e conhecimento nas salas

- A branch ficou igual à sala em 2,5 a 2,9 s depois de publicar ou desfazer. Nas quatro conferências, o commit da VM era o da branch. Um pedido que só faz uma pergunta não gera envio.
- As anotações de produto chegaram à plataforma cerca de 5 s depois do fim do pedido. Outra sala do mesmo projeto as recebeu e respondeu certo em 11 s, por US$ 0,13.
- Em três pedidos, o agente da sala **não fez nenhuma anotação técnica**. As que existem vieram dos preparos e do estudo.

## O que foi provado na máquina real

- **Do repositório à sala, sem receita escrita à mão:** o site de exemplo ficou pronto, apesar do README errado, e uma sala dele atendeu pedidos. O repositório era local, e por isso a branch dessa sala não foi enviada a lugar nenhum.
- **O que não serve termina cedo.** O programa que não é site terminou em `nao-conseguiu`, com o motivo, e nenhuma VM sobrou.
- **Plataforma derrubada (`kill -9`) em três situações.** Ela voltou em 2 s na primeira queda. Nada recomeçou sozinho, e as VMs foram apagadas:

| Situação na queda | Depois da subida |
|---|---|
| `explorando`, com outro projeto na fila | Os dois `interrompido`, e as imagens de antes mantidas |
| `provando` | `interrompido`; a imagem candidata apagada e a em uso, a mesma. Gasto registrado: US$ 0,46 |
| `estudando` | `pronto`, com o aviso de que o estudo não terminou, e a imagem nova em uso. Gasto registrado: US$ 0,38 |

- **Troca da imagem com salas abertas.** As que vieram da imagem antiga continuaram publicando e desfazendo; uma delas foi pausada pelo prazo de 30 min, voltou em menos de 1 s e funcionou.
- **Receita errada não entra em uso.** Com a porta errada, a prova a recusou, a imagem em uso não mudou e nada sobrou.
- **VM do preparo.** Com um projeto PHP inventado e respostas prontas no lugar do modelo, em 4 min 27 s: instalação, captura da tela, recusas, e o desligamento forçado, em 61 s, de uma VM presa. Com o filtro de endereço, uma VM não se passou por outra; sem ele, no controle, sim.
- **Filtro de endereço nas salas.** Numa cópia da imagem do projeto atual, com o filtro, a internet e o Docker funcionaram, também depois de pausar e retomar, e a VM não respondeu por um endereço que não era dela; na cópia sem o filtro, respondeu.
- **Segredo de teste.** Um valor com aspas, `$`, `#` e acento chegou exato à aplicação e não apareceu na unidade, nos argumentos nem no registro. Um commit com o valor foi barrado, e a branch não mudou.
- **Chaves.** Nenhuma credencial do GitHub na VM da sala que enviou para a branch.

## O que só os testes automáticos cobrem

A suíte tinha 2.995 testes no commit medido por último (`94ae085`), pelo relato de quem o fez.

- As telas novas da administração: o preparo, a conferência das chaves ao salvar, os segredos e o link da branch. A do preparo foi vista num navegador, mas com um serviço falso.
- O `ajuste` no código que a receita pode trazer.
- O texto das recusas do GitHub, que a plataforma reconhece para dizer o motivo.
- A anotação apagada que não volta depois de um reinício.
- O limite de gasto, o de tempo, o de 7 dias de espera e a falta de espaço em disco.

## O que não foi provado

- **Cancelar um preparo** e **responder a uma pergunta pela tela**. Exigem uma conta de administração, que não foi criada para o teste. Os dois têm testes automáticos.
- **Um preparo que precise de mais de uma prova.** Todos os que ficaram prontos passaram na primeira: a correção da receita pelo agente depois de uma recusa não foi vista de verdade.
- **O estado `aguardando`**, e uma queda nele. A prova feita para isso terminou em `pronto`, porque o agente inventou os dados em vez de perguntar. Só os testes automáticos cobrem os dois.
- **O ganho das anotações** no trabalho de uma sala, que não foi medido.

## Gasto

| | US$ |
|---|---|
| Preparos medidos | de 0,09 a 1,80 |
| Projetos de teste: quatro preparos que chegaram ao fim e três interrompidos por quedas | 2,44 |
| Sala do site de exemplo | 0,27 |
| Estudo do projeto atual | 1,58 |
| Prova do conhecimento em duas salas | 1,50 |
| Prova das receitas e dos segredos numa sala | 0,67 |

**O gasto da chamada cortada por uma queda pode não ser registrado.** A plataforma grava o custo quando a resposta do modelo começa e, depois, a cada 5 s; o que vem antes disso se perde. Na queda em `explorando`, depois de cerca de 45 s, ela mostra US$ 0,00, mas essa situação inclui criar a VM: não se sabe se já havia uma chamada em andamento.

## Os limites de US$ 10 e 2 horas

**Proposta: manter os dois.** No segundo projeto real, o mais caro e o mais longo, o preparo usou 18% do limite de gasto e 22% do de tempo. Mas esses números não servem para baixar os limites:

- quase todos são de sites pequenos, que passaram na primeira prova. Num projeto maior, uma receita recusada pode custar mais duas rodadas de correção e prova;
- o limite não é uma previsão de gasto: o preparo que termina antes não custa mais por causa dele. Um limite baixo demais joga fora o que já foi gasto;
- quem quiser menos num projeto pode mudar o teto dele no cadastro.

**A rever: os 600 s que a receita do projeto atual dá para a aplicação iniciar.** Desde esta fatia, o mesmo prazo vale depois de reiniciar numa publicação: uma versão que trave sem dizer nada leva até 10 minutos para ser desfeita. As salas dele abrem em cerca de 47 s, o que sugere um valor menor, como 300. Não foi mudado, porque falta medir com a máquina muito ocupada.

## Limites conhecidos

- Nas provas acima, quando o agente trocou por dados inventados algo que ele não podia ter, a tela disse que o projeto estava pronto, sem aviso, e isso só apareceu na aba Conhecimento. Corrigido depois das medições: ele informa o que trocou ao entregar a receita, e a tela mostra em "O que o agente simulou". No segundo projeto real, o agente preencheu o campo, com o banco e a chave que ele trocou.
- Nas provas acima, o preparo interrompido na fila disse que "estava em andamento", embora não tivesse começado. Corrigido depois das medições: agora diz que a plataforma parou antes de ele começar.
- Dois projetos com as mesmas tecnologias gravam anotações "como rodar" quase iguais.
- Os da operação estão em "O preparo dos projetos", no [infra/README.md](../../infra/README.md).
