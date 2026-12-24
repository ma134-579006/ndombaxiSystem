import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { formatDate } from '../format';
import { PayStep } from './CompanySetup';
import { PendingApproval } from './PendingApproval';
import { AuthFrame } from './vendusAuth';

/**
 * Plano EXPIRADO: o sistema bloqueia o acesso geral. A empresa vê um aviso com o botão de renovar,
 * que abre o pagamento → envia o comprovativo → aguarda a aprovação do Super Admin → volta a entrar
 * com todos os dados preservados.
 */
export function PlanExpired({ onResolved }: { onResolved(): void }) {
  const { logout } = useAuth();
  const [step, setStep] = useState<'notice' | 'pay' | 'waiting'>('notice');
  const [endedAt, setEndedAt] = useState<string | null>(null);
  useEffect(() => { api.onboarding.setupStatus().then((s) => setEndedAt(s.expiresAt ?? null)).catch(() => undefined); }, []);

  if (step === 'waiting') {
    return (
      <PendingApproval
        onApproved={onResolved}
        title="Renovação em aprovação"
        subtitle="O administrador está a validar o seu pagamento"
        intro={<>Recebemos o comprovativo. Assim que for aprovado, volta a entrar com todos os seus dados.</>}
      />
    );
  }

  if (step === 'pay') {
    return (
      <AuthFrame title="Renovar plano" onLogout={() => void logout()}>
        <PayStep onNext={() => setStep('waiting')} allowPlanChoice />
        <p className="va-center"><button type="button" className="va-linkbtn" onClick={() => setStep('notice')}>Voltar</button></p>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Plano expirado" sub={endedAt ? `Terminou em ${formatDate(endedAt)}. Renove para voltar a entrar.` : 'Renove para voltar a entrar.'} onLogout={() => void logout()}>
      <p className="va-info">Os seus produtos, vendas e clientes estão guardados e voltam a aparecer tal como os deixou.</p>
      <ol className="va-how">
        <li>Escolha o plano e faça a transferência.</li>
        <li>Envie o comprovativo por aqui.</li>
        <li>O administrador confirma e o acesso abre logo.</li>
      </ol>
      <button type="button" className="va-btn" onClick={() => setStep('pay')}>Renovar plano</button>
    </AuthFrame>
  );
}
