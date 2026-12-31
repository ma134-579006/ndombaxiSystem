/**
 * O SAF-T do Vendus sai sempre do mês inteiro e com os totais de cada documento sem casas decimais, que o esquema (AO)
 * recusa. Aqui: (1) esses três totais passam a ter 2 casas, sem mudar o valor; (2) com `untilDay`, fica o SAF-T PARCIAL
 * («P») até esse dia — para o mês em que a empresa passou para a Faturação Eletrónica (o resto já chega à AGT por FE).
 * Nenhuma linha, número ou assinatura de documento é alterada.
 */
const SECTIONS = [
  { section: 'SalesInvoices', doc: 'Invoice', key: 'InvoiceNo', date: 'InvoiceDate' },
  { section: 'WorkingDocuments', doc: 'WorkDocument', key: 'DocumentNumber', date: 'WorkDate' },
  { section: 'Payments', doc: 'Payment', key: 'PaymentRefNo', date: 'TransactionDate' },
] as const;

const cents = (v: string) => Math.round(Number(v) * 100);
const money = (c: number) => (c / 100).toFixed(2);

export function prepareSaft(xml: string, untilDay?: number): { xml: string; until: string | null } {
  const two = xml.replace(/<(TaxPayable|NetTotal|GrossTotal)>(-?\d+(?:\.\d{1,2})?)<\/\1>/g, (_m, t: string, v: string) => `<${t}>${money(cents(v))}</${t}>`);
  if (!untilDay) return { xml: two, until: null };
  const start = /<StartDate>(\d{4}-\d{2})-\d{2}<\/StartDate>/.exec(two)?.[1];
  const end = /<EndDate>(\d{4}-\d{2}-\d{2})<\/EndDate>/.exec(two)?.[1];
  if (!start || !end) throw new Error('SAF-T sem período no cabeçalho');
  const until = `${start}-${String(untilDay).padStart(2, '0')}`;
  if (until >= end) return { xml: two, until: null };
  if (/<(MovementOfGoods|PurchaseInvoices)>/.test(two)) throw new Error('SAF-T parcial não suportado com movimentos de mercadorias ou compras');
  let out = two;
  for (const s of SECTIONS) {
    out = out.replace(new RegExp(`<${s.section}>[\\s\\S]*?</${s.section}>`), (block) => {
      let n = 0, debit = 0, credit = 0;
      const kept = block.replace(new RegExp(`\\s*<${s.doc}>\\s*<${s.key}>[\\s\\S]*?</${s.doc}>`, 'g'), (d) => {
        const date = new RegExp(`<${s.date}>([^<]+)</${s.date}>`).exec(d)?.[1] ?? '';
        if (!date || date > until) return '';
        n++;
        // Anulados contam no número de documentos, não nos totais.
        if (!/<(InvoiceStatus|WorkStatus|PaymentStatus)>A</.test(d)) {
          for (const m of d.matchAll(/<(Debit|Credit)Amount>([^<]+)</g)) {
            if (m[1] === 'Debit') debit += cents(m[2]); else credit += cents(m[2]);
          }
        }
        return d;
      });
      return kept
        .replace(/<NumberOfEntries>[^<]*</, `<NumberOfEntries>${n}<`)
        .replace(/<TotalDebit>[^<]*</, `<TotalDebit>${money(debit)}<`)
        .replace(/<TotalCredit>[^<]*</, `<TotalCredit>${money(credit)}<`);
    });
  }
  return { xml: out.replace(/<EndDate>[^<]*</, `<EndDate>${until}<`).replace(/<TaxAccountingBasis>[^<]*</, '<TaxAccountingBasis>P<'), until };
}
