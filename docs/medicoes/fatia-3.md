# Medições da fatia 3

Feitas em 25/12/2026 na workstation, com a aplicação real, a receita `atividades-juridicas`, os dados fictícios e o modelo `claude-opus-5-6`. A plataforma rodou com um esquema próprio no banco, uma pasta de dados temporária e outra porta, só em 127.0.0.1. As pessoas, um administrador e dois clientes, usaram navegadores sem janela, com perfis separados.

**Condição da máquina:** 28 threads, com carga entre 3 e 12. Nas fatias 1 e 2 ela chegou a 145 e a 91, então os tempos não são comparáveis diretamente.

**Método:** os tempos das etapas são os que a plataforma grava; os outros foram medidos no navegador ou no script, do pedido à resposta. O gasto é o `gasto_usd` do banco, comparado ao custo que o SDK do agente informa dentro da VM.

## Imagem base

Refeita em **5 min 10 s**. O comando remove a imagem atual logo no começo: enquanto a nova não fica pronta, nenhuma sala abre.

## Abertura de uma sala

| | Duas ao mesmo tempo | Uma por vez (sete aberturas) |
|---|---|---|
| Do clique até ficar pronta | 46,2 s cada | de 43,7 a 47,1 s |

Subir a aplicação leva cerca de metade do tempo (21 a 23 s), e criar a VM, um quarto (11 a 12 s).

## Pedidos ao agente

| Pedido | Tempo | Gasto (US$) |
|---|---|---|
| Troca de texto, pessoa A, ao mesmo tempo que B | 47,1 s | 0,1103 |
| Troca de texto, pessoa B, ao mesmo tempo que A | 45,9 s | 0,1069 |
| Interrompido pelo teto da sala | não medido | 0,0884 |
| Interrompido por "Parar", já publicando | 22,8 s | 0,0161 |
| Depois de 10 min 30 s de sala pausada | 45,5 s | 0,0665 |
| Com a plataforma morta (`kill -9`) e religada no meio | 33,9 s | 0,0317 |
| Com o banco parado por 60 s no meio | 97 s | 0,0332 |

Em todos os comparados, o gasto do banco foi igual ao do SDK. O total da chave foi de **US$ 0,49**.

**O teto não é exato.** Com ele em US$ 0,1303, a sala parou em US$ 0,1987: a chamada em andamento termina e é cobrada.

## Pausar e continuar

"Continuar" levou de 0,6 a 0,9 s, com o login da aplicação mantido e o relógio da VM certo (diferença de 88 ms). Com a pausa em 2 min, quem só navegou por 4 min 30 s não foi pausado; quem parou, foi. O mesmo valeu para a aplicação aberta em aba própria, com a pausa em 1 min e toques por 3 min 30 s.

## Encerrar e guardar as alterações

| Sala | Patch guardado em | Encerrada em |
|---|---|---|
| Pronta (sem mudança no código) | 0,2 s | 0,9 s |
| Pausada | 0,3 s | 1,1 s |
| VM desligada | 10,6 s | 13,0 s |
| Sem dono, pela administração | não medido | 1,4 s |

Os limites do código são de 75 s para guardar (não se tenta com menos de 60 s) e de 25 s reservados para remover. No caso mais lento, guardar usou 11 s e remover, 2 s. Há folga nesta carga; com a máquina muito ocupada, não foi medido.

Os `alteracoes.patch` conferidos entraram com `git apply` num clone limpo, no commit da sala: os de mudanças feitas pelo agente e um de 387 KB, feito à mão, com um arquivo binário e texto acentuado.

**Pelo prazo de dias.** Com a data do último uso recuada em 8 dias no banco, uma sala pausada e uma com a VM desligada foram encerradas sozinhas, com as alterações guardadas, pouco depois dos 5 min de carência que contam da subida da plataforma.

## O que foi provado

- **Isolamento.** Estado, conversa, pedidos, usuários de demonstração e todas as ações na sala da outra pessoa respondem o mesmo 404 de uma sala que não existe, nos dois sentidos. O cliente não alcança a administração.
- **Chaves.** As da Anthropic e do GitHub, a chave mestra e a senha do banco não estão nos arquivos, nos processos nem no journal das duas VMs. Uma marca plantada nos três lugares foi encontrada pela mesma busca. A memória dos processos não foi examinada.
- **Teto.** No limite, a sala recusa pedidos e avisa; com o teto aumentado pela administração, a mesma sala voltou a atender.
- **Pessoa desativada com a sala aberta.** Perdeu o acesso em menos de 0,1 s e a sala ficou; reativada, voltou a ela. Com a senha trocada, as conexões caíram em até 0,4 s.
- **Banco parado por 60 s.** As telas avisaram, o pedido em andamento terminou e o gasto foi gravado depois. Nada precisou ser reiniciado.
- **Cópia do banco.** Restaurada em outro banco, as chaves foram lidas com a mesma chave mestra e recusadas com outra.
- **Administração.** Cadastros, vínculos, teto, conversa, gasto, aviso de imagem base ausente e sala sem dono, usados pela tela.

## Defeito encontrado e corrigido

Encerrar pelo botão uma sala com a VM desligada falhava: o tempo que sobrava do prazo tinha fração de milissegundo, e o Node a recusa como limite de um processo. A remoção da VM nem começava.

## O que não foi provado

- **Um reinício de verdade da workstation.** Foi simulado, desligando a VM à força e trocando a marca de partida. A sala avisou que não podia mais ser retomada, e a VM ligada por fora foi desligada em 41 s.
- **A máquina muito ocupada** e mais de três salas ao mesmo tempo.
- **O acesso pela internet**, por ngrok, e o uso por pessoas de verdade: é o teste do dono do produto.

## Limites conhecidos

- **Falta de energia logo depois de uma publicação.** Numa das simulações, a VM foi desligada à força segundos depois de um commit, e o objeto dele ficou vazio no disco: o git não força a gravação dos objetos. As alterações dessa sala não puderam ser guardadas. O prazo a manteve e avisou a administração; o botão a encerrou sem o patch, com o motivo só no console.
- **Consulta ao Incus.** Uma consulta passou de 10 s durante uma abertura, e outras falharam enquanto uma VM era removida. A seguinte deu certo, sem efeito visto nas salas. A causa da primeira não foi encontrada.
