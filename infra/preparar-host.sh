#!/usr/bin/env bash
# Prepara a workstation para rodar as salas. Pode ser rodado mais de uma vez.
set -euo pipefail

readonly ARMAZENAMENTO=api
readonly TAMANHO_GIB=150
readonly REDE=apibr0
readonly PREFIXO_DA_REDE=10.77.0.
readonly ENDERECO_DA_REDE="${PREFIXO_DA_REDE}1/24"
readonly ACL=api-salas
readonly PERFIL=api-sala
readonly DESTINOS_PRIVADOS=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,100.64.0.0/10

uso() {
  cat <<'FIM'
Uso: bash infra/preparar-host.sh [--liberar-firewall] [--ajuda]

  --liberar-firewall  acrescenta regras de ufw e DOCKER-USER só para a interface apibr0
  --ajuda             mostra esta mensagem
FIM
}

dizer() { printf '%s\n' "$*"; }

falhar() {
  printf 'Erro: %s\n' "$*" >&2
  exit 1
}

# As consultas são guardadas em variável antes da busca: assim, uma falha do
# comando interrompe o script em vez de passar por "não existe".
na_primeira_coluna() { # <nome> <saída csv>
  cut -d, -f1 <<<"$2" | grep -qxF -- "$1"
}

instalar_pacotes() {
  local lista pacote ausentes=()
  # A lista inteira: assim, um pacote ausente não se confunde com falha da consulta.
  lista="$(dpkg-query -W -f='${Package} ${db:Status-Status}\n')"
  for pacote in incus qemu-system-x86 zfsutils-linux; do
    grep -qxF -- "$pacote installed" <<<"$lista" || ausentes+=("$pacote")
  done
  if (( ${#ausentes[@]} == 0 )); then
    dizer "Pacotes já instalados (incus, qemu, zfs)."
  else
    dizer "Instalando os pacotes ausentes: ${ausentes[*]}..."
    sudo apt-get install -y --no-upgrade "${ausentes[@]}"
  fi
  dizer "Incluindo o usuário $usuario no grupo incus-admin..."
  sudo usermod -aG incus-admin "$usuario"
  sudo incus info >/dev/null || falhar "o Incus não respondeu a 'sudo incus info'."
}

criar_armazenamento() {
  local lista livres
  lista="$(sudo incus storage list --format csv)"
  if [[ -z "$lista" ]]; then
    dizer "Iniciando o Incus com a configuração mínima..."
    sudo incus admin init --minimal
    lista="$(sudo incus storage list --format csv)"
  fi
  if na_primeira_coluna "$ARMAZENAMENTO" "$lista"; then
    dizer "Armazenamento $ARMAZENAMENTO já existe."
    return
  fi
  livres="$(df --output=avail -B1 /var/lib | tail -n 1)"
  if (( livres <= TAMANHO_GIB * 1024 * 1024 * 1024 )); then
    falhar "é preciso ter mais de $TAMANHO_GIB GiB livres em /var/lib; há $((livres / 1024 / 1024 / 1024)) GiB."
  fi
  dizer "Criando o armazenamento $ARMAZENAMENTO ($TAMANHO_GIB GiB)..."
  sudo incus storage create "$ARMAZENAMENTO" zfs "size=${TAMANHO_GIB}GiB"
}

conferir_rede_livre() {
  local enderecos rotas em_uso
  enderecos="$(ip -o -4 addr show)"
  rotas="$(ip -4 route show table main)"
  em_uso="$(
    {
      awk -v p="$PREFIXO_DA_REDE" -v r="$REDE" '$2 != r && index($4, p) == 1 { print $2 }' <<<"$enderecos"
      awk -v p="$PREFIXO_DA_REDE" -v r="$REDE" 'index($1, p) == 1 {
        for (i = 2; i < NF; i++) if ($i == "dev" && $(i + 1) != r) print $(i + 1)
      }' <<<"$rotas"
    } | sort -u | paste -sd ' ' -
  )"
  [[ -z "$em_uso" ]] || falhar "a rede ${PREFIXO_DA_REDE}0/24 já está em uso pela interface $em_uso."
}

criar_rede() {
  local lista
  lista="$(sudo incus network list --format csv)"
  if na_primeira_coluna "$REDE" "$lista"; then
    dizer "Rede $REDE já existe."
    return
  fi
  dizer "Criando a rede $REDE..."
  sudo incus network create "$REDE" "ipv4.address=$ENDERECO_DA_REDE" ipv4.nat=true ipv6.address=none
}

# Lê o YAML de 'incus network acl show' e imprime uma linha por regra:
# sentido|ação|destino|origem
regras_da_acl() {
  awk '
    function fechar() {
      if (acao != "") print sentido "|" acao "|" destino "|" origem
      acao = destino = origem = ""
    }
    /^[a-z_]+:/ { fechar(); sentido = $1; sub(/:$/, "", sentido); next }
    sentido != "egress" && sentido != "ingress" { next }
    /^ *- / { fechar(); sub(/- /, "") }
    $1 == "action:" { acao = $2 }
    $1 == "destination:" { destino = $2 }
    $1 == "source:" { origem = $2 }
    END { fechar() }
  ' <<<"$1" | tr -d "\"'"
}

garantir_regra() { # <sentido> <ação> <destino> <origem>
  local atual regras argumentos
  atual="$(sudo incus network acl show "$ACL")"
  regras="$(regras_da_acl "$atual")"
  if grep -qxF -- "$1|$2|$3|$4" <<<"$regras"; then
    dizer "Regra $1 $2 da ACL já existe."
    return
  fi
  argumentos=("action=$2")
  [[ -z "$3" ]] || argumentos+=("destination=$3")
  [[ -z "$4" ]] || argumentos+=("source=$4")
  dizer "Criando a regra $1 $2 da ACL..."
  sudo incus network acl rule add "$ACL" "$1" "${argumentos[@]}"
}

criar_acl() {
  local lista
  lista="$(sudo incus network acl list --format csv)"
  if na_primeira_coluna "$ACL" "$lista"; then
    dizer "ACL $ACL já existe."
  else
    dizer "Criando a ACL $ACL..."
    sudo incus network acl create "$ACL"
  fi
  garantir_regra egress reject "$DESTINOS_PRIVADOS" ''
  garantir_regra egress allow '' ''
  garantir_regra ingress allow '' "${PREFIXO_DA_REDE}1/32"
  dizer "Aplicando a ACL na rede $REDE..."
  sudo incus network set "$REDE" "security.acls=$ACL"
}

garantir_dispositivo() { # <nome> <tipo> [chave=valor...]
  local lista
  lista="$(sudo incus profile device list "$PERFIL")"
  if grep -qxF -- "$1" <<<"$lista"; then
    dizer "Dispositivo $1 do perfil já existe."
    return
  fi
  dizer "Acrescentando o dispositivo $1 ao perfil..."
  sudo incus profile device add "$PERFIL" "$@"
}

criar_perfil() {
  local lista
  lista="$(sudo incus profile list --format csv)"
  if na_primeira_coluna "$PERFIL" "$lista"; then
    dizer "Perfil $PERFIL já existe."
  else
    dizer "Criando o perfil $PERFIL..."
    sudo incus profile create "$PERFIL"
  fi
  dizer "Ajustando os limites do perfil (4 CPUs, 8 GiB)..."
  sudo incus profile set "$PERFIL" limits.cpu=4 limits.memory=8GiB
  garantir_dispositivo root disk "pool=$ARMAZENAMENTO" path=/ size=20GiB
  garantir_dispositivo eth0 nic "network=$REDE" name=eth0 security.port_isolation=true
}

liberar_ufw() {
  local estado
  if ! command -v ufw >/dev/null; then
    dizer "ufw não instalado; nada a liberar nele."
    return
  fi
  estado="$(sudo env LC_ALL=C ufw status)"
  if ! grep -qxF 'Status: active' <<<"$estado"; then
    dizer "ufw inativo; nada a liberar nele."
    return
  fi
  # O ufw ignora por conta própria uma regra que já existe.
  dizer "Liberando DHCP, DNS e encaminhamento de $REDE no ufw..."
  sudo ufw allow in on "$REDE" to any port 67 proto udp
  sudo ufw allow in on "$REDE" to any port 53
  sudo ufw route allow in on "$REDE"
}

garantir_regra_do_docker() { # <regra do iptables...>
  local situacao
  if sudo iptables -C DOCKER-USER "$@" 2>/dev/null; then
    dizer "Regra já existe em DOCKER-USER: $*"
    return
  else
    situacao=$?
  fi
  # 1 é "regra não existe"; qualquer outro código é falha da consulta.
  (( situacao == 1 )) || falhar "não foi possível consultar a cadeia DOCKER-USER (código $situacao)."
  dizer "Acrescentando em DOCKER-USER: $*"
  sudo iptables -I DOCKER-USER "$@"
}

liberar_docker() {
  local cadeias
  cadeias="$(sudo iptables -S)"
  if ! grep -qxF -- '-N DOCKER-USER' <<<"$cadeias"; then
    dizer "Cadeia DOCKER-USER não existe; nada a liberar nela."
    return
  fi
  garantir_regra_do_docker -i "$REDE" -j ACCEPT
  garantir_regra_do_docker -o "$REDE" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
}

liberar_firewall=nao
for opcao in "$@"; do
  case "$opcao" in
    --liberar-firewall) liberar_firewall=sim ;;
    --ajuda) uso; exit 0 ;;
    *)
      printf 'Opção desconhecida: %s\n' "$opcao" >&2
      uso >&2
      exit 2
      ;;
  esac
done

[[ "$(id -u)" != 0 ]] || falhar "rode com o seu usuário, não como root; o script usa sudo quando precisa."
usuario="$(id -un)"

instalar_pacotes
conferir_rede_livre
criar_armazenamento
criar_rede
criar_acl
criar_perfil
if [[ "$liberar_firewall" == sim ]]; then
  liberar_ufw
  liberar_docker
fi

dizer "Preparo concluído."
grupos="$(id -nG)"
if ! tr ' ' '\n' <<<"$grupos" | grep -qxF incus-admin; then
  dizer "Saia da sessão e entre de novo para usar o incus sem sudo."
fi
if [[ "$liberar_firewall" == nao ]]; then
  dizer "Se a VM ficar sem rede, rode de novo com --liberar-firewall."
fi
