/**
 * Junta a API num ÚNICO ficheiro e deixa em `node_modules` só o que não pode
 * ser empacotado — para o instalador Windows instalar depressa.
 *
 * Porquê: o `pnpm deploy` deixava a API com ~15 000 ficheiros pequenos (rxjs,
 * lodash, class-validator, …) mais ~850 em `dist/`. O NSIS cria-os um a um e o
 * antivírus do Windows analisa cada um — a instalação arrastava-se por
 * minutos. Empacotada, a API passa a ser um `dist/main.js` e ~1 700 ficheiros
 * (Prisma com os motores, argon2, pdfkit e as suas dependências).
 *
 * Fica FORA do pacote (e em `node_modules`) apenas:
 *   • Prisma (`@prisma/client`, o cliente gerado `.prisma/client` com o motor
 *     nativo, e a CLI `prisma`, que o supervisor usa para `db push`);
 *   • `argon2` (módulo nativo `.node`);
 *   • `pdfkit` (lê as fontes .afm do disco por caminho relativo).
 * (O Swagger só existe fora de produção — o servidor local corre em produção.)
 * …e as dependências de cada um destes.
 *
 * O código só se executa no build; não muda nada no comportamento da API.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** Pacotes que ficam fora do ficheiro único (e as suas dependências ficam no disco). */
const EXTERNOS_NO_DISCO = ['@prisma/client', 'prisma', 'argon2', 'pdfkit'];

/**
 * Imports OPCIONAIS do Nest que não estão instalados: o próprio Nest carrega-os
 * dentro de try/catch e segue sem eles. Ficam como `require` normal (falha
 * silenciosa, igual a hoje) em vez de partirem o empacotamento.
 */
const OPCIONAIS_AUSENTES = [
  '@nestjs/microservices',
  '@nestjs/microservices/microservices-module',
  'class-transformer/storage',
  // O `pg` (backup completo da base) só carrega o cliente nativo se lhe pedirem `pg.native`.
  'pg-native',
];

function contarFicheiros(dir) {
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else n += 1;
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return n;
}

/** Pasta real de um pacote, resolvido a partir de `deDir` (segue os atalhos do pnpm). */
function pastaDoPacote(nome, deDir) {
  try {
    return fs.realpathSync(path.dirname(require.resolve(`${nome}/package.json`, { paths: [deDir] })));
  } catch {
    // Pacotes sem `package.json` exportado: procura a pasta à mão pela cadeia de node_modules.
    let d = deDir;
    for (;;) {
      const cand = path.join(d, 'node_modules', nome);
      if (fs.existsSync(path.join(cand, 'package.json'))) return fs.realpathSync(cand);
      const pai = path.dirname(d);
      if (pai === d) return null;
      d = pai;
    }
  }
}

/**
 * node_modules SEM ATALHOS, só com os pacotes externos e as suas dependências.
 *
 * O pnpm liga cada pacote às suas dependências por atalhos dentro de `.pnpm`. O zip do instalador
 * troca os atalhos por cópias soltas e o pacote deixa de as encontrar: no posto, o `argon2` morria
 * com «Cannot find module '@phc/format'» e o servidor local nem arrancava. Aqui monta-se uma árvore
 * normal, como a do npm: cada dependência no topo; se o topo já tem outra versão, dentro de quem a pede.
 * Devolve [pasta, dependência, origem] de cada ligação, para as provas do fim.
 */
export function montarNodeModules(apiDir, alvo) {
  const ligacoes = [];
  // cadeia: do topo até ao pacote que pede; cada nível sabe o que já tem no seu node_modules.
  const instalar = (nome, deDir, cadeia, obrigatorio) => {
    const real = pastaDoPacote(nome, deDir);
    if (!real) {
      if (obrigatorio) throw new Error(`Dependência em falta para o servidor local: ${nome}`);
      return; // opcional/de plataforma que não veio — igual ao que o Node faria
    }
    ligacoes.push([cadeia.at(-1).pasta, nome, real]);
    let nivel = 0;
    for (let i = cadeia.length - 1; i >= 0; i--) {
      const ja = cadeia[i].tem.get(nome);
      if (ja === real) return;
      if (ja) { nivel = i + 1; break; }
    }
    if (nivel >= cadeia.length) throw new Error(`Versões incompatíveis de ${nome} no servidor local.`);
    const pasta = path.join(cadeia[nivel].nm, nome);
    cadeia[nivel].tem.set(nome, real);
    fs.cpSync(real, pasta, { recursive: true, dereference: true, filter: (o) => path.relative(real, o).split(path.sep)[0] !== 'node_modules' });
    const pj = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8'));
    const aqui = [...cadeia.slice(0, nivel + 1), { pasta, nm: path.join(pasta, 'node_modules'), tem: new Map() }];
    for (const d of Object.keys(pj.dependencies ?? {})) instalar(d, real, aqui, !(d in (pj.optionalDependencies ?? {})));
    for (const d of Object.keys(pj.optionalDependencies ?? {})) instalar(d, real, aqui, false);
    // Pares (peers): ficam se o pnpm os instalou; se não, não são precisos aqui.
    for (const d of Object.keys(pj.peerDependencies ?? {})) instalar(d, real, aqui, false);
  };
  const topo = [{ pasta: path.dirname(alvo), nm: alvo, tem: new Map() }];
  for (const n of EXTERNOS_NO_DISCO) instalar(n, apiDir, topo, true);
  // PROVA: cada pacote encontra, na árvore nova, a mesma versão de cada dependência.
  const versao = (d) => JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).version;
  for (const [pasta, nome, real] of ligacoes) {
    let d = pasta; let achado = null;
    for (;;) {
      const cand = path.join(d, 'node_modules', nome);
      if (fs.existsSync(path.join(cand, 'package.json'))) { achado = cand; break; }
      if (d === path.dirname(alvo)) break;
      d = path.dirname(d);
    }
    if (!achado || versao(achado) !== versao(real)) throw new Error(`${path.basename(pasta)} não encontra ${nome}@${versao(real)} no servidor local.`);
  }
  return ligacoes.length;
}

export async function empacotarApi(apiDir, log = (m) => process.stdout.write(`  ${m}\n`)) {
  const antes = contarFicheiros(apiDir);
  const entrada = path.join(apiDir, 'dist', 'main.js');
  if (!fs.existsSync(entrada)) throw new Error('Falta dist/main.js para empacotar.');

  // Primeiro o que tem de ficar no disco: se faltar algo, falha ANTES de mexer em dist/.
  const nm = path.join(apiDir, 'node_modules');
  const gerado = path.join(nm, '.prisma');
  if (!fs.existsSync(path.join(gerado, 'client', 'index.js'))) throw new Error('Falta o cliente Prisma gerado (.prisma/client).');
  const novo = path.join(apiDir, 'nm-novo', 'node_modules');
  fs.rmSync(path.dirname(novo), { recursive: true, force: true });
  montarNodeModules(apiDir, novo);
  fs.cpSync(gerado, path.join(novo, '.prisma'), { recursive: true, dereference: true });

  // 1. Um só ficheiro com a API e as dependências puras-JS.
  const { build } = await import('esbuild');
  const saidaTmp = path.join(apiDir, 'dist-bundle', 'main.js');
  fs.rmSync(path.dirname(saidaTmp), { recursive: true, force: true });
  await build({
    entryPoints: [entrada],
    outfile: saidaTmp,
    bundle: true,
    platform: 'node',
    target: 'node20',
    // O Nest usa os nomes das classes (injeção de dependências, logs) — não
    // podem ser trocados pela minificação nem pelo renomear do esbuild.
    keepNames: true,
    minify: false,
    external: [...EXTERNOS_NO_DISCO, '.prisma/client', ...OPCIONAIS_AUSENTES],
    logLevel: 'warning',
  });
  fs.rmSync(path.join(apiDir, 'dist'), { recursive: true, force: true });
  fs.renameSync(path.dirname(saidaTmp), path.join(apiDir, 'dist'));

  // 2. Troca o node_modules do pnpm pela árvore montada acima (sem atalhos nem repetições).
  fs.rmSync(nm, { recursive: true, force: true });
  fs.renameSync(novo, nm);
  fs.rmSync(path.dirname(novo), { recursive: true, force: true });
  // Tipos, mapas de código e documentação: nunca se carregam a correr.
  const semUso = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) semUso(p);
      else if (/\.(d\.[cm]?ts|map|md|markdown)$/i.test(e.name)) fs.rmSync(p, { force: true });
    }
  };
  semUso(nm);

  // 3. Garantias: o que fica fora do pacote tem de se encontrar a partir de dist/.
  const deDist = path.join(apiDir, 'dist');
  for (const n of EXTERNOS_NO_DISCO) {
    if (!pastaDoPacote(n, deDist)) throw new Error(`Depois de empacotar, "${n}" já não se encontra a partir de dist/.`);
  }
  if (!fs.existsSync(path.join(nm, '.prisma', 'client', 'index.js'))) {
    throw new Error('Depois de empacotar, o cliente Prisma gerado (.prisma/client) desapareceu.');
  }

  log(`API empacotada: ${antes} → ${contarFicheiros(apiDir)} ficheiros`);
}

// Execução direta (testes): node scripts/bundle-api.mjs <pasta-da-api>
// Corre só quando chamado diretamente (comparação sem maiúsculas: letra da unidade no Windows).
if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const alvo = process.argv[2];
  if (!alvo) { console.error('Uso: node scripts/bundle-api.mjs <pasta-da-api>'); process.exit(1); }
  await empacotarApi(path.resolve(alvo));
}
