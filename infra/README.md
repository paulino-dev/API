# Preparo da workstation

As salas são VMs Incus na workstation Ubuntu. Todos os comandos abaixo partem da raiz do repositório.

## 1. Rodar o preparo

```bash
bash infra/preparar-host.sh
```

Rode com o seu usuário, não como root; o script pede a senha do `sudo`. Ele instala o Incus, o QEMU e o ZFS e cria o armazenamento `api` (150 GiB; exige mais que isso livre em `/var/lib`), a rede `apibr0`, a ACL `api-salas` e o perfil `api-sala`. Pode ser rodado de novo: o que já existe é mantido.

Na primeira vez o script inclui o seu usuário no grupo `incus-admin`. **Saia da sessão e entre de novo** antes de seguir. Depois, confira que o Incus roda VMs:

```bash
incus info | grep -i driver   # a linha cita qemu
```

## 2. Conferir o isolamento

Com duas VMs de teste (num script, acrescente `</dev/null` ao `incus launch`: ele lê a entrada padrão e ficaria esperando):

```bash
incus launch images:ubuntu/24.04 t1 --vm --profile api-sala
incus launch images:ubuntu/24.04 t2 --vm --profile api-sala
until incus exec t1 -- true 2>/dev/null; do sleep 2; done
until incus exec t2 -- true 2>/dev/null; do sleep 2; done
incus list                       # anote os endereços de t1 e t2
incus exec t1 -- sh -c 'apt-get update && apt-get install -y curl'

incus exec t1 -- curl -sS -m 10 -o /dev/null -w '%{http_code}\n' https://api.nuget.org/v3/index.json   # 200
incus exec t1 -- ping -c1 -W2 <IP da workstation na rede local>   # deve falhar
incus exec t1 -- ping -c1 -W2 <IP de t2>                          # deve falhar
ping -c1 -W2 <IP de t1>                                           # no host: deve responder

incus delete t1 t2 --force
```

## Se a VM ficar sem rede

Foi o caso nesta máquina. O `ufw` e o Docker podem bloquear o DHCP, o DNS ou a saída das VMs. Sintomas: `t1` sem endereço em `incus list`, ou o `apt-get` e o `curl` acima falhando. Nesse caso:

```bash
bash infra/preparar-host.sh --liberar-firewall
```

A opção só acrescenta regras da interface `apibr0`: no `ufw`, se estiver ativo, e na cadeia `DOCKER-USER`, se ela existir. Não altera nem remove regras, e não reinicia serviços. Depois, apague as VMs de teste e repita a verificação.

**As regras de `DOCKER-USER` não sobrevivem a um reinício da máquina** (as do `ufw`, sim). Depois de reiniciar, rode de novo o preparo com `--liberar-firewall`.

## 3. Configurar e construir a imagem base

```bash
npm install
cp -n .env.exemplo .env
cp -n config/projeto.exemplo.json config/projeto.json
```

Preencha os dois arquivos; nenhum deles é versionado. Nesta máquina a porta 8080 já é de outro serviço, por isso use `API_PORTA=8480` no `.env`.

```bash
npm run imagem-base
```

## 4. Subir a plataforma e o túnel

```bash
npm run iniciar
```

Em outro terminal, abra o túnel para a mesma porta do `.env`:

```bash
ngrok http --url=https://<domínio> 8480
```

A plataforma fica em `https://<domínio>/_plataforma/`. Na primeira visita, o plano gratuito do ngrok mostra uma página de aviso; toque em "Visit Site".

O túnel deixa a plataforma acessível pela internet, protegida pelo login do `.env`. Feche-o (`Ctrl+C`) quando não estiver usando. A cota gratuita do ngrok conta requisições, e a tela da sala consulta o estado enquanto está visível: feche a aba quando terminar.

## 5. Operar no dia a dia

A sala continua no ar quando a plataforma para (`Ctrl+C`); ao subir de novo, a plataforma a reencontra.

```bash
incus list                                                    # as salas têm nome sala-<projeto>-<id>
incus exec <sala> -- journalctl -u api-app -f                 # log da aplicação
incus exec <sala> -- systemctl restart api-app                # reiniciar a aplicação
incus exec <sala> -- su - sala -c 'cd /srv/projeto && docker compose logs'   # log dos serviços do projeto
incus exec <sala> -- su - sala                                # terminal dentro da sala
incus storage info api                                        # espaço usado
```

**Sala parada em "Subindo a aplicação".** Veja o log da aplicação. Se ela caiu ao iniciar, o `dotnet watch` fica esperando um arquivo mudar e a sala só falha ao fim do prazo da receita (10 minutos). Corrigida a causa, `systemctl restart api-app` retoma; a plataforma reconhece a aplicação assim que ela responde.

**Imagem base.** Refaça com `npm run imagem-base` quando a receita mudar em `preparo`. Mudanças em `servicos`, `variaveis` e `comando` valem para as próximas salas depois de reiniciar a plataforma.

## 6. Apagar

Uma sala: botão "Encerrar sala" na tela ou, com a plataforma parada, `incus delete <sala> --force`.

Tudo o que o projeto criou no Incus, com a plataforma parada. **Não tem volta**: apaga todas as salas e a imagem base.

```bash
incus list                                  # confira: só devem existir sala-* e api-base-*
incus delete <cada instância> --force
incus profile delete api-sala
incus network delete apibr0
incus network acl delete api-salas
incus image list                            # imagens baixadas para o armazenamento api
incus image delete <impressão digital>
incus storage delete api
```

O Incus, o QEMU e o ZFS continuam instalados, e as regras do `ufw` para `apibr0` também; veja-as com `sudo ufw status numbered`.
