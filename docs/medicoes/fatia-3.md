# Medições da fatia 3

Feitas em 25/12/2026 na workstation, com a aplicação real, a receita `atividades-juridicas`, os dados fictícios e o modelo `claude-opus-5-6`. A plataforma rodou com um esquema próprio no banco, uma pasta de dados temporária e outra porta, só em 127.0.0.1. As pessoas, um administrador e dois clientes, usaram navegadores sem janela, com perfis separados.

**Condição da máquina:** 28 threads, com carga entre 3 e 12. Nas fatias 1 e 2 ela chegou a 145 e a 91, então os tempos não são comparáveis diretamente.

**Método:** os tempos das etapas são os que a plataforma grava; os outros foram medidos no navegador ou no script, do pedido à resposta. O gasto é o `gasto_usd` do banco, comparado ao custo que o SDK do agente informa dentro da VM.

## Imagem base

Refeita duas vezes, em **5 min 10 s** e **4 min 31 s**. O comando remove a imagem atual logo no começo: enquanto a nova não fica pronta, nenhuma sala abre.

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

"Continuar" levou de 0,6 a 0,9 s, com o login da aplicação mantido e o relógio da VM certo (diferença de 88 ms). Com a pausa em 2 min, quem só navegou por 4 min 30 s não foi pausado; quem parou, foi. O 0,6 s e a diferença de relógio são da volta depois de 10 min 30 s de pausa. O mesmo valeu para a aplicação aberta em aba própria, com a pausa em 1 min e toques por 3 min 30 s.

## Encerrar e guardar as alterações

| Sala | Patch guardado em | Encerrada em |
|---|---|---|
| Pronta (sem mudança no código) | 0,2 s | 0,9 s |
| Pausada | 0,3 s | 1,1 s |
| VM desligada | 10,6 s | 13,0 s |
| Sem dono, pela administração | não medido | 1,4 s |

Os limites do código são de 75 s para guardar (não se tenta com menos de 60 s) e de 25 s reservados para remover. No caso mais lento, guardar usou 11 s e remover, 2 s. Com a carga entre 3 e 12, há folga quando a VM liga e desliga normalmente. Não se sabe se ela basta com a máquina muito ocupada, e uma VM fugiu disso: numa das simulações de queda, o `incus stop` que a desliga depois de guardar passou do limite de 60 s em duas tentativas, com o kernel dela inundando o console de avisos do vídeo virtual. A causa não foi encontrada. No encerramento seguinte, pelo botão, a mesma VM foi removida em 10,8 s.

Os `alteracoes.patch` conferidos entraram com `git apply` num clone limpo, no commit da sala: os de mudanças feitas pelo agente e um de 387 KB, feito à mão, com um arquivo binário e texto acentuado.

**Pelo prazo de dias.** Com a data do último uso recuada em 8 dias no banco, uma sala pausada e uma com a VM desligada foram encerradas sozinhas, com as alterações guardadas, pouco depois dos 5 min de carência que contam da subida da plataforma.

## O que foi provado

- **Isolamento.** Estado, conversa, pedidos, usuários de demonstração e todas as ações na sala da outra pessoa respondem o mesmo 404 de uma sala que não existe, nos dois sentidos. O cliente não alcança a administração.
- **Chaves.** As da Anthropic e do GitHub, a chave mestra e a senha do banco não estão nos arquivos, nos processos nem no journal das duas VMs. Uma marca plantada nos três lugares foi encontrada pela mesma busca. A memória dos processos não foi examinada.
- **Teto.** No limite, a sala recusa pedidos e avisa; com o teto aumentado pela administração, a mesma sala voltou a atender.
- **Pessoa desativada com a sala aberta.** Perdeu o acesso em menos de 0,1 s e a sala ficou; reativada, voltou a ela. Com a senha trocada, as conexões caíram em até 0,4 s.
- **Banco parado por 60 s.** As telas avisaram, o pedido em andamento terminou e o gasto foi gravado depois. Nada precisou ser reiniciado.
- **Cópia do banco.** Feita e restaurada com os comandos do `infra/README.md`, do banco inteiro, em outro banco vazio (só o nome dele mudou no comando): as seis tabelas ficaram iguais, o administrador conseguiu entrar, e as chaves foram lidas com a cópia da chave mestra. Com outra chave mestra, foram recusadas.
- **Administração.** Cadastros, vínculos, teto, conversa, gasto, aviso de imagem base ausente e sala sem dono, usados pela tela.

## Defeitos encontrados e corrigidos

**Encerrar pelo botão falhava.** O tempo que sobra do prazo quase sempre tem fração de milissegundo, e o Node a recusa como limite de um processo: a remoção da VM nem começava, e a tela mostrava um erro. Foi observado uma vez, com a VM desligada. Pelo código, atingia quase todo encerramento pelo botão, em qualquer estado, porque todos passam o que sobra do prazo; isso é dedução, porque os outros estados só foram medidos depois da correção.

**A falha ao guardar as alterações era silenciosa.** Pelo botão, a sala era encerrada sem a cópia, e só o console dizia. Agora quem encerra é avisado, e o aviso fica na sala encerrada, na administração.

## Queda da VM logo depois de um commit

Numa das simulações, a VM foi desligada à força segundos depois de um commit, e o objeto dele ficou vazio no disco: as alterações não puderam ser guardadas. A imagem base passou a ter `core.fsync committed`, e a sequência de git do agente foi repetida numa sala real, com `incus stop --force` depois de uma espera, a VM religada e o patch gerado. O controle usou o valor padrão do git.

| Queda depois do commit | Com `core.fsync committed` | Com o padrão do git |
|---|---|---|
| De 0 a 5 s | commit salvo em 2 de 25 | commit salvo em 2 de 21 |
| De 6 a 12 s | 12 de 12 | 10 de 10 |

**A configuração não resolveu.** Nos primeiros 5 segundos ou pouco mais, o commit se perde com ela ou sem ela: o repositório volta inteiro, no commit anterior. A explicação provável é o sistema de arquivos da VM só gravar a troca da referência do git a cada 5 s. O objeto vazio não apareceu de novo em nenhuma das rodadas, nem no controle; por isso, não se sabe se a configuração o evita. Ela foi mantida, porque é o que o git documenta para esse caso.

## O que não foi provado

- **Um reinício de verdade da workstation.** Foi simulado, desligando a VM à força e trocando a marca de partida. A sala avisou que não podia mais ser retomada, e a VM ligada por fora foi desligada em 41 s.
- **A máquina muito ocupada** e mais de três salas ao mesmo tempo.
- **O roteiro "Atualizar da fatia 2"**, do `infra/README.md`, nunca foi executado em sequência. O encerramento de uma sala antiga, com as alterações guardadas, foi provado com um Incus simulado e com uma sala atual sem dono e sem a marca do portão, não com uma da fatia 2.
- **A sala em remoção, vista na tela da administração.** A janela é curta demais para ser vista; só os testes a cobrem.
- **O acesso pela internet**, por ngrok, não foi medido aqui: foi conferido no teste do dono do produto (abaixo).

## Limites conhecidos

- **Queda da VM nos segundos seguintes a uma publicação.** A última publicação pode se perder (medição acima). Como o repositório volta inteiro, no commit anterior, a plataforma não tem como saber, e **não avisa**: guarda o que restou. Se o repositório ficar danificado, o prazo mantém a sala e avisa a administração, e o botão a encerra sem a cópia e avisa quem encerrou.
- **Consulta ao Incus.** Uma consulta passou de 10 s durante uma abertura, e outras falharam enquanto uma VM era removida. A seguinte deu certo, sem efeito visto nas salas. A causa da primeira não foi encontrada.

## Teste do dono do produto, em 25/12/2026

Aprovado: o roteiro da Task 9 (Step 6 do plano), do cadastro do cliente à conversa e ao gasto vistos pelo administrador, funcionou.

A primeira abertura de sala falhou, com "could not read Username for 'https://github.com'": o campo da chave do GitHub do projeto guardava a chave da Anthropic. Corrigido no cadastro, a sala abriu. A tela não avisa quando uma chave é colada no campo errado.
