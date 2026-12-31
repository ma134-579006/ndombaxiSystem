import { prepareSaft } from './saft-partial';

const inv = (no: string, date: string, value: string, status = 'N') => `
  <Invoice>
    <InvoiceNo>${no}</InvoiceNo>
    <DocumentStatus><InvoiceStatus>${status}</InvoiceStatus></DocumentStatus>
    <InvoiceDate>${date}</InvoiceDate>
    <Line><CreditAmount>${value}</CreditAmount></Line>
    <DocumentTotals><TaxPayable>0</TaxPayable><NetTotal>${value}</NetTotal><GrossTotal>${value}</GrossTotal><Payment><PaymentAmount>${value}</PaymentAmount></Payment></DocumentTotals>
  </Invoice>`;
const xml = `<AuditFile><Header><TaxAccountingBasis>F</TaxAccountingBasis><StartDate>2026-11-01</StartDate><EndDate>2026-11-30</EndDate></Header>
<SourceDocuments><SalesInvoices><NumberOfEntries>3</NumberOfEntries><TotalDebit>0</TotalDebit><TotalCredit>350.5</TotalCredit>${inv('FT A/1', '2026-11-03', '100')}${inv('FT A/2', '2026-11-23', '50', 'A')}${inv('FT A/3', '2026-11-24', '250.5')}
</SalesInvoices></SourceDocuments></AuditFile>`;

describe('SAF-T do Vendus', () => {
  it('escreve os totais com 2 casas sem mexer no mês inteiro', () => {
    const r = prepareSaft(xml);
    expect(r.until).toBeNull();
    expect(r.xml).toContain('<GrossTotal>250.50</GrossTotal>');
    expect(r.xml).toContain('<NumberOfEntries>3</NumberOfEntries>');
  });
  it('parcial: só até ao dia pedido, tipo P, totais refeitos sem os anulados', () => {
    const r = prepareSaft(xml, 23);
    expect(r.until).toBe('2026-11-23');
    expect(r.xml).not.toContain('FT A/3');
    expect(r.xml).toContain('<NumberOfEntries>2</NumberOfEntries>');
    expect(r.xml).toContain('<TotalCredit>100.00</TotalCredit>');
    expect(r.xml).toContain('<EndDate>2026-11-23</EndDate>');
    expect(r.xml).toContain('<TaxAccountingBasis>P</TaxAccountingBasis>');
  });
  it('o último dia do mês é o mês inteiro', () => {
    expect(prepareSaft(xml, 30).until).toBeNull();
  });
});
