# Medições da fatia 5

## O que o GitHub aceita da chave do projeto (26/12/2026)

Medido com a chave *fine-grained* de um projeto real, num repositório privado, com uma issue de teste. A chave tem Contents e Issues em leitura e escrita.

| Pergunta | Resultado |
|---|---|
| Conferir a permissão sem criar nada | `POST /repos/{dono}/{nome}/issues` com `{}`: **422** com a permissão, **403** sem ela, e `x-accepted-github-permissions: issues=write` nos dois casos |
| Repositório privado e issues ligadas | `GET /repos/{dono}/{nome}` traz `private` e `has_issues` |
| Criar a issue | 201 |
| Achar a marca invisível na lista de issues | só depois de **8 s**: logo após criar, a lista ainda não a mostra |
| Anexar imagens | `gh issue edit <n> --attach arquivo#Texto` (gh 2.103.0) funciona com chave *fine-grained*: duas imagens em 3,7 s. O corpo original fica igual, e as imagens entram no fim dele, como `![Antes](https://github.com/user-attachments/assets/<id>)`, lido na issue de teste |
| Quem vê as imagens | sem login, o endereço responde 404 |

### Texto que não pode virar link nem menção

Conferido com `POST /markdown`, que só mostra o resultado. U+200B **depois** do sinal desfaz `@nome`, `#1`, `GH-1`, `dono/nome#1`, `www.` e e-mail. Num endereço do GitHub, isso só basta se vier depois de **cada** `/`, `.`, `:`, `@` e `#`: `dono/nome/issues/1` vira referência mesmo com o começo do endereço desfeito. `&lt;` e `\[` desfazem HTML e imagem. O hash inteiro de um commit que existe no repositório vira link para ele, o que não notifica ninguém nem altera nada.

Uma fórmula (`$x^2$`, `$$x^2$$` ou `` $`y`$ ``) não se desfaz com `\$`, `&#36;` nem `&dollar;`. O que funciona é U+200B **antes** de cada `$`, sem barra.
