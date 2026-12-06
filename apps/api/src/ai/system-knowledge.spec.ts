import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PANEL_SECTIONS, knowledgeFor, sectionByKey, canSee } from './system-knowledge';
import { TRAINING_SINCE } from './ai-memory.service';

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

  it('cada página que o agente pode ABRIR existe no menu das empresas (key)', () => {
    const src = readFileSync(join(__dirname, '../../../web/src/App.tsx'), 'utf8');
    const nav = src.slice(src.indexOf('export const TENANT_NAV'), src.indexOf('const ROLE_LEVEL'));
    const missing = PANEL_SECTIONS.filter((s) => s.key !== 'reports' && !nav.includes(`key: '${s.key}'`)).map((s) => s.key);
    expect(missing).toEqual([]);
    expect(new Set(PANEL_SECTIONS.map((s) => s.key)).size).toBe(PANEL_SECTIONS.length);
  });

  it('abrir página respeita a permissão: caixa não abre Contabilidade, administrador abre', () => {
    const acc = sectionByKey('accounting')!;
    expect(canSee('CASHIER', acc)).toBe(false);
    expect(canSee('COMPANY_ADMIN', acc)).toBe(true);
    expect(canSee(null, acc)).toBe(false);
    expect(canSee('SHIFT_SUPERVISOR', sectionByKey('overview')!)).toBe(true);
  });

  it('o contexto da memória começa no treino atual', () => {
    expect(TRAINING_SINCE.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
