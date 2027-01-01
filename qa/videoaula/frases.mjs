/** Todas as frases que a narração precisa, sem repetidas: { chave: fala }. Uso: node frases.mjs > frases.json */
import crypto from 'node:crypto'; import { roteiro } from './roteiro.mjs'; import { VIDEOS } from './videos.mjs'; import fs from 'node:fs';
/** De que apps: «apps» em origem.json (sem nada: LPS Kwanza e Loja). */
const DE = JSON.parse(fs.readFileSync(new URL('./origem.json', import.meta.url), 'utf8')).apps ?? ['kwanza', 'loja'];
const TUDO = { mac: ['1-site', '2-folha', '3-nome', '4-dock', '5-app'], 18: ['1-site', '4-lista', '5-nome', '6-ecra', '7-app'], novo: ['1-site', '2-menu', '3-folha', '4-lista', '5-nome', '6-ecra', '7-app'] }; const f = {};
for (const v of VIDEOS) for (const app of DE) for (const tem of v.id.startsWith('mac') ? [TUDO.mac] : [TUDO[18], TUDO.novo]) for (const p of roteiro(app, v.id, tem)) f[crypto.createHash('sha1').update(p.fala).digest('hex').slice(0, 12)] = p.fala;
console.log(JSON.stringify(f));
