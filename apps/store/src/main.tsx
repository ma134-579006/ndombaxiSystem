import { estilosAntigos } from '@nexus/tokens/navegadores-antigos'; // PRIMEIRO: funções que faltam a iPhones antigos
import React from 'react';
import { createRoot } from 'react-dom/client';
import { instalarDialogos } from '@nexus/tokens/dialogos';
import { installModalClose } from './modalClose';
import { installBigScreen } from './bigScreen';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TransferHost } from './transfer';
import '@nexus/tokens/tokens.css';
import './theme.css';
import './acabamento.css';
import './entalhe.css'; // a seguir a todas: afasta janelas e barras do relógio do iPhone
import { initTheme } from './theme';
import { initTouchUi } from './touchUi';
import { atualizarSozinha } from '@nexus/tokens/atualizacaoWeb';
import { initScrollReveal } from './scrollReveal';
import { initNativeApp, isNativeApp } from './native';

// A app antiga do Kwanza abre `/?instalar=kwanza`: o caminho /kwanza voltava a abrir a própria app
// antiga (Android). Troca-se aqui, sem navegar, antes de a página escolher o que mostrar.
{
  const q = new URLSearchParams(location.search);
  if (q.get('instalar') === 'kwanza') { q.set('instalar', '1'); history.replaceState(null, '', `/kwanza?${q}`); }
}
estilosAntigos(); // iOS < 14.5: o espaço entre peças vem em margens
instalarDialogos(); // iPhone e Mac antigos (Safari < 15.4): dá-lhes as janelas <dialog> que não têm
// Noto Emoji (só reserva de emojis) pedida DEPOIS do arranque: não bloqueia a primeira pintura. Sem
// rede falha em silêncio e fica o emoji do sistema.
window.addEventListener('load', () => {
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?family=Noto+Emoji:wght@400;500&display=swap';
  document.head.appendChild(l);
}, { once: true });

initTheme();
initTouchUi(); // ecrãs táteis: comportamento de telemóvel + campos acima do teclado
initNativeApp(); // app Android: ligações diretas e botão voltar
if (!isNativeApp) atualizarSozinha(); // site: recarrega sozinho quando há nova versão publicada (a app traz a sua)
initScrollReveal(); // conteúdo materializa-se ao rolar (efeito de catálogo premium)

const container = document.getElementById('root');
if (!container) throw new Error('Elemento #root não encontrado');

installModalClose();
installBigScreen();
createRoot(container).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
      <TransferHost />
    </ErrorBoundary>
  </React.StrictMode>,
);
