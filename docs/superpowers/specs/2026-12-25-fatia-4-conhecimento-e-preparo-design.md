# Fatia 4: conhecimento, preparo do projeto e branch da sala — desenho

Data: 25/12/2026. Estado: aprovado pelo dono do produto em 25/12/2026.

Complementa o [desenho do MVP](2026-12-24-area-de-prototipacao-interativa-design.md). Onde os dois divergirem, vale este. **[decisão]** é o que o dono do produto disse; **[proposta]** é escolha de quem escreveu, que ele ainda pode corrigir.

## 1. Intenção

Até a fatia 3, a plataforma só roda um projeto, com uma receita escrita à mão. A ideia é que ela funcione com tecnologias e linguagens diferentes. Para isso ela precisa **aprender a rodar** cada projeto, guardar o que aprendeu e usar isso no seguinte. **[decisão]**

Ao fim do cadastro de um projeto, um agente sobe a aplicação numa VM e garante que ela roda. O que ele aprende vai para duas tabelas: conhecimento técnico, que serve a outros projetos, e conhecimento do produto, que é só daquele. **[decisão]** E a equipe passa a receber o código de cada sala numa branch do repositório. **[decisão]**

**A plataforma roda sempre uma versão de teste (sandbox), nunca a de produção.** Quem cadastra o projeto é responsável por indicar a branch de uma versão de teste ou homologação. **[decisão]**

**Pronto quando:** o dono do produto cadastra um segundo projeto, um site de tecnologia diferente do primeiro, sem ninguém escrever receita; ele fica pronto; um cliente abre uma sala nele e pede uma mudança; a mudança aparece na tela e na branch da sala.

## 2. Objetivos, não-objetivos e anti-objetivos

### Objetivos

- Preparar sozinho, no cadastro, sites que rodem em Linux, em qualquer linguagem.
- Provar que o caminho aprendido funciona do zero antes de liberar o projeto.
- Guardar os dois tipos de conhecimento e entregá-los a quem precisa.
- Espelhar cada sala numa branch, quando a chave do GitHub permitir.

### Não-objetivos desta fatia

- **Serviços e APIs sem tela**: fatia seguinte. **Programas Windows**: depois, começando por um teste de viabilidade. **[decisão]** quanto à ordem.
- Busca semântica (issue #2) e abertura por snapshot (issue #1).
- Conjunto de dados fictícios feito pelo agente e escolha entre vazio e fictício (fatia 6). O preparo cria só o necessário para entrar na aplicação.
- Pontos definidos e issues (fatia 5).
- Pull request. A plataforma só cria branches de sala.

### Anti-objetivos

- Projeto marcado como pronto que não abre para o cliente.
- Conhecimento técnico levar regra de negócio, código, senha ou nome de um cliente a outro.
- Uma sala gravar em qualquer branch que não seja a dela.
- O preparo gastar sem limite.

## 3. O que muda em decisões anteriores

- "Outras stacks além da do primeiro projeto" era não-objetivo: passa a ser objetivo. **[decisão]**
- "O agente publicar branch no repositório do projeto" era não-objetivo: a plataforma, e não o agente, passa a publicar a branch da sala. Pull request continua fora. **[decisão]**
- "A chave do GitHub só lê o código e cria issues": pode também gravar conteúdo. Sem essa permissão, tudo o mais funciona. **[decisão]**
- A receita escrita à mão e a "primeira sala" de estudo dão lugar ao preparo. **[decisão]**

Continuam valendo: as chaves nunca entram na VM; a VM não alcança a rede local nem outra sala; nenhum dado real numa sala.

## 4. Abordagens consideradas

### 4.1 Como aprender a rodar

| Abordagem | A favor | Contra |
|---|---|---|
| **Um agente explora numa VM e entrega uma receita; a plataforma a prova em outra VM** — escolhida | O resultado se repete sem agente; reaproveita a receita, a imagem base e a abertura de sala que já existem | Duas VMs e mais minutos no cadastro |
| Guardar a VM em que o agente conseguiu | Mais rápido | Ninguém sabe refazê-la quando o código muda; pode depender de algo feito por acaso |
| O agente sobe a aplicação a cada sala | Não há receita | Cada cliente espera e paga pelo aprendizado |

### 4.2 Onde guardar o conhecimento

Banco da plataforma, em duas tabelas. **[decisão]** Arquivos `.md` no repositório foram descartados: exigiriam chave com escrita, e cada novidade esperaria a equipe aceitar.

### 4.3 O que a branch mostra

Espelho da sala: um commit por alteração publicada, e o desfeito some. **[decisão]** Foram descartados o histórico com as reversões e o commit único.

## 5. O preparo do projeto

### 5.1 Situações

O preparo passa por `preparando` → `pronto`, com dois desvios: `aguardando resposta` e `não conseguiu`. Um projeto ativo aceita salas quando tem uma receita e uma imagem aprovadas na prova, qualquer que seja a situação de um preparo mais novo. O projeto que nunca foi preparado não aceita. O administrador acompanha na aba Projetos: a situação, a etapa, o gasto e o que o agente está fazendo, em linguagem simples.

O preparo começa sozinho quando o cadastro termina. **[decisão]** O administrador pode também tocar em "Preparar de novo", por exemplo quando o projeto muda de versão da linguagem. **[proposta]** Enquanto isso e se falhar, a receita e a imagem anteriores continuam em uso, e os clientes continuam abrindo salas.

Os dados fictícios e os usuários de demonstração já cadastrados no projeto são mantidos: o preparo os recebe, a receita nova precisa funcionar com eles, e a prova os aplica. O agente só cria usuários quando não há nenhum. **[proposta]**

O projeto atual já entra como `pronto`, com a receita que tem.

### 5.2 Antes de gastar

Ao salvar, a plataforma confere as chaves: a do GitHub lê o repositório e a branch existe; a da Anthropic é aceita. Chave recusada, ou colada no campo da outra, é avisada ao lado do campo, e nada começa. **[proposta]** O motivo é o teste da fatia 3, em que uma chave trocada só apareceu ao abrir a sala.

### 5.3 Exploração

1. Uma VM limpa, com Ubuntu, as ferramentas do agente e o código no commit atual.
2. O agente lê o projeto e recebe o conhecimento técnico que combina com as tecnologias encontradas.
3. Ele tenta instalar, compilar e subir a aplicação e seus serviços de apoio, como o banco. Pode agir como root, porque precisa instalar programas e a VM é descartada no fim. **[proposta]**
4. Quando algo falha, ele anota o motivo e tenta de outro jeito.

**A documentação é pista, não verdade.** **[decisão]** Vale o que rodou. Se ela estiver errada, isso vira conhecimento do produto.

O resultado é uma **receita**, no formato que já existe (`src/receita.ts`), guardada no banco. As receitas em arquivo continuam aceitas para o projeto atual. O que é igual para toda VM (usuário `sala`, git, Node do agente, navegador, permissões) sai da receita e passa a ser da plataforma, para o agente não ter de acertar isso.

O agente entrega também, quando a aplicação tem login, um usuário de demonstração por perfil, criado por ele com senha fictícia. Eles ficam cifrados no banco e alimentam o "Entrar como". Sem isso, o cliente ficaria parado na tela de entrada, como no teste da fatia 2.

Se a aplicação não tiver recarga automática, a receita a reinicia a cada publicação.

**O que foi simulado.** **[proposta]** Quando o agente troca por dado inventado ou simulação algo que a aplicação deveria ter e ele não pôde conseguir, como um serviço externo ou um arquivo cifrado sem a chave, ele diz o quê e por quê ao entregar a receita. O administrador lê isso junto do projeto; o cliente, não. O motivo é a última prova da fatia: o agente inventou um acervo, e a tela só dizia que o projeto estava pronto.

**Mais de um processo.** **[proposta]** É comum um site ter a tela e a API separadas. A receita passa a aceitar vários processos, com uma porta de entrada, e a publicação acompanha todos. O navegador do cliente só enxerga um endereço, então a tela precisa chegar à API por ele: pelo próprio servidor de desenvolvimento ou por um caminho, como `/api`, que o proxy da plataforma leva à outra porta. Se a aplicação só funcionar com endereços separados, o preparo termina em `não conseguiu`, com esse motivo.

**Ajustes no código para rodar.** **[proposta]** O agente usa primeiro variáveis de ambiente e arquivos que o git ignora. Se for mesmo preciso mudar um arquivo versionado, o ajuste fica guardado com a receita e entra em toda sala como um commit próprio, "Ajuste para rodar na sala", antes das alterações do cliente. O administrador o vê na aba Projetos, a equipe o reconhece na branch, e ele não entra no `alteracoes.patch`. O "desfazer" não passa dele.

### 5.4 Prova

A palavra do agente não basta. **[proposta]** A plataforma, sem agente:

1. constrói uma imagem base nova só com a receita;
2. abre dela uma sala de prova, pelo mesmo caminho de uma sala de cliente;
3. confere que a aplicação responde e que a página inicial não é uma página de erro;
4. confere que os usuários de demonstração entram, se houver;
5. publica uma mudança de teste, confere num navegador que o texto novo apareceu na tela, desfaz e confere que ele sumiu e que a página voltou a mostrar o que mostrava antes. Quem indica o arquivo, o texto e a página é o agente, junto com a receita; quem confere é a plataforma;
6. destrói a sala de prova.

Uma página que falha é lida de novo, por até 5 minutos, e por até 3 depois de publicar ou desfazer: o servidor de desenvolvimento compila cada uma no primeiro acesso, e o disco da máquina pode estar ocupado. Quando o prazo acaba, vale o último problema visto.

Se passar, a imagem e a receita novas substituem as antigas de uma vez: a imagem em uso sai do nome dela, o banco recebe a receita e a versão da imagem nova numa transação só, e a nova entra no nome. Nessa ordem, a imagem que as salas copiam é sempre a da receita do banco e, se a plataforma cair no meio, o banco diz qual das duas vale. Só entra em uso a imagem com a versão que passou na prova, e a que sai precisa ser reconhecida como da plataforma. As salas que vieram da antiga continuam funcionando: no ZFS elas são clones, e o disco de que dependem fica guardado até a última ser encerrada. Se falhar, o motivo volta ao agente, que corrige a receita. São no máximo 3 provas por preparo.

### 5.5 Quando ele não consegue sozinho

- **Falta algo que só a pessoa sabe**, como qual das aplicações do repositório abrir: o agente pergunta, o preparo fica `aguardando resposta`, e o administrador responde na própria tela. A VM é desligada, sem perder o disco nem a conversa, e libera a vaga e a fila; a espera sobrevive a um reinício da plataforma. Depois de 7 dias sem resposta, a VM é apagada e o preparo termina em `não conseguiu`. A tela avisa para nunca informar senha ou chave de produção. O agente substitui serviço externo por simulação sempre que der.
- **Chegou ao limite**: US$ 10 ou 2 horas de trabalho, sem contar a espera por resposta. **[proposta]** O projeto fica `não conseguiu`, com um resumo do que foi tentado e do que falta. O que aprendeu fica guardado, e "Tentar de novo" parte disso. O limite em dólares pode ser mudado no projeto. Os números devem ser revistos depois da primeira medição.
  Revisão de 26/12/2026 **[proposta]**: manter os dois. Os preparos medidos custaram de US$ 0,09 a US$ 1,80; o do segundo projeto real levou 26 minutos, e os outros, menos de 10, mas quase todos eram de um site pequeno, feito para o teste ([medições](../../medicoes/fatia-4.md)).
- **Não é um site que rode em Linux**: o agente diz isso cedo, e o projeto fica `não conseguiu`, com o motivo.
- **A plataforma caiu enquanto o agente trabalhava**: o preparo fica como interrompido e oferece "Tentar de novo". Nenhuma VM fica para trás. Se a queda foi no estudo, depois da troca, ele fica `pronto`, com um aviso: a receita já passou na prova. A resposta que ainda esperava a vez na fila é pedida de novo, para nada voltar a gastar sozinho. **[proposta]**
- **Falta espaço em disco para a prova**: o preparo termina em `não conseguiu` e diz quanto falta. O motivo não volta ao agente, que não teria o que corrigir na receita. **[proposta]**

O gasto do preparo aparece separado do das salas e entra no total do projeto. Roda um preparo por vez, ocupando uma das vagas de sala ativa; os outros esperam na fila.

### 5.6 Estudo do produto

Com a aplicação no ar, o agente estuda o projeto (telas, fluxos, regras e documentos) e grava o conhecimento do produto. Isso acontece depois da prova: se o limite de gasto acabar aqui, o projeto fica pronto do mesmo jeito, com o que já foi anotado. **[proposta]** No projeto atual, o estudo é pedido pelo administrador, com "Estudar o projeto".

## 6. O conhecimento

### 6.1 As duas tabelas **[decisão]**

| Conhecimento do produto | Conhecimento técnico |
|---|---|
| projeto | tecnologias, com versão (por exemplo, .NET 10 e PostgreSQL 17) |
| assunto (tela, fluxo ou parte do projeto) | tipo: como rodar, problema e solução, ou dica |
| texto | assunto |
| origem: preparo ou sala, branch, commit e data | o que funcionou, em passos |
| | o que não funcionou, e o motivo |
| | origem: projeto, preparo ou sala, branch, commit e data |

Os campos além de branch, commit e dos dois tipos são **[proposta]**.

**Regra de escolha:** o que é sobre o produto vai para a primeira; o que é sobre a tecnologia, para a segunda. **[decisão]** Se um aprendizado tem os dois lados, vira uma anotação em cada.

**Receita e "como rodar" são coisas diferentes.** A receita é exata, tem nomes do projeto e só serve a ele. O "como rodar" é a versão geral dela, com o que deu errado pelo caminho, e é o que outros projetos aproveitam. Todo preparo que termina grava um. O projeto atual ganha o seu a partir da receita escrita à mão.

Correção de 26/12/2026 **[proposta]**: isso vale para o preparo que entrega uma receita. O agente é cobrado se a entregar sem a anotação, mas pode não gravá-la, e a plataforma pode recusá-la, por citar o projeto ou por falta de lugar. Nesses casos, o projeto fica pronto, porque a receita passou na prova, e um aviso diz o que faltou. O preparo que desiste, como o de um programa que não é site, não precisa gravar um.

### 6.2 Quem grava

O agente, no preparo e nas salas, na hora em que aprende. **[decisão]** Uma anotação por assunto: ao aprender algo novo sobre o mesmo assunto, ele atualiza a que existe, com o commit novo, em vez de criar outra.

No técnico, cada projeto tem as suas anotações: um projeto lê as dos outros, mas não as altera. Se aprende algo diferente, grava a própria, e quem recebe as duas vê de que versões cada uma veio. O texto corrigido pelo administrador prevalece: uma atualização do agente sobre ele espera aprovação. **[proposta]**

Não entram senhas, chaves, dados de pessoas nem o que o cliente disse. O técnico não leva nome de projeto, de cliente, regra de negócio nem trecho de código. A instrução diz isso ao agente, e a plataforma recusa o que parecer chave e o que citar o nome ou o repositório do projeto. O filtro não pega tudo; por isso a seção 6.4.

**[proposta]** O nome, o repositório e o identificador do projeto são procurados como palavras inteiras, juntas ou separadas, também dentro de um identificador de código (como `MinhaLojaContext`), sem diferenciar maiúsculas nem acentos. Procura-se também o que sobra sem as palavras genéricas de tecnologia do começo e do fim (como `api`, `web` ou `front-end`; a lista está em `src/conhecimento/nomes.ts`), se sobrarem ao menos 3 letras: de "Sistema Pomar", também "Pomar". Os nomes de tecnologias conhecidas (na mesma lista) contam como genéricos: de `vue-app` não se procura "vue", que está em quase toda anotação técnica do projeto, mas `vue-app` e `VueApp` inteiros são recusados. Quando um deles é feito só de genéricas, ou tem menos de 3 caracteres, ele só é recusado nas formas que identificam o projeto: `dono/repositório`, os endereços do dono no GitHub e os nomes de instância e de imagem. O motivo: um repositório chamado `api` faria a plataforma recusar quase todo o conhecimento técnico dele.

### 6.3 Quem recebe

- **Sala:** todo o conhecimento do produto daquele projeto e o técnico das tecnologias dele. Se o commit mudou, o agente recebe também a lista de arquivos alterados desde cada anotação, confere as afetadas e atualiza o que mudou, quando o pedido do cliente passar por elas. Ele não faz o cliente esperar por uma revisão geral.
- **Preparo:** o técnico de tecnologias parecidas, primeiro as mais próximas. Versão diferente também serve, marcada como tal.
  Correção de 26/12/2026 **[proposta]**: no primeiro preparo, a plataforma ainda não sabe as tecnologias do projeto, porque quem as descobre é o agente. Por isso ele recebe só os assuntos das anotações técnicas dos outros projetos e é instruído a procurar, por ferramenta, cada tecnologia que encontrar. A partir do segundo, as já conhecidas vêm como descrito acima.

Chega como informação a conferir, nunca como ordem. Há um limite de tamanho por entrega; o que passar dele aparece só pelo assunto, e o agente pode consultar o texto.

**[proposta]** O limite é de 24.000 caracteres para as que vão inteiras, divididos entre produto e técnico (o que um não usa fica para o outro), e de 12.000 para os assuntos das demais; o que nem assim couber só aparece quando o agente procura. Nas instruções, a anotação de outro commit diz quantos arquivos mudaram desde ela, e a consulta mostra até 50 deles: com a lista inteira em cada uma, caberiam poucas anotações. O técnico de outro projeto chega sem dizer que é de outro.

### 6.4 Aprovação do técnico que vem de sala de cliente **[proposta]**

O que um cliente diz pode influenciar o que o agente anota, e uma anotação técnica chega a outros clientes. Por isso:

- a que nasce num **preparo** vale logo para todos os projetos;
- a que nasce numa **sala** vale logo naquele projeto, e só vai aos outros depois que o administrador tocar em "Usar em outros projetos". Atualizar uma já aprovada, a partir de uma sala, não muda a versão que os outros recebem até nova aprovação.

### 6.5 Na administração

Uma aba nova, **Conhecimento**, com as duas listas e filtro por projeto ou tecnologia. O administrador lê, corrige, apaga e aprova. O cliente não vê o conhecimento.

## 7. A branch da sala

- Nome: `sala/<id da sala>`, a partir do commit em que ela abriu. Nasce na primeira alteração publicada; sala sem alteração não cria branch.
- Depois de cada publicação e de cada "desfazer", a branch passa a ser igual ao código publicado na sala. **[decisão]**
- Ela continua no GitHub depois de a sala encerrar. Quem apaga é a equipe. O arquivo `alteracoes.patch` continua sendo guardado, com ou sem branch.
- **Quem envia é a plataforma.** Ela busca os commits da VM, os trata como conteúdo não confiável (confere o formato, limita o tamanho e não executa nada) e só grava em `sala/<id>`. A chave não entra na VM.
- **Permissão.** Ao salvar o projeto e a cada subida, a plataforma pergunta ao GitHub se a chave pode gravar. A aba Projetos mostra "Envia as alterações para o GitHub" ou "A chave só lê: as alterações ficam na plataforma", com a permissão que falta (Contents: Read and write).
- **Falha no envio** não atrapalha o cliente nem aparece para ele. A plataforma tenta de novo sozinha e na próxima alteração, e uma última vez ao encerrar. A aba Salas mostra o link da branch, ou o motivo de ela estar atrasada.
- **Automações.** Um repositório que roda automações a cada branch as rodará com código feito na sala. A tela avisa isso ao lado da permissão. Mudança nos arquivos de automação do GitHub é recusada por ele quando a chave não tem a permissão Workflows, e recomendamos não dá-la.

## 8. Segurança

- **Só versão de teste.** O cadastro diz, ao lado do campo da branch, que ela deve ser a de teste ou homologação, e o campo deixa de vir preenchido com `main`. A plataforma não tem como saber se uma branch é de produção: a responsabilidade é de quem cadastra. **[decisão]**
- **Segredos que a aplicação exige**, como a senha de um repositório de pacotes ou a chave de teste de um serviço: aceitos só os de teste, num campo próprio do cadastro, com nome e valor. **[decisão]** Ficam cifrados no banco e entram na VM do preparo, na imagem base e nas salas do projeto, onde um cliente insistente poderia descobri-los; a tela diz isso ao lado do campo. O agente conhece o nome deles, e não o valor pela conversa. **[proposta]** A plataforma recusa anotação, receita ou commit de sala que traga o valor de um deles, e os tira dos registros. **[proposta]** Isso vale para valores de 10 caracteres ou mais, e a tela o diz: procurar um menor, como `true` ou `postgres`, recusaria envios e anotações por acaso. Se um segredo guardado não puder ser decifrado, nada é enviado nem anotado até ele ser cadastrado de novo. Um valor trocado ou removido continua sendo barrado, porque uma sala aberta ainda pode tê-lo: a plataforma guarda, cifrados, os 50 últimos de cada projeto. As chaves do GitHub e da Anthropic do projeto continuam fora da VM em qualquer caso.

- A VM do preparo tem o mesmo isolamento de rede da sala. O gasto passa pelo portão da LLM, com conta própria.
  Correção de 26/12/2026 **[proposta]**: as VMs do preparo, da imagem em construção e da prova têm um filtro de endereço a mais, que as salas não têm. O motivo: nelas roda como root o que um agente escreveu, e sem o filtro uma poderia tomar o endereço de uma sala.
  Ainda em 26/12/2026 **[decisão]**: o filtro passa a valer também para as salas. As abertas antes disso ficam sem ele até serem encerradas.
- A receita aprendida só roda dentro de VMs, nunca na workstation. Caminhos, porta e expressões que ela traz são conferidos antes do uso, porque vêm de um agente que leu um repositório.
- Texto do repositório e do conhecimento é informação, não ordem.

## 9. Ordem de construção **[proposta]**

1. **Branch da sala.** Independe do resto e já é útil no projeto atual.
2. **Conhecimento.** As duas tabelas, as ferramentas do agente, a entrega às salas e a aba.
3. **Preparo.** A conferência das chaves, a exploração, a prova e as telas.
4. **Medição** com o segundo projeto e teste do dono do produto.

## 10. O que fica para quem constrói

- Campos finais, nomes de tabelas e de ferramentas, e os limites de tamanho.
- Como a VM do preparo e a sala de prova reaproveitam o gerente de salas e o portão.
- Como comparar tecnologias e versões.
- O texto das instruções do agente no preparo.
- Quantas vezes e com que espera repetir o envio da branch.

## 11. Fora do controle deste desenho

- Nem todo site vai subir sozinho. O preparo pode terminar em `não conseguiu`; o que se garante é um motivo claro e que nada quebrado chegue ao cliente.
- Custo e tempo do preparo eram desconhecidos até a primeira medição, que está em `docs/medicoes/fatia-4.md`. Os do preparo completo de um projeto real ainda são.
