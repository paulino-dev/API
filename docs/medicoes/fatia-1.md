# Medições da fatia 1

Feitas em 24/12/2026 na workstation, com a aplicação real e a receita `atividades-juridicas`. São os números que o ponto de validação do desenho pede sobre a sala; os da alteração pelo chat vêm na fatia 2.

**Condição da máquina:** 28 threads, carga entre 65 e 145 durante as medições, por compilações de outros projetos, e um único SSD SATA dividido com elas. Os tempos são, portanto, de uma máquina muito ocupada. Falta repetir com ela livre.

## Imagem base

Construída uma vez por projeto: **3 min 24 s** (criar a VM e esperar o agente, 26 s; preparo, 2 min 55 s; limpeza e snapshot, 3 s).

## Abertura de uma sala

Do clique até a aplicação responder, em segundos:

| Etapa | 1ª | 2ª | 3ª |
|---|---|---|---|
| Preparando a máquina | 22,6 | 15,3 | 16,5 |
| Copiando o projeto | 4,2 | 2,9 | 3,2 |
| Iniciando os serviços | 6,3 | 8,3 | 4,6 |
| Subindo a aplicação | 97,7 | 102,7 | 101,2 |
| **Total aproximado** | **131** | **130** | **145** |

A 1ª abertura foi feita antes de o banco da sala passar a usar `fsync=off`; a 2ª e a 3ª, depois. A 1ª não é, portanto, comparável às outras nas etapas que gravam no banco.

Os totais da 2ª e da 3ª foram medidos do clique ao fim, com a espera entre consultas; o da 1ª é a soma das etapas. Na 3ª, o disco travou por cerca de 40 s e a tela soube com atraso que a sala estava pronta.

Uma quarta abertura, com a versão final e a carga em torno de 50, levou **117 s** (17,2 + 2,5 + 6,1 + 90,8).

Três quartos do tempo são o `dotnet watch` baixando os pacotes e compilando do zero. É onde há mais a ganhar: a imagem base pode já trazer os pacotes e a primeira compilação.

Outra abertura não entrou na tabela: com o disco saturado, a gravação das migrações passou de 30 s, a aplicação caiu ao subir e a sala só ficou pronta depois de um reinício manual (270 s na última etapa). Por isso o banco da sala passou a usar `fsync=off`.

## Uso da sala

| | Valor |
|---|---|
| CPU com a aplicação parada | cerca de 0% das 4 CPUs |
| CPU ao subir e compilar (pico) | 3,8 das 4 CPUs |
| Memória na VM, aplicação parada | 1,2 GiB de 8 GiB |
| Memória na VM ao subir e compilar (pico) | 1,7 GiB |
| Memória ocupada no host por uma sala | 3,6 GiB |
| Disco de uma sala (além da imagem base) | 0,7 GiB |
| Disco da imagem base | 1,3 GiB |
| Armazenamento `api` com a base e uma sala | 2,41 GiB (`incus storage info api`) |

## Operação

| | Tempo |
|---|---|
| Reiniciar a aplicação até a tela voltar sozinha | 37 s, dos quais 10 s parando |
| Primeira tela depois de reiniciar | 4,8 s |
| Telas seguintes | 0,3 a 0,7 s, iguais com e sem o proxy |
| Encerrar uma sala, pronta ou em montagem | 0,7 a 2,3 s, e 32 s com o disco saturado |

## O que os números mostram

- Uma sala cabe com folga na máquina. O limite é o disco: quando ele satura, o Incus deixa de responder por mais de 10 s.
- A espera de mais de 2 minutos para abrir é o ponto a melhorar.
