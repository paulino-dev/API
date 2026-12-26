/** Inventadas, e montadas aqui: escritas inteiras, um varredor de segredos as tomaria por de verdade. */
const corpo = (quantos: number, alfabeto = 'aB3dE6gH9kL2mN5pQ8rS1tU4vW7xY0z') => Array.from({ length: quantos }, (_, i) => alfabeto[(i * 7) % alfabeto.length]).join('');

export const CHAVES_INVENTADAS: [qual: string, chave: string][] = [
  ['Anthropic', `sk-${'ant'}-api03-${corpo(40)}`], ['GitHub', `gh${'p'}_${corpo(36)}`], ['GitHub, a mais nova', `github_${'pat'}_11${corpo(20)}_${corpo(59)}`],
  ['AWS', `AK${'IA'}${corpo(16, 'ABCDEFGHJKMNPQRST234567')}`], ['AWS, temporária', `AS${'IA'}${corpo(16, 'ABCDEFGHJKMNPQRST234567')}`],
  ['GitLab', `glp${'at'}-${corpo(20)}`], ['npm', `np${'m'}_${corpo(36)}`], ['Stripe', `sk_${'live'}_${corpo(24)}`], ['Stripe, de teste', `rk_${'test'}_${corpo(24)}`],
  ['webhook da Stripe', `whs${'ec'}_${corpo(32)}`], ['OpenAI', `sk-${'proj'}-${corpo(40)}`], ['OpenAI, a antiga', `sk-${corpo(48)}`],
  ['OpenAI, de serviço', `sk-${'svcacct'}-${corpo(60)}`], ['OpenAI, de administração', `sk-${'admin'}-${corpo(60)}`],
  ['Slack, do aplicativo', `xap${'p'}-1-A0${corpo(9)}-1234567890-${corpo(40)}`], ['Slack, do navegador', `xox${'c'}-1234567890-${corpo(40)}`],
  ['Slack, do cookie', `xox${'d'}-${corpo(20)}%2B${corpo(20)}%3D`], ['Slack', `xox${'b'}-1234567890-${corpo(24)}`], ['Google', `AI${'za'}${corpo(35)}`], ['Google, a do cliente', `GOC${'SPX'}-${corpo(28)}`],
  ['SendGrid', `S${'G'}.${corpo(22)}.${corpo(43)}`], ['JWT', `ey${'J'}${corpo(20)}.ey${'J'}${corpo(20)}.${corpo(20)}`],
];

/** Repetidos, cada um faz um formato recomeçar a procura a cada pedaço, sem nunca achar uma chave. */
export const FEITOS_PARA_DEMORAR = ['eyJaaaaa-', 'sk-svcacct-', 'sk-admin-', 'xoxb-', 'xapp-', 'xoxd-'];

/** O erro de um comando de um repositório hostil: 1 MB que demora a conferir e, no fim, onde o corte o parte, `segredo`. */
export const erroEnorme = (segredo: string) => (
  `${FEITOS_PARA_DEMORAR[0]!.repeat(2 ** 20 / 9)}\n${`${segredo}\n`.repeat(Math.ceil(20_000 / segredo.length))}a causa`);
export const LIMITE_DO_ERRO_ENORME_MS = 5000; // com a máquina ocupada; sem o corte, são minutos

const HEX = '0123456789abcdef';
/** O que aparece em projetos comuns e não é chave. Nenhum nome de projeto, porque a anotação técnica não pode citar um. */
export const TEXTOS_TECNICOS: [de: string, texto: string][] = [
  ['Node', 'O npm lê npm_config_registry, npm_package_version, npm_lifecycle_script e npm_config_user_agent.'],
  ['Node, pacotes', 'Instale @babel/plugin-transform-runtime, eslint-config-airbnb-typescript e sk-circleFadeDelayAnimationComponent.'],
  ['Node, trava', `integrity sha512-${`${HEX}ABCDEFGHIJKLMNOP+/xyzXYZ`.repeat(3).slice(0, 86)}==`],
  ['PHP', 'APP_KEY, DB_CONNECTION e MAIL_MAILER ficam no ambiente; a classe é App\\Http\\Controllers\\Auth\\AuthenticatedSessionController.'],
  ['Python', `Use --hash=sha256:${HEX.repeat(4)} e DJANGO_SETTINGS_MODULE; o teste é sk_test_configuration_loader, com pk_test_identifier.`],
  ['Ruby', 'O Gemfile.lock pede activerecord-postgresql-adapter e RAILS_MASTER_KEY; whsec_secret_name é só o nome da coluna.'],
  ['Java', 'A classe é org.springframework.security.config.annotation.web.builders.HttpSecurity, com SPRING_DATASOURCE_URL.'],
  ['.NET', 'O namespace SG.Utilities.Collections.Generic e ConnectionStrings__DefaultConnection vêm do Microsoft.EntityFrameworkCore.SqlServer.'],
  ['variáveis', 'GITHUB_PAT_TOKEN, github_pat_token, GHP_USER e GHS_LIST_NAME são nomes; ASIAPACIFICSOUTHEAST e ASIAPACIFICO são regiões.'],
  ['Docker', `A imagem é mcr.exemplo.invalid/dotnet/sdk@sha256:${HEX.repeat(4)}.`],
  ['outros nomes', 'O serviço disk-ant-build usa sk-admin-dashboard-sidebar-navigation-component, xapp-exemplo, glpat-exemplo, xoxo-abracos, AIzawaConfiguration e GOCSPX-nome.'],
  ['menção', 'O arquivo começa com BEGIN PRIVATE KEY, e o Git está no commit ' + 'ab12cd34'.repeat(5) + '.'],
];
