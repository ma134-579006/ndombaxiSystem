import React from 'react';
import { createRoot } from 'react-dom/client';
import { instalarDialogos } from '@nexus/tokens/dialogos';
import { installModalClose } from './modalClose';
import { installFieldLabels } from './fieldLabels';
import { installBigScreen } from './bigScreen';
import { App } from './App';
import '@nexus/tokens/tokens.css';
import './theme.css';
import './vpos.css';
import './acabamento.css';
import './entalhe.css';
import { initTheme } from './theme';
import { initTouchUi } from './touchUi';
import { initScrollReveal } from './scrollReveal';
import { initPaper } from './print';
import { atualizarSozinha } from '@nexus/tokens/atualizacaoWeb';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TransferHost } from './transfer';
import { mandatoryUpdate } from './update/mandatoryUpdate';
import { syncController } from './offline/sync';
import { isSaleInProgress } from './pos/saleActivity';
import { startI18n } from '@nexus/i18n';
import { CustomerDisplay, isCustomerDisplay } from './ads/CustomerDisplay';

// Ecrã do cliente (2.º monitor): só a publicidade — sem sessão, sync nem atualizações.
const DISPLAY = isCustomerDisplay();

// Noto Emoji (só reserva de emojis) pedida DEPOIS do arranque: não bloqueia a primeira pintura. Sem
// rede falha em silêncio e fica o emoji do sistema.
window.addEventListener('load', () => {
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?family=Noto+Emoji:wght@400;500&display=swap';
  document.head.appendChild(l);
}, { once: true });

instalarDialogos(); // Safari anterior ao 15.4: dá-lhe as janelas <dialog> que não tem (telefone, pass, PDF, termos)
initTheme();
void startI18n(); // idioma do sistema (PT/EN/FR/ES), o mesmo da gestão
initTouchUi(); // ecrãs táteis: comportamento de telemóvel + campos acima do teclado
initScrollReveal();
initPaper();
// Auto-atualização: só recarrega quando NÃO há venda em curso, para nunca perder
// uma venda a meio. O sinal vem do ESTADO do carrinho (bandeira escrita pelo
// ecrã de vendas) e não do DOM: contar `.cart-line` amarrava a regra a uma
// classe de estilo reutilizável noutras listas.
if (!DISPLAY) atualizarSozinha({ podeRecarregar: () => !isSaleInProgress() });
// Verificação da versão INSTALADA (app Windows/Android) contra o servidor
// oficial. Corre em segundo plano e, sem internet, não faz nada — a Caixa abre
// e vende na mesma.
if (!DISPLAY) mandatoryUpdate.start();
// Sincronização das vendas/turnos/alterações feitas sem rede: arranca JÁ, com a
// app, e não só quando o ecrã da caixa abre — o que ficou por subir sobe sozinho
// assim que a rede volta (só nas apps instaladas; no navegador não há fila).
if (!DISPLAY) syncController.start();

const container = document.getElementById('root');
if (!container) throw new Error('Elemento #root não encontrado');

installModalClose();
installFieldLabels(); // rótulos dos formulários ligados aos campos (leitor de ecrã, toque no rótulo)
installBigScreen();
createRoot(container).render(
  <React.StrictMode>
    <ErrorBoundary>
      {DISPLAY ? <CustomerDisplay /> : <><App /><TransferHost /></>}
    </ErrorBoundary>
  </React.StrictMode>,
);
