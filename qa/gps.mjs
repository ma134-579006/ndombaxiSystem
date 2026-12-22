/**
 * QA — GPS DAS ENTREGAS (só localhost): a encomenda só entra com localização, a equipa vê onde está o
 * cliente, o ponto acompanha-o sem saltar para posições piores, e mais ninguém o vê nem o muda.
 * Uso: node qa/gps.mjs  (depois de qa/seed-cinco.mjs)
 */
import fs from 'node:fs';
import { call, ok, db, Report } from './lib.mjs';

const S = JSON.parse(fs.readFileSync(process.env.QA_CINCO ?? 'qa/.cinco.json', 'utf8'));
const R = new Report('gps'); const ST = '/store/loja-welwitschia-qa'; const tag = String(Date.now()).slice(-6);
const tk = (r) => r.tokens?.accessToken ?? r.accessToken; const entrar = async (email) => tk(await ok('POST', '/auth/login', { body: { email, password: S.pass } }));
const [adm, sup, cx, outra] = await Promise.all([entrar(S.E.email), entrar(S.E.users.supervisor.email), entrar(S.E.users.caixa1.email), entrar(S.A.email)]);
const [b1, b2] = await Promise.all([1, 2].map(async (n) => (await ok('POST', `${ST}/auth/quick`, { body: { name: `Cliente GPS ${n}`, phone: `93${tag}${n}`.slice(0, 9) } })).token));
const c = await db(S.E.schema);
const CASA = { lat: -8.8383, lng: 13.2344 }; const p = S.E.products[9] ?? S.E.products[3];
const linhas = [{ productCode: p.code, quantity: 1 }]; const geo = (x = {}) => ({ geoLat: CASA.lat, geoLng: CASA.lng, geoAccuracy: 40, geoConsent: true, ...x });
const comprar = (token, g) => call('POST', `${ST}/checkout`, { token, body: { lines: linhas, ...g } });

const sem = await comprar(b1, {}); R.check('G-1', 'encomenda sem GPS é recusada', sem.status === 400 && /GPS/.test(JSON.stringify(sem.body)), sem.status);
const nao = await comprar(b1, geo({ geoConsent: false })); R.check('G-2', 'sem autorização do cliente é recusada', nao.status === 400, nao.status);
const mal = await comprar(b1, geo({ geoLat: 200 })); R.check('G-3', 'coordenadas impossíveis são recusadas', mal.status === 400, mal.status);
const o = await comprar(b1, geo()); const id = o.body?.id; R.check('G-4', 'com GPS a encomenda entra', o.status < 300 && !!id, `${o.status} ${JSON.stringify(o.body).slice(0, 120)}`);
const onde = async (t = adm) => call('GET', `/ecommerce/orders/${id}/location`, { token: t });
const mover = (corpo, token = b1) => call('POST', `${ST}/orders/${id}/location`, { token, body: corpo });
const perto = (a, b, m = 3) => Math.hypot((a.lat - b.lat) * 111_320, (a.lng - b.lng) * 110_000) <= m;
const l0 = (await onde()).body; R.check('G-5', 'o gerente vê o ponto e a precisão', perto(l0, CASA) && Number(l0.accuracy) === 40 && l0.consent === true, JSON.stringify(l0).slice(0, 160));
R.check('G-5b', 'a equipa tem o telefone da conta do cliente para lhe ligar', /^(\+?244)?93\d{7}$/.test(String(l0.customerPhone ?? '').replace(/\s/g, '')), l0.customerPhone);
const ls = await onde(sup); R.check('G-6', 'o supervisor (que faz a entrega) também', ls.status === 200 && perto(ls.body, CASA), ls.status);
const lc = await onde(cx); R.check('G-7', 'o caixa não vê onde está o cliente', lc.status === 403, lc.status);
const lo = await onde(outra); R.check('G-8', 'outra empresa não vê a encomenda', lo.status === 404 || lo.status === 403, lo.status);

const rua = { lat: CASA.lat + 0.0005, lng: CASA.lng }; // ~55 m
await mover({ ...rua, accuracy: 8, source: 'GPS' }); const l1 = (await onde()).body; R.check('G-9', 'uma leitura melhor acerta o ponto', perto(l1, rua) && Number(l1.accuracy) === 8 && l1.source === 'GPS', JSON.stringify([l1.lat, l1.lng, l1.accuracy]));
await mover({ lat: CASA.lat + 0.02, lng: CASA.lng, accuracy: 1800, source: 'NETWORK' }); const l2 = (await onde()).body; R.check('G-10', 'uma leitura fraca de antena não estraga o ponto bom', perto(l2, rua), JSON.stringify([l2.lat, l2.lng, l2.accuracy]));
const km = { lat: CASA.lat + 0.009, lng: CASA.lng }; await mover({ ...km, accuracy: 10, source: 'GPS' }); const l3 = (await onde()).body; R.check('G-11', 'o cliente andou 1 km: o ponto vai com ele', perto(l3, km), JSON.stringify([l3.lat, l3.lng]));
const porta = { lat: km.lat + 0.0002, lng: km.lng }; await mover({ ...porta, source: 'MANUAL' }); const l4 = (await onde()).body; R.check('G-12', 'o ponto confirmado no mapa fica', perto(l4, porta) && l4.source === 'MANUAL', JSON.stringify([l4.lat, l4.lng, l4.source]));
await mover({ lat: km.lat + 0.3, lng: km.lng, source: 'MANUAL' }); const l5 = (await onde()).body; R.check('G-13', 'um ponto do mapa a 33 km é ignorado', perto(l5, porta), JSON.stringify([l5.lat, l5.lng]));
await mover({ lat: porta.lat, lng: porta.lng, accuracy: 0, source: 'GPS' }); const l6 = (await onde()).body; R.check('G-14', 'precisão «0» nunca prende o ponto', Number(l6.accuracy) >= 3, l6.accuracy);

for (const [n, corpo] of [['latitude 91', { lat: 91, lng: 0 }], ['texto', { lat: 'x', lng: 'y' }], ['sem longitude', { lat: 1 }], ['precisão negativa', { lat: 1, lng: 1, accuracy: -5 }]]) { const r = await mover(corpo); R.check('G-15', `localização inválida (${n}) → 400`, r.status === 400, r.status); }
const alheio = await mover({ lat: 0, lng: 0, accuracy: 3, source: 'GPS' }, b2); const l7 = (await onde()).body;
R.check('G-16', 'outro cliente não muda o ponto', alheio.status === 404 && perto(l7, l6), `${alheio.status} ${JSON.stringify([l7.lat, l7.lng])}`);
const anon = await mover({ lat: 0, lng: 0 }, null); R.check('G-17', 'sem sessão não se envia localização', anon.status === 401 || anon.status === 403, anon.status);
const pub = await call('GET', `${ST}/orders/${id}`); const txt = JSON.stringify(pub.body ?? '');
R.check('G-18', 'a página pública da encomenda não mostra GPS, telefone nem morada', pub.status === 200 && !/geo_|geoLat|"lat"|phone|telefone/i.test(txt) && ![`93${tag}1`, String(porta.lat), String(l6.lat)].some((x) => txt.includes(x)), txt.slice(0, 140));
const mapa = await call('GET', '/ecommerce/orders/located', { token: sup }); R.check('G-19', 'o mapa da equipa mostra a encomenda', mapa.status === 200 && mapa.body.some((x) => x.orderId === id), `${mapa.status} ${mapa.body?.length}`);
const mc = await call('GET', '/ecommerce/orders/located', { token: cx }), mo = await call('GET', '/ecommerce/orders/located', { token: outra });
R.check('G-20', 'o mapa não abre ao caixa nem mostra clientes de outra empresa', mc.status === 403 && mo.status === 200 && !mo.body.some((x) => x.orderId === id), `${mc.status} ${mo.status}`);

await ok('POST', `/ecommerce/orders/${id}/pay`, { token: adm }); const ent = await call('POST', `/ecommerce/orders/${id}/deliver`, { token: sup });
R.check('G-21', 'paga e entregue pelo supervisor', ent.status < 300, ent.status);
await mover({ lat: CASA.lat - 0.05, lng: CASA.lng, accuracy: 4, source: 'GPS' }); const l8 = (await onde()).body; R.check('G-22', 'depois da entrega o cliente deixa de ser seguido', perto(l8, l7), JSON.stringify([l8.lat, l8.lng]));

/* 60 clientes a andar ao mesmo tempo: nenhum ponto se mistura */
const n = 60; const cl = await Promise.all(Array.from({ length: n }, async (_, i) => { const t = (await ok('POST', `${ST}/auth/quick`, { body: { name: `Andante ${i}`, phone: `92${tag}${String(i).padStart(2, '0')}`.slice(0, 9).padEnd(9, '0') } })).token; const r = await comprar(t, geo({ geoLat: CASA.lat + i * 0.001 })); return { t, id: r.body?.id, i, s: r.status }; }));
const vivos = cl.filter((x) => x.id); const t0 = Date.now();
const rs = (await Promise.all(vivos.flatMap((x) => [1, 2, 3].map((k) => call('POST', `${ST}/orders/${x.id}/location`, { token: x.t, body: { lat: CASA.lat + x.i * 0.001 + k * 0.00001, lng: CASA.lng, accuracy: 9 - k, source: 'GPS' } }))))); const ms = Date.now() - t0;
const linhasDb = (await c.query('SELECT id, geo_lat::float AS lat FROM web_orders WHERE id = ANY($1)', [vivos.map((x) => x.id)])).rows; const errados = vivos.filter((x) => Math.abs(linhasDb.find((r) => r.id === x.id).lat - (CASA.lat + x.i * 0.001)) > 0.0002);
R.check('G-23', `${vivos.length} clientes a enviar GPS ao mesmo tempo: cada ponto na sua encomenda`, vivos.length >= Math.min(n, 5) && rs.every((r) => r.status < 300) && !errados.length, `${rs.length} envios em ${ms} ms; recusas ${rs.filter((r) => r.status >= 300).length}; compras aceites ${vivos.length}/${n}`);

await c.end(); process.exit(R.summary().failed ? 1 : 0);
