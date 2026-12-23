/**
 * ESTILOS PARA iPHONES E COMPUTADORES ANTIGOS, gerados a partir dos nossos CSS (que ficam intactos):
 *
 *  1. `clamp(a, b, c)` (Safari 13.1+) passa a `max(a, min(b, c))`, que é a mesma conta e o iOS 11 já entende.
 *  2. `env(safe-area-inset-…)` (iOS 11.2+): antes vai a mesma medida sem a margem segura.
 *  3. O espaço `gap` entre peças em `display:flex` (Safari 14.1+, iOS 14.5) sai também em margens, num ficheiro à
 *     parte, `antigo.css`. Só o descarrega quem precisa: packages/tokens/navegadores-antigos.ts (estilosAntigos).
 */
interface No { type: string; parent?: No }
interface Decl extends No { prop: string; value: string; cloneBefore(o: { value: string }): Decl }
interface Regra extends No { selector: string; walkDecls(cb: (d: Decl) => void): void }
interface AtRegra extends No { name: string; params: string }
interface Raiz { source?: { input?: { file?: string } }; walkDecls(cb: (d: Decl) => void): void; walkRules(cb: (r: Regra) => void): void }

/** Separa por vírgulas de fora de parênteses. */
function partes(t: string, sep = ','): string[] {
  const r: string[] = []; let n = 0, i = 0;
  for (let k = 0; k < t.length; k++) { const c = t[k]; if (c === '(' || c === '[') n++; else if (c === ')' || c === ']') n--; else if (c === sep && n === 0) { r.push(t.slice(i, k).trim()); i = k + 1; } }
  r.push(t.slice(i).trim()); return r;
}
export function semClamp(v: string): string {
  for (let i = v.indexOf('clamp('); i >= 0; i = v.indexOf('clamp(', i + 1)) {
    let n = 0, f = i + 5; for (; f < v.length; f++) { if (v[f] === '(') n++; else if (v[f] === ')' && --n === 0) break; }
    const p = partes(v.slice(i + 6, f)); if (p.length !== 3) continue;
    v = `${v.slice(0, i)}max(${p[0]}, min(${p[1]}, ${p[2]}))${v.slice(f + 1)}`;
  }
  return v;
}

interface Estado { flex: boolean; col: boolean; inv: boolean; wrap: boolean; rg: string; cg: string }
const VAZIO: Estado = { flex: false, col: false, inv: false, wrap: false, rg: '', cg: '' };
const INTERESSA = /^(display|gap|row-gap|column-gap|grid-gap|flex-direction|flex-flow|flex-wrap)$/;

function aplicar(e: Estado, ds: Decl[]): Estado {
  const r = { ...e };
  for (const { prop, value } of ds) {
    const v = value.replace(/\s*!important/, '').trim();
    if (prop === 'display') r.flex = /^(inline-)?flex$/.test(v);
    else if (prop === 'gap' || prop === 'grid-gap') { const [a, b] = partes(v, ' ').filter(Boolean); r.rg = a; r.cg = b ?? a; }
    else if (prop === 'row-gap') r.rg = v; else if (prop === 'column-gap') r.cg = v;
    else { if (/column|row/.test(v)) { r.col = /column/.test(v); r.inv = /reverse/.test(v); } if (/wrap/.test(v)) r.wrap = !/nowrap/.test(v); }
  }
  return r;
}
/** `numero`: a peça tem um ::before à vista (ex.: o número de cada passo), que conta como a primeira peça. */
function margens(s: string, e: Estado, antes: Estado, numero: boolean): string {
  const tinha = antes.flex && (antes.rg || antes.cg);
  if (!e.flex || (!e.rg && !e.cg)) return tinha ? `${s}>*{margin:0}` : '';
  const zero = (x: string) => (/^0[a-z%]*$/.test(x) || !x ? '0' : x);
  // Ícone ou quadradinho seguido de texto solto (o CSS não escolhe texto): a margem vai no próprio ícone.
  const icone = e.col || numero ? '' : ['svg', 'img', 'input', 'i'].map((x) => `${s}>${x}:only-child`).join(',') + `{margin:0 ${zero(e.cg)} 0 0}`;
  if (e.wrap && !e.col) return `${s}>*{margin:0 ${zero(e.cg)} ${zero(e.rg)} 0}`;
  const m = e.col ? (e.inv ? `0 0 ${zero(e.rg)} 0` : `${zero(e.rg)} 0 0 0`) : (e.inv ? `0 ${zero(e.cg)} 0 0` : `0 0 0 ${zero(e.cg)}`);
  return `${tinha && antes.wrap ? `${s}>*{margin:0}` : ''}${s}>*${numero ? '' : '+*'}{margin:${m}}${icone}`;
}

export function navegadoresAntigos() {
  const ficheiros = new Map<string, string>(); const base = new Map<string, Estado>();
  const postcss = {
    postcssPlugin: 'ndombaxi-navegadores-antigos',
    OnceExit(root: Raiz) {
      const margemSegura: Decl[] = [];
      root.walkDecls((d) => { if (d.value.includes('clamp(')) d.value = semClamp(d.value); if (d.value.includes('env(safe-area')) margemSegura.push(d); });
      for (const d of margemSegura) d.cloneBefore({ value: d.value.replace(/env\(safe-area-inset-\w+(?:\s*,\s*([^()]*))?\)/g, (_, x?: string) => x?.trim() || '0px') });
      let css = ''; const numeros = new Set<string>();
      root.walkRules((r) => { let fora = false, tem = false; r.walkDecls((d) => { if (d.prop === 'position' && /absolute|fixed/.test(d.value)) fora = true; if (d.prop === 'content') tem = true; }); if (tem && !fora) for (const s of partes(r.selector)) if (/::?before$/.test(s)) numeros.add(s.replace(/::?before$/, '')); });
      root.walkRules((r) => {
        const em: string[] = []; for (let p = r.parent as AtRegra | undefined; p; p = p.parent as AtRegra | undefined) if (p.type === 'atrule') em.unshift(`@${p.name} ${p.params}`);
        if (em.some((x) => /keyframes|font-face/.test(x))) return;
        const ds: Decl[] = []; r.walkDecls((d) => { if (d.parent === r && INTERESSA.test(d.prop)) ds.push(d); });
        if (!ds.length) return;
        for (const s of partes(r.selector)) {
          if (/::|:(before|after|has|where|is)\b/.test(s)) continue;
          const antes = base.get(s) ?? VAZIO; const e = aplicar(antes, ds); if (!em.length) base.set(s, e);
          const m = margens(s, e, antes, numeros.has(s)); if (m) css += em.reduceRight((c, a) => `${a}{${c}}`, m) + '\n';
        }
      });
      if (css) ficheiros.set(root.source?.input?.file ?? String(ficheiros.size), css);
    },
  };
  const vite = {
    name: 'ndombaxi-navegadores-antigos',
    apply: 'build' as const,
    generateBundle(this: { emitFile(f: { type: 'asset'; fileName: string; source: string }): void }) {
      this.emitFile({ type: 'asset', fileName: 'antigo.css', source: `/* Só para navegadores sem espaço entre peças (iOS < 14.5). Gerado: scripts/vite-navegadores-antigos.ts */\n${[...ficheiros.values()].join('')}` });
    },
  };
  return { postcss, vite };
}
