import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PANEL_SECTIONS, knowledgeFor } from './system-knowledge';

describe('system-knowledge (mapa do sistema para as IAs)', () => {
  it('cada menu do mapa existe no menu das EMPRESAS (TENANT_NAV) com o mesmo nível mínimo', () => {
    const src = readFileSync(join(__dirname, '../../../web/src/App.tsx'), 'utf8');
    const nav = src.slice(src.indexOf('export const TENANT_NAV'), src.indexOf('const ROLE_LEVEL'));
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const bad: string[] = [];
    for (const s of PANEL_SECTIONS) {
      const last = s.path.split('➜').pop()!.trim();
      for (const name of last.split(' / ').map((x) => x.trim())) {
        if (name === 'Relatórios' || name === 'Contabilidade') continue; // grupos com separadores gerados
        const mins = [...nav.matchAll(new RegExp(`label: '${esc(name)}'[^}\\n]*`, 'g'))].map((m) => Number(m[0].match(/min: (\d)/)?.[1] ?? 3));
        if (!mins.length) bad.push(`${name} (não existe)`);
        else if (!mins.includes(s.min)) bad.push(`${name} (App.tsx min ${mins.join('/')}, mapa ${s.min})`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('filtra pelo papel: o operador de caixa não recebe passos da Contabilidade', () => {
    const k = knowledgeFor('CASHIER');
    expect(k).toMatch(/Contabilidade.*\[SEM ACESSO para Operador de caixa/);
    expect(k).toMatch(/Ensina-lhe só o que o papel dele permite/);
  });

  it('administrador da empresa tem acesso a tudo; visitante recebe o mapa público', () => {
    expect(knowledgeFor('COMPANY_ADMIN')).not.toMatch(/SEM ACESSO para/);
    const v = knowledgeFor(null);
    expect(v).toMatch(/VISITANTE do site/);
    expect(v).toMatch(/Caminho:\*\* Menu ➜ Submenu ➜ Botão/);
  });
});
