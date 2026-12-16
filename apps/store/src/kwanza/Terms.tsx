import React, { useEffect, useRef, useState } from 'react';
import './terms.css';

/** Versão em vigor do termo (a API recusa o registo com outra versão — KW_TERMS_VERSION em kwanza.controller.ts). */
export const KW_TERMS_VERSION = '2026-12-16';

/**
 * Termo de responsabilidade e de tratamento de dados pessoais do associado LPS Kwanza.
 * Enquadramento: Constituição da República de Angola (art.os 32.º e 69.º), Lei n.º 22/11, de 17 de Junho
 * (Protecção de Dados Pessoais), Lei n.º 23/11, de 20 de Junho (Comunicações Electrónicas e Serviços da
 * Sociedade da Informação) e Lei n.º 7/17, de 16 de Fevereiro (Protecção das Redes e Sistemas Informáticos).
 * O texto descreve o que o sistema faz de verdade (quem vê o documento, o que a eliminação apaga).
 */
export function TermsDialog({ open, onClose, kind = 'associado' }: { open: boolean; onClose(): void; kind?: TermsKind }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) { if (d.showModal) d.showModal(); else d.setAttribute('open', ''); d.querySelector('.kv-terms-body')?.scrollTo({ top: 0 }); }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="kv-terms-dlg" aria-labelledby="kv-terms-h" onClose={onClose} onCancel={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="kv-terms-box">
        <header className="kv-terms-head">
          <h2 id="kv-terms-h">{kind === 'cliente' ? 'Termo de utilização e tratamento de dados pessoais' : 'Termo de responsabilidade e tratamento de dados pessoais'}</h2>
          <button type="button" className="kv-terms-x" onClick={onClose} aria-label="Fechar">×</button>
        </header>
        <div className="kv-terms-body" tabIndex={0}>
          {kind === 'cliente' ? <CustomerTerms /> : <AssociateTerms />}
        </div>
        <footer className="kv-terms-foot"><button type="button" className="kw-btn kw-btn-primary kw-block" onClick={onClose} autoFocus>Li o termo</button></footer>
      </div>
    </dialog>
  );
}

export type TermsKind = 'associado' | 'cliente';

/** Linha «Li e aceito o termo…»: só se marca depois de abrir o termo; até lá, tocar na caixa abre-o. */
export function useTerms() {
  const [t, setT] = useState({ open: false, seen: false, ok: false });
  return {
    ...t,
    show: () => setT((x) => ({ ...x, open: true })),
    close: () => setT((x) => ({ ...x, open: false, seen: true })),
    toggle: (v: boolean) => setT((x) => (x.seen ? { ...x, ok: v } : { ...x, open: true })),
  };
}
export function TermsCheck({ id, terms, label = 'termo de responsabilidade e tratamento de dados' }: { id: string; terms: ReturnType<typeof useTerms>; label?: string }) {
  return (
    <div className={`kv-terms${terms.seen ? ' seen' : ''}`}>
      <input id={id} type="checkbox" checked={terms.ok} onChange={(e) => terms.toggle(e.target.checked)} />
      <label htmlFor={id}>Li e aceito o </label>
      <button type="button" className="kv-terms-link" onClick={terms.show}>{terms.seen ? <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg> : null}{label}</button>
    </div>
  );
}

function AssociateTerms() {
  return (
    <>
      <p className="kv-terms-meta">LPS Kwanza · versão {KW_TERMS_VERSION}</p>

      <h3>1. Quem trata os seus dados</h3>
      <p>O LPS Kwanza é o marketplace de associados da plataforma LPS Vendas (Ndombaxi System), doravante «a Plataforma». A Plataforma é a responsável pelo tratamento dos dados pessoais recolhidos na criação e no uso da conta de associado. Para qualquer questão sobre os seus dados, use as Mensagens do LPS Kwanza ou o apoio ao cliente da Plataforma.</p>

      <h3>2. Leis aplicáveis</h3>
      <ul>
        <li>Constituição da República de Angola — artigo 32.º (reserva da intimidade da vida privada) e artigo 69.º (habeas data: direito de conhecer, corrigir e pedir a eliminação dos seus dados).</li>
        <li>Lei n.º 22/11, de 17 de Junho — Lei da Protecção de Dados Pessoais.</li>
        <li>Lei n.º 23/11, de 20 de Junho — Lei das Comunicações Electrónicas e dos Serviços da Sociedade da Informação.</li>
        <li>Lei n.º 7/17, de 16 de Fevereiro — Lei de Protecção das Redes e Sistemas Informáticos.</li>
        <li>Legislação fiscal angolana aplicável às vendas, comissões e pagamentos.</li>
      </ul>
      <p>A entidade que fiscaliza o cumprimento destas regras é a Agência de Protecção de Dados (APD).</p>

      <h3>3. Que dados são recolhidos</h3>
      <ul>
        <li><b>Identificação:</b> nome completo, NIF e a fotografia ou o PDF do seu documento de identidade (Bilhete de Identidade ou passaporte), incluindo todos os dados que nele constam (fotografia do rosto, data de nascimento, filiação, morada, número do documento, entre outros).</li>
        <li><b>Contacto e acesso:</b> número de telemóvel, email e senha. A senha é guardada cifrada e ninguém a consegue ver, nem a Plataforma.</li>
        <li><b>Localização e preferências:</b> província, município e as categorias de produtos que escolher.</li>
        <li><b>Perfil (opcional):</b> fotografia de perfil, morada e apresentação, se as acrescentar.</li>
        <li><b>Actividade:</b> empresas a que se associa, produtos que publica, vendas, comissões, saques, contas para receber pagamentos, favoritos e mensagens.</li>
        <li><b>Dados técnicos:</b> endereço IP, navegador, datas e horas de acesso e das acções feitas na conta.</li>
      </ul>

      <h3>4. Para que são usados</h3>
      <ol type="A">
        <li>Confirmar a sua identidade e evitar fraudes, contas falsas e o uso de documentos de outras pessoas.</li>
        <li>Confirmar o seu NIF junto da Administração Geral Tributária (AGT) e obter o nome oficial.</li>
        <li>Ler o documento de forma automática (inteligência artificial) e compará-lo com os dados das Finanças.</li>
        <li>Criar, manter e proteger a sua conta de associado.</li>
        <li>Permitir que as empresas a que se associa aprovem o pedido, confirmem quem é e acompanhem o seu trabalho com os produtos delas.</li>
        <li>Registar as vendas feitas pelas suas ligações e calcular e pagar as suas comissões.</li>
        <li>Cumprir obrigações legais e fiscais e responder a pedidos das autoridades competentes.</li>
        <li>Garantir a segurança da Plataforma, investigar abusos e manter o registo de auditoria.</li>
        <li>Enviar avisos sobre a conta (códigos de acesso, pedidos, vendas, saques) e mostrar primeiro os produtos mais próximos e do seu interesse (ponto 5).</li>
      </ol>
      <p>Os seus dados não são vendidos nem cedidos a terceiros para publicidade.</p>

      <h3>5. Produtos mostrados primeiro (recomendação)</h3>
      <p>O LPS Kwanza ordena os produtos de forma automática, com inteligência artificial, para mostrar primeiro os que mais lhe podem interessar. Para isso usa: a localização do telemóvel (GPS), se a autorizar no aparelho, para pôr primeiro as lojas e os produtos mais próximos; os produtos que vê, guarda, partilha e compra; as categorias que escolheu; e a popularidade de cada produto entre os outros utilizadores (visualizações, gostos e vendas). O mesmo produto vendido por várias lojas ou divulgado por vários associados aparece agrupado. Esta ordenação não tem efeitos jurídicos sobre si. Pode desligar a localização no aparelho a qualquer momento; os produtos continuam a aparecer, apenas sem a ordenação por proximidade.</p>

      <h3>6. Quem pode ver os seus dados e o seu documento</h3>
      <ul>
        <li><b>Administração da Plataforma (Super Admin):</b> tem acesso a todos os dados da conta, incluindo o documento de identidade, para verificar a identidade, apoiar o associado, resolver litígios e cumprir a lei. Pode editar, bloquear, reactivar ou eliminar a conta.</li>
        <li><b>Empresas a que se associa:</b> cada empresa com a qual tem um pedido de associação ou uma associação aprovada, ou que criou a sua conta, pode ver o seu nome, telemóvel, email, NIF e o estado da verificação, fotografia de perfil, província, município, morada, apresentação, interesses, data de entrada, os seus produtos, vendas e comissões nessa empresa <b>e a imagem do seu documento de identidade</b>. As empresas com as quais não tem qualquer ligação não vêem estes dados.</li>
        <li><b>Compradores e público:</b> não vêem o seu documento de identidade, NIF, telemóvel, email nem senha.</li>
        <li><b>Prestadores de serviços:</b> a AGT (confirmação do NIF), o serviço de inteligência artificial que lê o documento, o armazenamento de ficheiros (Cloudflare R2), o alojamento da aplicação e a base de dados recebem os dados apenas na medida necessária ao serviço que prestam. Alguns destes serviços funcionam em servidores fora de Angola; essa transferência é feita nos termos da Lei n.º 22/11, com ligações cifradas e acesso restrito.</li>
        <li><b>Autoridades:</b> só quando a lei o exigir ou mediante ordem de autoridade competente.</li>
      </ul>

      <h3>7. Fundamento do tratamento</h3>
      <p>O tratamento assenta no seu consentimento expresso, dado ao marcar a caixa de aceitação, na execução do acordo de associado (sem identificação não é possível pagar comissões nem às empresas confiarem nos associados) e no cumprimento de obrigações legais e fiscais.</p>

      <h3>8. Os seus direitos</h3>
      <ul>
        <li>Ser informado sobre o tratamento dos seus dados (este termo).</li>
        <li>Aceder aos seus dados e obter a sua correcção (no Perfil ou pelas Mensagens).</li>
        <li>Opor-se a tratamentos que não sejam necessários à conta.</li>
        <li>Retirar o consentimento e eliminar a conta a qualquer momento: Perfil → Eliminar conta.</li>
        <li>Apresentar queixa à Agência de Protecção de Dados (APD).</li>
      </ul>

      <h3>9. Eliminação da conta e conservação</h3>
      <p>Ao eliminar a conta são apagados de imediato o nome, telemóvel, email, NIF, documento de identidade (também do armazenamento de ficheiros), fotografia, morada, apresentação, interesses, favoritos, contas de pagamento, associações às empresas e notificações, e todas as sessões são terminadas. Ficam apenas, sem os seus dados pessoais, os registos de vendas, comissões e pagamentos e o registo de auditoria, pelo prazo exigido pela lei fiscal e comercial. A conta não pode ser eliminada enquanto houver saques por pagar. A eliminação não pode ser desfeita.</p>
      <p>Enquanto a conta existir, os dados são conservados pelo tempo necessário às finalidades acima.</p>

      <h3>10. Segurança</h3>
      <p>Ligações sempre cifradas (HTTPS), senha cifrada, acesso aos documentos limitado às pessoas indicadas no ponto 6, registo de auditoria inalterável de cada acção da administração e verificação em dois passos opcional na conta.</p>

      <h3>11. Responsabilidades do associado</h3>
      <ul>
        <li>Os dados e o documento enviados são verdadeiros, actuais e seus. Usar o documento ou o NIF de outra pessoa é proibido e pode constituir crime de falsificação ou de usurpação de identidade, punível nos termos da lei penal angolana.</li>
        <li>Guardar a senha e não partilhar a conta. Tudo o que for feito com a sua senha é da sua responsabilidade.</li>
        <li>Divulgar os produtos com verdade, sem publicidade enganosa, e respeitar os preços e as regras de cada empresa.</li>
        <li>Respeitar os compradores e não usar os dados deles para outros fins.</li>
        <li>A violação destas regras pode levar ao bloqueio ou à eliminação da conta, sem prejuízo da responsabilidade civil e criminal.</li>
      </ul>

      <h3>12. Alterações a este termo</h3>
      <p>Qualquer alteração relevante é comunicada na Plataforma antes de produzir efeitos. Se não concordar, pode eliminar a conta a qualquer momento.</p>

      <h3>13. Declaração</h3>
      <p>Ao marcar «Li e aceito», declaro que li e compreendi este termo; que autorizo o tratamento dos meus dados pessoais e do meu documento de identidade para as finalidades descritas; que aceito que a administração da Plataforma e as empresas a que me associar possam ver o meu documento e os meus dados nos termos do ponto 6; que aceito a ordenação dos produtos por proximidade e por interesse (ponto 5); e que os dados e o documento que envio são verdadeiros e me pertencem.</p>
    </>
  );
}

/** Clientes das lojas (LPS Vendas): conta de comprador, entregas e faturas. */
function CustomerTerms() {
  return (
    <>
      <p className="kv-terms-meta">LPS Vendas · lojas online · versão {KW_TERMS_VERSION}</p>

      <h3>1. Quem trata os seus dados</h3>
      <p>A loja onde cria a conta é a responsável pelos dados das suas compras. A plataforma LPS Vendas (Ndombaxi System), doravante «a Plataforma», presta à loja o serviço da loja online e guarda os dados por conta dela, com as regras deste termo.</p>

      <h3>2. Leis aplicáveis</h3>
      <ul>
        <li>Constituição da República de Angola — artigo 32.º (reserva da intimidade da vida privada) e artigo 69.º (habeas data).</li>
        <li>Lei n.º 22/11, de 17 de Junho — Lei da Protecção de Dados Pessoais.</li>
        <li>Lei n.º 23/11, de 20 de Junho — Lei das Comunicações Electrónicas e dos Serviços da Sociedade da Informação.</li>
        <li>Lei n.º 7/17, de 16 de Fevereiro — Lei de Protecção das Redes e Sistemas Informáticos.</li>
        <li>Legislação de defesa do consumidor e legislação fiscal angolana (faturação).</li>
      </ul>
      <p>A entidade que fiscaliza o cumprimento destas regras é a Agência de Protecção de Dados (APD).</p>

      <h3>3. Que dados são recolhidos</h3>
      <ul>
        <li><b>Contacto:</b> nome, telefone e email, se os indicar, ou os dados da conta Google, se entrar com Google.</li>
        <li><b>Localização:</b> a posição do GPS do telemóvel e as moradas de entrega.</li>
        <li><b>Utilização:</b> produtos vistos, pesquisados, guardados e partilhados.</li>
        <li><b>Compras:</b> carrinho, encomendas, pagamentos, faturas (com o NIF, se o indicar), devoluções, avaliações e mensagens trocadas com a loja.</li>
        <li><b>Dados técnicos:</b> endereço IP, aparelho, navegador, datas e horas de acesso.</li>
      </ul>

      <h3>4. Para que são usados</h3>
      <ol type="A">
        <li>Criar e manter a sua conta na loja.</li>
        <li>Receber, preparar, entregar e acompanhar as suas encomendas, incluindo a localização da entrega.</li>
        <li>Receber pagamentos e emitir as faturas exigidas pela lei fiscal.</li>
        <li>Responder a pedidos, reclamações, devoluções e garantias.</li>
        <li>Avisá-lo sobre o estado das encomendas.</li>
        <li>Mostrar primeiro os produtos mais próximos e do seu interesse (ponto 5).</li>
        <li>Garantir a segurança da loja e prevenir fraudes.</li>
        <li>Cumprir obrigações legais e responder a pedidos das autoridades competentes.</li>
      </ol>
      <p>Os seus dados não são vendidos nem cedidos a terceiros para publicidade.</p>

      <h3>5. Produtos mostrados primeiro (recomendação)</h3>
      <p>A loja e o LPS Kwanza ordenam os produtos de forma automática, com inteligência artificial, para mostrar primeiro os que mais lhe podem interessar. Para isso usa: a localização do telemóvel (GPS), se a autorizar no aparelho, para pôr primeiro as lojas e os produtos mais próximos; os produtos que vê, guarda, partilha e compra; as categorias que escolheu; e a popularidade de cada produto entre os outros utilizadores (visualizações, gostos e vendas). O mesmo produto vendido por várias lojas ou divulgado por vários associados aparece agrupado. Esta ordenação não tem efeitos jurídicos sobre si. Pode desligar a localização no aparelho a qualquer momento; os produtos continuam a aparecer, apenas sem a ordenação por proximidade.</p>

      <h3>6. Quem pode ver os seus dados</h3>
      <ul>
        <li><b>A loja:</b> os dados da conta, das encomendas, das entregas e dos pagamentos feitos nessa loja.</li>
        <li><b>Quem entrega:</b> o nome, o contacto e o local de entrega da encomenda que transporta.</li>
        <li><b>Administração da Plataforma:</b> para apoio técnico, segurança e cumprimento da lei.</li>
        <li><b>Prestadores de serviços:</b> pagamentos, envio de mensagens, mapas, armazenamento de ficheiros e alojamento da aplicação, apenas na medida necessária. Alguns funcionam em servidores fora de Angola; essa transferência é feita nos termos da Lei n.º 22/11, com ligações cifradas e acesso restrito.</li>
        <li><b>Administração Geral Tributária (AGT):</b> os dados das faturas, nos termos da lei fiscal.</li>
        <li><b>Outras lojas:</b> não vêem os seus dados.</li>
      </ul>

      <h3>7. Fundamento do tratamento</h3>
      <p>O seu consentimento, dado ao marcar a caixa de aceitação, a execução das compras que fizer e o cumprimento de obrigações legais e fiscais.</p>

      <h3>8. Os seus direitos</h3>
      <ul>
        <li>Ser informado, aceder aos seus dados e obter a sua correcção.</li>
        <li>Opor-se a tratamentos que não sejam necessários às compras.</li>
        <li>Retirar o consentimento e pedir a eliminação da conta à loja ou ao apoio da Plataforma.</li>
        <li>Apresentar queixa à Agência de Protecção de Dados (APD).</li>
      </ul>

      <h3>9. Conservação</h3>
      <p>Os dados da conta são conservados enquanto a conta existir. Ao eliminá-la, os dados pessoais são apagados; as faturas e os registos contabilísticos ficam pelo prazo exigido pela lei fiscal e comercial.</p>

      <h3>10. Segurança</h3>
      <p>Ligações sempre cifradas (HTTPS), acesso restrito aos dados e registo das acções da administração.</p>

      <h3>11. Responsabilidades do cliente</h3>
      <ul>
        <li>Indicar dados verdadeiros e uma localização de entrega correcta.</li>
        <li>Não usar a conta de outra pessoa nem fazer encomendas falsas.</li>
        <li>Respeitar quem entrega e a equipa da loja.</li>
      </ul>

      <h3>12. Alterações a este termo</h3>
      <p>Qualquer alteração relevante é comunicada na loja antes de produzir efeitos.</p>

      <h3>13. Declaração</h3>
      <p>Ao marcar «Li e aceito», declaro que li e compreendi este termo e que autorizo o tratamento dos meus dados pessoais para as finalidades descritas, incluindo a ordenação dos produtos por proximidade e por interesse.</p>
    </>
  );
}
