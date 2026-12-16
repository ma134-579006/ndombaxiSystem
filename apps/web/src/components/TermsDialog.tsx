import React, { useEffect, useRef, useState } from 'react';
import './termsDialog.css';

/** Versão em vigor do termo da empresa (a API recusa o registo com outra versão — onboarding/register-simple). */
export const COMPANY_TERMS_VERSION = '2026-12-16';

/** «Li e aceito o termo…»: só se marca depois de abrir o termo; até lá, tocar na caixa abre-o. */
export function useTerms() {
  const [t, setT] = useState({ open: false, seen: false, ok: false });
  return {
    ...t,
    show: () => setT((x) => ({ ...x, open: true })),
    close: () => setT((x) => ({ ...x, open: false, seen: true })),
    toggle: (v: boolean) => setT((x) => (x.seen ? { ...x, ok: v } : { ...x, open: true })),
  };
}

/**
 * Termo de utilização e de tratamento de dados da EMPRESA que cria conta no LPS Vendas.
 * Enquadramento: CRA (art.os 32.º e 69.º), Lei n.º 22/11 (Protecção de Dados Pessoais), Lei n.º 23/11,
 * Lei n.º 7/17 e legislação fiscal angolana. Inclui o dever de sigilo sobre os dados e documentos
 * dos associados LPS Kwanza que a empresa pode ver.
 */
export function TermsDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) { if (d.showModal) d.showModal(); else d.setAttribute('open', ''); d.querySelector('.td-body')?.scrollTo({ top: 0 }); }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="td-dlg" aria-labelledby="td-h" onClose={onClose} onCancel={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="td-box">
        <header className="td-head">
          <h2 id="td-h">Termo de utilização e tratamento de dados</h2>
          <button type="button" className="td-x" onClick={onClose} aria-label="Fechar">×</button>
        </header>
        <div className="td-body" tabIndex={0}>
          <p className="td-meta">LPS Vendas · empresas · versão {COMPANY_TERMS_VERSION}</p>

          <h3>1. Partes</h3>
          <p>A plataforma LPS Vendas (Ndombaxi System), doravante «a Plataforma», presta à empresa que cria a conta, doravante «a Empresa», um serviço de gestão comercial, faturação, caixa, loja online e marketplace LPS Kwanza.</p>

          <h3>2. Leis aplicáveis</h3>
          <ul>
            <li>Constituição da República de Angola — artigo 32.º (reserva da intimidade da vida privada) e artigo 69.º (habeas data).</li>
            <li>Lei n.º 22/11, de 17 de Junho — Lei da Protecção de Dados Pessoais.</li>
            <li>Lei n.º 23/11, de 20 de Junho — Lei das Comunicações Electrónicas e dos Serviços da Sociedade da Informação.</li>
            <li>Lei n.º 7/17, de 16 de Fevereiro — Lei de Protecção das Redes e Sistemas Informáticos.</li>
            <li>Legislação fiscal angolana, incluindo as regras de faturação e de comunicação de faturas à Administração Geral Tributária (AGT).</li>
          </ul>
          <p>A entidade que fiscaliza o cumprimento das regras de protecção de dados é a Agência de Protecção de Dados (APD).</p>

          <h3>3. Dados da Empresa e dos seus utilizadores</h3>
          <ul>
            <li>Email, telemóvel e palavra-passe (guardada cifrada; ninguém a consegue ver), ou os dados da conta Google ou Facebook, se os usar para entrar.</li>
            <li>NIF, confirmado junto da AGT, nome, morada, actividade, logótipo e dados bancários da Empresa.</li>
            <li>Utilizadores e funcionários que a Empresa criar, com as respectivas permissões.</li>
            <li>Plano, pagamentos da subscrição, dados técnicos (endereço IP, aparelho, navegador) e o registo das acções feitas na conta.</li>
          </ul>

          <h3>4. Para que são usados</h3>
          <ol type="A">
            <li>Criar, manter e proteger a conta e prestar o serviço contratado.</li>
            <li>Emitir documentos fiscais e comunicá-los à AGT, nos termos da lei.</li>
            <li>Cobrar a subscrição e emitir as respectivas faturas.</li>
            <li>Enviar avisos de serviço por email, SMS ou WhatsApp (códigos de acesso, pagamentos, alertas).</li>
            <li>Dar apoio técnico, corrigir erros e melhorar o serviço.</li>
            <li>Garantir a segurança, prevenir fraudes e manter o registo de auditoria.</li>
            <li>Enviar novidades e campanhas, só se a Empresa o aceitar na caixa própria.</li>
            <li>Mostrar os produtos da Empresa no LPS Kwanza e nas lojas online, ordenados também pela proximidade e pelo interesse dos clientes.</li>
          </ol>

          <h3>5. Dados que a Empresa trata através da Plataforma</h3>
          <p>Os dados dos clientes, funcionários, fornecedores e associados que a Empresa regista ou recebe são da responsabilidade da Empresa. A Plataforma trata-os apenas por conta da Empresa e para prestar o serviço. A Empresa compromete-se a:</p>
          <ul>
            <li>Ter fundamento legal para recolher esses dados e informar os titulares, nos termos da Lei n.º 22/11.</li>
            <li>Usá-los apenas para a sua actividade comercial e para as obrigações legais e fiscais.</li>
            <li>Dar acesso só aos utilizadores que deles precisam, com as permissões adequadas.</li>
            <li>Atender os pedidos de acesso, correcção e eliminação dos titulares.</li>
          </ul>

          <h3>6. Associados LPS Kwanza: dever de sigilo</h3>
          <p>Quando um associado LPS Kwanza se associa à Empresa, ou é criado por ela, a Empresa pode ver o nome, telemóvel, email, NIF e o estado da verificação, fotografia, província, município, morada, apresentação, interesses, as vendas e comissões nos produtos da Empresa <b>e a imagem do documento de identidade</b> do associado. A Empresa obriga-se a:</p>
          <ul>
            <li>Usar estes dados apenas para confirmar a identidade do associado e gerir a associação, as vendas e as comissões.</li>
            <li>Não copiar, guardar fora da Plataforma, imprimir, partilhar, divulgar, vender nem usar o documento ou os dados do associado para qualquer outro fim.</li>
            <li>Manter sigilo sobre estes dados mesmo depois de terminar a associação.</li>
            <li>Comunicar de imediato à Plataforma qualquer acesso indevido ou fuga de dados.</li>
          </ul>
          <p>A violação deste dever pode levar à suspensão ou ao cancelamento da conta da Empresa, sem prejuízo da responsabilidade civil, contra-ordenacional e criminal prevista na Lei n.º 22/11 e na lei penal angolana.</p>

          <h3>7. Quem pode ver os dados da Empresa</h3>
          <ul>
            <li><b>Utilizadores da Empresa:</b> conforme as permissões que a Empresa lhes der.</li>
            <li><b>Administração da Plataforma:</b> para apoio, segurança, faturação do serviço e cumprimento da lei.</li>
            <li><b>AGT:</b> os documentos fiscais e os dados que a lei manda comunicar.</li>
            <li><b>Prestadores de serviços:</b> alojamento da aplicação, base de dados, armazenamento de ficheiros (Cloudflare R2), envio de email, SMS e WhatsApp, pagamentos e inteligência artificial, apenas na medida necessária. Alguns funcionam em servidores fora de Angola; essa transferência é feita nos termos da Lei n.º 22/11, com ligações cifradas e acesso restrito.</li>
            <li><b>Público:</b> só o que a Empresa publicar na loja online e no LPS Kwanza (nome, logótipo, produtos, preços e contactos que escolher mostrar).</li>
          </ul>

          <h3>8. Direitos</h3>
          <p>A Empresa e os seus utilizadores podem aceder aos seus dados, corrigi-los, opor-se a tratamentos não necessários ao serviço, retirar o consentimento para campanhas e pedir o cancelamento da conta. Podem também apresentar queixa à Agência de Protecção de Dados (APD).</p>

          <h3>9. Conservação e cancelamento</h3>
          <p>Os dados são conservados enquanto a conta existir. Após o cancelamento, os documentos fiscais e os registos contabilísticos ficam guardados pelo prazo exigido pela lei fiscal e comercial angolana; os restantes dados são apagados.</p>

          <h3>10. Segurança</h3>
          <p>Ligações sempre cifradas (HTTPS), palavras-passe cifradas, separação dos dados de cada empresa, cópias de segurança, verificação em dois passos e registo de auditoria inalterável das acções da administração.</p>

          <h3>11. Responsabilidades da Empresa</h3>
          <ul>
            <li>Indicar dados verdadeiros e o NIF da própria Empresa.</li>
            <li>Guardar as palavras-passe e os códigos de acesso e não partilhar contas.</li>
            <li>Emitir os documentos fiscais correctos e cumprir as suas obrigações fiscais.</li>
            <li>Publicar produtos, preços e promoções verdadeiros e cumprir a legislação de defesa do consumidor.</li>
            <li>Usar a Plataforma de forma lícita. O uso indevido pode levar à suspensão ou ao cancelamento da conta.</li>
          </ul>

          <h3>12. Alterações a este termo</h3>
          <p>Qualquer alteração relevante é comunicada na Plataforma antes de produzir efeitos.</p>

          <h3>13. Declaração</h3>
          <p>Ao marcar «Li e aceito», declaro que tenho poderes para representar a Empresa, que li e compreendi este termo, que autorizo o tratamento dos dados nele descritos e que a Empresa assume os deveres dos pontos 5, 6 e 11, incluindo o sigilo sobre os dados e documentos dos associados LPS Kwanza.</p>
        </div>
        <footer className="td-foot"><button type="button" className="td-ok" onClick={onClose} autoFocus>Li o termo</button></footer>
      </div>
    </dialog>
  );
}

export function TermsCheck({ id, terms }: { id: string; terms: ReturnType<typeof useTerms> }) {
  return (
    <div className={`va-check td-check${terms.seen ? ' seen' : ''}`}>
      <input id={id} type="checkbox" checked={terms.ok} onChange={(e) => terms.toggle(e.target.checked)} />
      <label htmlFor={id}>Li e aceito o <button type="button" className="td-link" onClick={(e) => { e.preventDefault(); terms.show(); }}>{terms.seen ? '✓ ' : ''}termo de utilização e tratamento de dados</button></label>
    </div>
  );
}
