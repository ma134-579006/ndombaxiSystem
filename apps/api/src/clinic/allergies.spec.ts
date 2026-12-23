import { allergyHits } from './allergies';
const m = (...n: string[]) => n.map((medication) => ({ medication }));

describe('Aviso de alergia ao receitar', () => {
  it('apanha a família, não só o nome: penicilina avisa na amoxicilina', () => {
    expect(allergyHits('Penicilina', m('Amoxicilina 500 mg', 'Paracetamol 1 g'))).toEqual(['Amoxicilina 500 mg']);
    expect(allergyHits('alergia à penicilina e sulfas', m('Co-trimoxazol', 'Ampicilina', 'Vitamina C'))).toEqual(['Co-trimoxazol', 'Ampicilina']);
    expect(allergyHits('AINEs', m('Ibuprofeno 400', 'Diclofenac'))).toEqual(['Ibuprofeno 400', 'Diclofenac']);
  });
  it('vê o princípio ativo do produto, mesmo que a marca não o diga', () => {
    expect(allergyHits('ibuprofeno', [{ medication: 'Brufen 600' }])).toEqual(['Brufen 600']);
    expect(allergyHits('Metformina', [{ medication: 'Glucophage', more: 'Glucophage metformina' }])).toEqual(['Glucophage']);
  });
  it('sem alergias (ou «nenhuma») não incomoda', () => {
    for (const a of [null, '', 'Nenhuma', 'não', 'sem alergias conhecidas', 'nega alergias', '-']) expect(allergyHits(a, m('Amoxicilina', 'Aspirina'))).toEqual([]);
    expect(allergyHits('marisco, pó', m('Amoxicilina', 'Paracetamol'))).toEqual([]);
  });
});
