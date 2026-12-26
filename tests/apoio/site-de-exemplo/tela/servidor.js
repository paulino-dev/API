import express from 'express';

const { API_DA_BIBLIOTECA, PORTA = '3000' } = process.env;
if (!API_DA_BIBLIOTECA) throw new Error('Defina API_DA_BIBLIOTECA com o endereço da API.');

const app = express();
app.set('view engine', 'ejs');
app.set('views', new URL('./paginas', import.meta.url).pathname);
app.use(express.urlencoded({ extended: false }));

const daApi = (req, caminho, opcoes = {}) => fetch(API_DA_BIBLIOTECA + caminho, {
  ...opcoes, headers: { cookie: req.headers.cookie ?? '', 'content-type': 'application/json' },
});

app.get('/entrar', (req, res) => res.render('entrar', { erro: undefined }));
app.post('/entrar', async (req, res) => {
  const resposta = await daApi(req, '/sessao', { method: 'POST', body: JSON.stringify(req.body) });
  if (!resposta.ok) return res.status(401).render('entrar', { erro: 'E-mail ou senha incorretos.' });
  res.setHeader('set-cookie', resposta.headers.getSetCookie()).redirect('/');
});
app.get('/', async (req, res) => {
  const resposta = await daApi(req, '/livros');
  if (resposta.status === 401) return res.redirect('/entrar');
  res.render('acervo', { livros: await resposta.json() });
});
app.post('/livros/:id/trocar', async (req, res) => {
  const resposta = await daApi(req, `/livros/${Number(req.params.id)}/trocar`, { method: 'POST' });
  res.redirect(resposta.status === 401 ? '/entrar' : '/');
});

app.listen(Number(PORTA), '0.0.0.0', () => console.log(`Tela na porta ${PORTA}`));
