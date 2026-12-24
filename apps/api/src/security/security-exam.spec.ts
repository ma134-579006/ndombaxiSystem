import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEWED, librariesItem } from './security-exam.service';

const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : /\.ts$/.test(e.name) && !/\.spec\.ts$/.test(e.name) ? [join(d, e.name)] : []));
const users = (re: RegExp) => files(join(__dirname, '..')).filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => f.replace(/\\/g, '/').split('/src/')[1]);
const [XLSX_A, XLSX_B, ZOD, NEST] = Object.keys(REVIEWED);

describe('Exame de segurança: bibliotecas', () => {
  it('sem falhas conhecidas, está tudo bem', () => { const r = librariesItem(30, []); expect(r.state).toBe('ok'); expect(r.detail).toContain('30 bibliotecas'); });
  it('o que já está corrigido na versão instalada não pede ação, mas fica à vista', () => {
    const r = librariesItem(30, [{ name: 'xlsx', version: '0.20.3', ids: [XLSX_A, XLSX_B] }]); expect(r.state).toBe('ok'); expect(r.fix).toBeUndefined(); expect(r.detail).toContain('xlsx 0.20.3 (já corrigida');
  });
  it('a mesma falha numa versão antiga continua a avisar', () => { const r = librariesItem(30, [{ name: 'xlsx', version: '0.18.5', ids: [XLSX_A] }]); expect(r.state).toBe('aviso'); expect(r.detail).toContain(XLSX_A); });
  it('versão de ensaio ou que não se lê conta como não corrigida', () => { for (const version of ['0.20.3-beta.1', '0.20', '']) expect(librariesItem(30, [{ name: 'xlsx', version, ids: [XLSX_B] }]).state).toBe('aviso'); });
  it('o que foi visto numa biblioteca não cala outra', () => { expect(librariesItem(30, [{ name: 'outra', version: '9.9.9', ids: [XLSX_A, ZOD, NEST] }]).state).toBe('aviso'); });
  it('uma falha nova avisa, mesmo ao lado de uma já vista', () => {
    const r = librariesItem(30, [{ name: 'zod', version: '3.25.76', ids: [ZOD, 'GHSA-nova'] }]); expect(r.state).toBe('aviso'); expect(r.detail).toContain('GHSA-nova'); expect(r.detail).not.toContain(ZOD); expect(r.fix).toBeTruthy();
  });
  // As razões têm de continuar verdadeiras: se alguém passar a usar isto, este teste falha e a falha volta a contar.
  it('o zod só lê as definições do servidor', () => { expect(ZOD).toBe('GHSA-mrhx-c7xc-m3w5'); expect(users(/from 'zod'/)).toEqual(['config/env.validation.ts']); });
  it('não usamos o envio contínuo do Nest', () => { expect(NEST).toBe('GHSA-36xv-jgw5-4q75'); expect(users(/@Sse\(/)).toEqual([]); });
});
