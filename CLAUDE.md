# Área de Prototipação Interativa (API)

Uma plataforma em que o cliente abre uma **sala**: a aplicação dele rodando numa VM, ao lado de um chat com um agente que altera a aplicação a pedido. O que fica definido na sala vira issue no repositório do projeto, para a equipe analisar.

## Onde está cada coisa

- Desenho aprovado: `docs/superpowers/specs/2026-12-24-area-de-prototipacao-interativa-design.md`
- Plano da fatia 1, já executado: `docs/superpowers/plans/2026-12-24-fatia-1-sala-sem-agente.md`
- Plano da fatia 2, já executado: `docs/superpowers/plans/2026-12-24-fatia-2-chat-e-agente.md`
- Plano da fatia 3, já executado: `docs/superpowers/plans/2026-12-25-fatia-3-plataforma.md`
- Desenho da fatia 4: `docs/superpowers/specs/2026-12-25-fatia-4-conhecimento-e-preparo-design.md`
- Plano da fatia 4, já executado, menos o teste do dono do produto: `docs/superpowers/plans/2026-12-25-fatia-4-conhecimento-e-preparo.md`
- Medições de cada fatia: `docs/medicoes/`
- Operação: `infra/README.md`
- Melhorias futuras: issues deste repositório, com o label `enhancement`

## Estado

O MVP serve para validar que a solução é viável e é entregue em fatias. As fatias 1 (sala sem agente), 2 (chat e agente), 3 (plataforma) e 4 (conhecimento, preparo do projeto e branch da sala) estão implementadas e medidas. O dono do produto testou e aprovou as três primeiras: a fatia 1 em 24/12/2026, e as fatias 2 e 3 em 25/12/2026. Em 25/12/2026 ele decidiu que a solução é viável, o que libera as fatias 3 a 6. **O teste da fatia 4 pelo dono do produto está pendente** e é o critério de pronto dela: cadastrar um segundo projeto, um site de outra tecnologia, esperar ele ficar pronto, abrir uma sala como cliente e ver uma mudança na tela e na branch da sala no GitHub. O que foi provado, e o que não foi, está em `docs/medicoes/fatia-4.md`.

## Regras deste repositório

- **O repositório é público.** Nunca versionar `.env`, `config/projeto.json`, tokens, senhas, nem código ou dados do projeto privado usado nos testes. Conferir `git status` antes de cada commit.
- Conversa, documentos, textos de tela e mensagens de commit em português, com acentuação correta. Nomes de arquivos, funções e tipos também em português.
- Commits no padrão `tipo(área): descrição`.
- Cada item do desenho está marcado como decisão do dono do produto ou como proposta. Mudar uma decisão exige perguntar a ele; uma proposta pode ser revista, registrando o motivo no desenho.

## Onde roda

Tudo é executado na workstation Ubuntu do dono do produto, que é também onde as salas rodam (VMs Incus). No plano, os passos marcados com **[workstation]** dependem do Incus. A máquina é usada para outros trabalhos: não parar, reiniciar nem reconfigurar nada que não tenha sido criado por este projeto.

## Antes de executar o plano

Seguir a seção "Antes de começar" do plano e perguntar ao dono do produto a forma de execução. A recomendada é a nativa (uma sessão implementa todas as tarefas e um revisor confere no fim).
