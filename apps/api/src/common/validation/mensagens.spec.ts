import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getMetadataStorage } from 'class-validator';
import { ValidationPipe, type BadRequestException } from '@nestjs/common';
import { toPortuguese, validationToPortuguese } from './mensagens';
import { CancelInvoiceDto, EmitInvoiceDto } from '../../pos/dto/emit-invoice.dto';

const ENGLISH = /\b(must|should|each value|nested|property|exist|longer|shorter|greater|less than|valid|value|undefined|characters)\b/i;
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
const warnings = async (metatype: new () => unknown, value: unknown): Promise<string[]> => {
  try { await pipe.transform(value, { type: 'body', metatype }); return []; }
  catch (e) { return (((e as BadRequestException).getResponse() as { message: string[] }).message); }
};

describe('avisos de validação em português', () => {
  it('os mais comuns dizem o campo pelo nome que se vê no ecrã', () => {
    expect(validationToPortuguese(['name must be longer than or equal to 1 characters', 'name must be a string'])).toEqual(['Falta preencher «nome».']);
    expect(validationToPortuguese(['unitPrice must not be less than 0'])).toEqual(['«preço» não pode ser menos do que zero.']);
    expect(validationToPortuguese(['lines.0.quantity must not be less than 0.001'])).toEqual(['Artigo 1: «quantidade» tem de ser 0,001 ou mais.']);
    expect(validationToPortuguese(['payments.1.amount must be a number conforming to the specified constraints', 'payments.1.amount must not be less than 0.01'])).toEqual(['Pagamento 2: «valor» tem de ser um número.']);
    expect(validationToPortuguese(['each value in storeIds must be a UUID'])).toEqual(['Escolha uma opção da lista em «lojas».']);
    expect(validationToPortuguese(['type must be one of the following values: CASH_IN, CASH_OUT'])).toEqual(['Escolha uma opção válida em «tipo».']);
  });
  it('os avisos já escritos em português ficam como estão, sem o caminho técnico', () => {
    const nosso = 'NIF inválido: 5 a 32 letras ou dígitos.';
    expect(validationToPortuguese([nosso])).toEqual([nosso]);
    expect(validationToPortuguese(['lines.2.Quantidade inválida.'])).toEqual(['Artigo 3: Quantidade inválida.']);
    expect(toPortuguese('Stock insuficiente para «Arroz».')).toBe('Stock insuficiente para «Arroz».');
  });
  it('os avisos do próprio Nest também', () => {
    for (const m of ['Forbidden resource', 'Unauthorized', 'Validation failed (uuid is expected)', 'Unexpected token } in JSON at position 4', 'Internal server error', 'ThrottlerException: Too Many Requests']) expect(toPortuguese(m)).not.toMatch(/[a-z]+ (?:failed|resource|token|server)|Unauthorized|Many/);
  });
  it('vender sem artigos e anular sem motivo dizem o que falta', async () => {
    expect(validationToPortuguese(await warnings(EmitInvoiceDto, { lines: [] }))).toEqual(['Junte pelo menos um em «artigos».']);
    expect(validationToPortuguese(await warnings(CancelInvoiceDto, {}))).toEqual(['Falta preencher «motivo».']);
  });
  it('nenhum formulário do sistema responde em inglês', async () => {
    const files: string[] = [];
    const walk = (d: string): void => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.dto\.ts$/.test(f.name) && readFileSync(p, 'utf8').includes('class-validator')) files.push(p); } };
    walk(join(__dirname, '../..'));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) require(f);
    const all = (getMetadataStorage() as unknown as { validationMetadatas: Map<new () => unknown, { propertyName: string }[]> }).validationMetadatas, bad = new Set<string>();
    let seen = 0;
    for (const [target, metas] of all) {
      const props = [...new Set(metas.map((m) => m.propertyName).filter(Boolean))];
      for (const v of [undefined, '', 'x', 'x'.repeat(5000), -1.5, 1e12, [], [null], [{}], {}, ['x', 'x'], new Array(3000).fill('x')]) {
        const raw = await warnings(target, { ...Object.fromEntries(props.map((p) => [p, v])), aMais: 1 }); seen += raw.length;
        for (const m of validationToPortuguese(raw)) if (ENGLISH.test(m.replace(/«[^»]*»/g, ''))) bad.add(`${target.name}: ${m}`);
      }
    }
    expect([...bad].slice(0, 20)).toEqual([]);
    expect(seen).toBeGreaterThan(5000);
  }, 60_000);
});
