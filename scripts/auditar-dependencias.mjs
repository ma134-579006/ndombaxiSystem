/**
 * Vulnerabilidades conhecidas nas bibliotecas que vão para PRODUÇÃO.
 *
 * Lê o pnpm-lock.yaml, segue as dependências de execução de cada app (não as de
 * desenvolvimento, que nunca saem do computador de quem programa) e pergunta ao registo
 * do npm. Falha com gravidade alta ou crítica. O `pnpm audit` usa um endereço que o npm
 * desligou e respondia vazio — parecia estar tudo bem.
 *
 * Exceções: scripts/dependencias-aceites.json — cada uma com motivo e data-limite.
 */
import fs from 'node:fs';

const APPS = (process.argv[2] ?? 'apps/api,apps/web,apps/pos,apps/store,apps/desktop,apps/local-server,apps/mobile-shell,apps/store-shell').split(',');
const lines = fs.readFileSync('pnpm-lock.yaml', 'utf8').split(/\r?\n/);
const clean = (s) => s.trim().replace(/^'|'$/g, '');
const importers = {}; const snaps = {};
let sec = '', a = '', b = '', c = '';
for (const l of lines) {
  if (/^\S/.test(l)) { sec = l.replace(':', ''); continue; }
  const ind = l.length - l.trimStart().length; const t = l.trim();
  if (sec === 'importers') {
    if (ind === 2) { a = clean(t.replace(/:$/, '')); importers[a] = {}; } else if (ind === 4) b = t.replace(/:.*$/, '');
    else if (ind === 6) c = clean(t.replace(/:$/, '')); else if (ind === 8 && t.startsWith('version:') && (b === 'dependencies' || b === 'optionalDependencies')) importers[a][c] = clean(t.slice(8));
  } else if (sec === 'snapshots') {
    if (ind === 2) { a = clean(t.replace(/:( \{\})?$/, '')); snaps[a] = {}; } else if (ind === 4) b = t.replace(/:.*$/, '');
    else if (ind === 6 && (b === 'dependencies' || b === 'optionalDependencies')) { const m = /^('?[^:]+'?|'[^']+'): (.+)$/.exec(t); if (m) snaps[a][clean(m[1])] = clean(m[2]); }
  }
}
// O electron é ferramenta de build no package.json, mas É a app do Windows: conta como produção.
const lock = lines.join('\n');
const extra = [...lock.matchAll(/^ {2}(electron)@([\d.]+):$/gm)].map((m) => `${m[1]}@${m[2]}`);
const quem = {}; // nome@versão → apps
const visit = (key, app, seen) => {
  if (seen.has(key)) return; seen.add(key);
  const m = /^(@?[^@]+)@([^(]+)/.exec(key); if (m && !m[2].startsWith('link:')) (quem[`${m[1]}@${m[2]}`] ??= new Set()).add(app);
  for (const [n, v] of Object.entries(snaps[key] ?? {})) visit(/^@?[^@]+@\d/.test(v) && snaps[v] ? v : `${n}@${v}`, app, seen);
};
for (const app of APPS) {
  const seen = new Set(); const todo = [app]; const feitos = new Set();
  while (todo.length) {
    const i = todo.pop(); if (feitos.has(i)) continue; feitos.add(i);
    for (const [n, v] of Object.entries(importers[i] ?? {})) {
      if (v.startsWith('link:')) { const p = new URL(`${v.slice(5)}`, `file:///${i}/`).pathname.slice(1).replace(/\/$/, ''); todo.push(p); } else visit(snaps[v] ? v : `${n}@${v}`, app.replace('apps/', ''), seen);
    }
  }
}
for (const e of extra) (quem[e] ??= new Set()).add('desktop');

const body = {}; // versões vindas de um endereço (ex.: xlsx da SheetJS) trazem a versão no nome do ficheiro
for (const k of Object.keys(quem)) { const m = /^(@?[^@]+)@(.+)$/.exec(k); const v = /^https?:/.test(m[2]) ? /-(\d+\.\d+\.\d+)\.tgz/.exec(m[2])?.[1] : m[2]; if (v) (body[m[1]] ??= []).push(v); }
const total = Object.values(body).flat().length;
if (total < 200) { console.error(`Só ${total} pacotes lidos do pnpm-lock.yaml: o formato mudou e a verificação não é de confiar.`); process.exit(1); }
const res = await fetch('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
if (!res.ok) { console.error(`O registo do npm respondeu ${res.status}.`); process.exit(1); }
const adv = await res.json();
const aceites = JSON.parse(fs.readFileSync('scripts/dependencias-aceites.json', 'utf8'));
const hoje = new Date().toISOString().slice(0, 10);
const cmp = (x, y) => { const p = (s) => s.split('-')[0].split('.').map(Number); const [i, j] = [p(x), p(y)]; for (let k = 0; k < 3; k++) if ((i[k] || 0) !== (j[k] || 0)) return (i[k] || 0) - (j[k] || 0); return 0; };
const dentro = (v, r) => r.split('||').some((g) => g.trim().split(/\s+/).every((t) => { const m = /^(<=|>=|<|>|=)?(.+)$/.exec(t); const d = cmp(v, m[2]); return t === '*' || ({ '<': d < 0, '<=': d <= 0, '>': d > 0, '>=': d >= 0, '=': d === 0 })[m[1] ?? '=']; }));
let falha = 0; const out = [];
const ordem = ['critical', 'high', 'moderate', 'low'];
for (const [nome, lista] of Object.entries(adv)) for (const x of lista) for (const v of body[nome]) {
  if (!dentro(v, x.vulnerable_versions)) continue;
  const id = x.url.split('/').pop(); const apps = [...Object.entries(quem).filter(([k]) => k === `${nome}@${v}` || (k.startsWith(`${nome}@http`) && k.includes(v))).flatMap(([, s]) => [...s])];
  const ac = aceites.find((e) => e.id === id || (e.pacote === nome && e.versao === v)); const grave = x.severity === 'high' || x.severity === 'critical';
  const valida = ac && ac.ate >= hoje; if (grave && !valida) falha++;
  out.push({ s: x.severity, t: `${grave && !valida ? '✗' : valida ? '~' : '·'} ${x.severity.padEnd(8)} ${nome}@${v} (${apps.join(', ')}) ${id} ${x.title.slice(0, 90)}${ac ? ` — aceite até ${ac.ate}: ${ac.motivo}` : ''}` });
}
out.sort((p, q) => ordem.indexOf(p.s) - ordem.indexOf(q.s));
const txt = [`${total} pacotes de produção verificados. ${out.length} avisos, ${falha} graves por resolver.`, ...out.map((o) => o.t)].join('\n');
console.log(txt);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Dependências\n\n\`\`\`\n${txt}\n\`\`\`\n`);
process.exit(falha ? 1 : 0);
